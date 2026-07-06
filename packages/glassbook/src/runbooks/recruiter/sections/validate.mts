import type {
  CandidateItem,
  CandidateReport,
  ClaimVerdict,
  RecruiterProgressEvent,
} from '@srcbook/shared';
import { ok, type Result } from '../../../types.mjs';
import type { CandidateClaim } from '../schemas.mjs';
import { sonarCostOf, type PersonContext } from '../perplexity.mjs';
import { isCurrentExaVerdict } from '../exa-validator.mjs';
import {
  consumeRecruiterBudget,
  type RecruiterCell,
  type RecruiterSectionContext,
} from '../types.mjs';

/**
 * Validation: derive claims from the local store, validate them through an
 * independent evidence channel, and reduce verdicts into candidate outcomes.
 * Policy (design.md §3.4): criterion claims are required — a refuted one drops
 * the candidate; enrichment claims are optional-but-wanted — a refuted one
 * corrects the cell and keeps the row; unverifiable never drops anything.
 */

const CONCURRENCY = 5;

// ---------------------------------------------------------------------------
// Claim derivation (deterministic)
// ---------------------------------------------------------------------------

export function personContextOf(candidate: CandidateItem): PersonContext {
  const person = (candidate.properties.person ?? {}) as {
    location?: string | null;
    position?: string | null;
    company?: { name?: string } | null;
  };
  return {
    name: candidate.name,
    url: candidate.url,
    position: person.position ?? null,
    company: person.company?.name ?? null,
    location: person.location ?? null,
  };
}

/**
 * One claim per criterion evaluation ('yes' and 'unclear' both re-verified) and
 * one per non-null enrichment value. claimIds are deterministic so the verdict
 * overlay makes re-validation incremental across resumed runs.
 */
export function deriveClaims(candidate: CandidateItem): CandidateClaim[] {
  const claims: CandidateClaim[] = [];
  candidate.criteria.forEach((c, i) => {
    claims.push({
      candidateId: candidate.itemId,
      claimId: `crit-${i}-${candidate.itemId}`,
      text: `About ${candidate.name}: ${c.criterion}`,
      source: { kind: 'criterion', ref: c.criterion },
      websetsReferences: c.references.map((r) => r.url),
    });
  });
  for (const e of candidate.enrichments) {
    if (!e.values || e.values.length === 0) continue;
    claims.push({
      candidateId: candidate.itemId,
      claimId: `enr-${e.enrichmentId}-${candidate.itemId}`,
      text: `For ${candidate.name}, "${e.description}" is: ${e.values.join('; ')}.`,
      source: { kind: 'enrichment', ref: e.enrichmentId },
      websetsReferences: e.references.map((r) => r.url),
    });
  }
  return claims;
}

// ---------------------------------------------------------------------------
// Verdict post-processing & reduction (pure, the invariants live here)
// ---------------------------------------------------------------------------

/**
 * The filter-only independence invariant (design.md §4), Q1-scoped (owner
 * ratified 2026-07-06, evidence in s3-exa-validation findings §Q1): a
 * drop-gating refutation whose evidence never leaves Websets' own citations
 * downgrades to unverifiable. Enrichment claims are exempt — they can only
 * correct a cell, never drop a candidate, and the profile is empirically the
 * only reliable source for profile-shaped cells (zero wrong profile-cited
 * corrections in the spike), so the downgrade would only tax corrections.
 */
export function finalizeVerdict(
  verdict: ClaimVerdict,
  sourceKind: CandidateClaim['source']['kind'],
): ClaimVerdict {
  if (
    verdict.verdict === 'refuted' &&
    !verdict.independentEvidence &&
    sourceKind !== 'enrichment'
  ) {
    return {
      ...verdict,
      verdict: 'unverifiable',
      summary: `[downgraded: refutation cited only Websets' own sources] ${verdict.summary}`,
    };
  }
  return verdict;
}

export function reduceCandidate(
  candidate: CandidateItem,
  verdicts: readonly ClaimVerdict[],
): CandidateReport {
  const claims = deriveClaims(candidate);
  const byId = new Map(verdicts.map((v) => [v.claimId, v]));
  const mine = claims.map(
    (c) =>
      byId.get(c.claimId) ?? {
        claimId: c.claimId,
        verdict: 'skipped' as const,
        summary: 'not validated',
        evidence: [],
        independentEvidence: false,
      },
  );

  const criterionIds = new Set(
    claims.filter((c) => c.source.kind === 'criterion').map((c) => c.claimId),
  );
  const criterionVerdicts = mine.filter((v) => criterionIds.has(v.claimId));
  const dropped = criterionVerdicts.some((v) => v.verdict === 'refuted');
  const verified =
    !dropped &&
    criterionVerdicts.every((v) => v.verdict === 'confirmed') &&
    mine.every((v) => v.verdict !== 'refuted' && v.verdict !== 'skipped');

  return {
    candidate,
    status: dropped ? 'dropped' : verified ? 'verified' : 'kept-flagged',
    verdicts: mine,
    validationSkipped: mine.some((v) => v.verdict === 'skipped'),
  };
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

export type ClaimValidator = (
  claim: CandidateClaim,
  person: PersonContext,
) => Promise<ClaimVerdict>;

export interface ValidateOutput {
  readonly verdicts: ClaimVerdict[];
  /** Legacy channel spend; 0 post-D4 (kept until the Perplexity channel is deleted). */
  readonly sonarCostUsd: number;
  /** Exa spend summed from this run's validator stamps. */
  readonly exaCostUsd: number;
  readonly cells: RecruiterCell[];
}

export async function runValidate(
  ctx: RecruiterSectionContext,
  validator: ClaimValidator,
  onProgress?: (event: RecruiterProgressEvent) => void,
): Promise<Result<ValidateOutput>> {
  // 'skipped' means no validation was purchased — such claims must re-enter the
  // queue on a resumed run with fresh budget, so only settled verdicts count.
  // A verdict is settled only if the validator that produced it is the current
  // one: resuming from a sidecar written under another validator (a legacy
  // sonar stamp, or a failed call, which carries no stamp) re-purchases the
  // claim rather than trusting a verdict this pipeline no longer stands behind.
  const existing = new Set(
    ctx.state.verdicts
      .filter((v) => v.verdict !== 'skipped' && isCurrentExaVerdict(v))
      .map((v) => v.claimId),
  );
  const persons = new Map(ctx.state.candidates.map((c) => [c.itemId, personContextOf(c)]));

  // Criteria first — they gate drops, so the budget is spent where it decides.
  const pending = ctx.state.candidates
    .flatMap(deriveClaims)
    .filter((c) => !existing.has(c.claimId))
    .sort((a, b) => (a.source.kind === b.source.kind ? 0 : a.source.kind === 'criterion' ? -1 : 1));

  const verdicts: ClaimVerdict[] = [];
  const cells: RecruiterCell[] = [];
  let validated = 0;

  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++;
      if (index >= pending.length) return;
      const claim = pending[index]!;

      const budget = consumeRecruiterBudget(ctx.state, 'validate');
      if (!budget.ok) {
        // Budget exhausted: everything else is skipped, never silently passed.
        verdicts.push({
          claimId: claim.claimId,
          verdict: 'skipped',
          summary: 'validation budget exhausted (--max-validations)',
          evidence: [],
          independentEvidence: false,
        });
        continue;
      }

      const verdict = finalizeVerdict(
        await validator(claim, persons.get(claim.candidateId)!),
        claim.source.kind,
      );
      verdicts.push(verdict);
      validated += 1;
      cells.push({
        section: 'validate',
        input: { claim },
        processing: {
          ...(verdict.validator ? { validator: verdict.validator } : {}),
          independentEvidence: verdict.independentEvidence,
        },
        output: { verdict: verdict.verdict, summary: verdict.summary, evidence: verdict.evidence },
      });
      onProgress?.({
        phase: 'validate',
        message: `${claim.claimId}: ${verdict.verdict}`,
        claimsValidated: validated,
        claimsTotal: pending.length,
      });
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  // Notebook: one section per candidate, claims grouped for human review.
  const byId = new Map(verdicts.map((v) => [v.claimId, v]));
  for (const candidate of ctx.state.candidates) {
    const lines = deriveClaims(candidate)
      .map((c) => ({ c, v: byId.get(c.claimId) }))
      .filter((x): x is { c: CandidateClaim; v: ClaimVerdict } => x.v !== undefined)
      .map(({ c, v }) => `- **${v.verdict}** (${c.source.kind}) ${c.text}\n  - ${v.summary}`);
    if (lines.length > 0) {
      await ctx.emitter.section(`Validate — ${candidate.name}`, lines.join('\n'));
    }
  }

  const sonarCostUsd = verdicts.reduce((sum, v) => sum + sonarCostOf(v), 0);
  const exaCostUsd = verdicts.reduce((sum, v) => sum + (v.validator?.costUsd ?? 0), 0);
  const skipped = verdicts.filter((v) => v.verdict === 'skipped').length;
  if (skipped > 0) {
    await ctx.emitter.section(
      'Validate — Budget exhausted',
      `${skipped} claims were not validated (--max-validations); they are marked skipped, never silently passed.`,
    );
  }

  return ok({ verdicts, sonarCostUsd, exaCostUsd, cells });
}
