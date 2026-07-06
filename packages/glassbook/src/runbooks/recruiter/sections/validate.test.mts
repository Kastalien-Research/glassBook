import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import type { CandidateItem, ClaimVerdict, JobSpec } from '@srcbook/shared';
import { createLogger } from '../../../logger.mjs';
import { UsageMeter } from '../../../cost.mjs';
import { SONAR_MODEL } from '../perplexity.mjs';
import { EXA_VALIDATOR_NAME, EXA_DEEP_MODEL, EXA_CONTENTS_JUDGE_MODEL } from '../exa-validator.mjs';
import { enrichmentDescriptionsOf, parseCandidateItem } from '../websets-client.mjs';
import {
  deriveClaims,
  finalizeVerdict,
  personContextOf,
  reduceCandidate,
  runValidate,
  type ClaimValidator,
} from './validate.mjs';
import {
  initialRecruiterState,
  type RecruiterEmitter,
  type RecruiterRunConfig,
  type RecruiterSectionContext,
} from '../types.mjs';

const rawItems = JSON.parse(
  fs.readFileSync(new URL('../fixtures/items-raw.json', import.meta.url), 'utf8'),
) as unknown[];
const rawWebset = JSON.parse(
  fs.readFileSync(new URL('../fixtures/webset-raw.json', import.meta.url), 'utf8'),
);
const descriptions = enrichmentDescriptionsOf(rawWebset);
const fixtureCandidate = parseCandidateItem(rawItems[0], descriptions);

const jobSpec: JobSpec = {
  jobTitle: 'Engineer',
  jobDescription: 'x',
  requiredCredentials: [],
};

function makeCtx(candidates: CandidateItem[], maxValidations = 200) {
  const config: RecruiterRunConfig = { jobSpec, count: 10, maxValidations };
  const state = initialRecruiterState(config);
  state.candidates = candidates;
  const emitter: RecruiterEmitter = {
    dir: '/tmp/fake',
    async section() {},
    async evidence() {},
    async persistJson() {},
    async writeSrcMd() {},
  };
  const ctx: RecruiterSectionContext = {
    config,
    state,
    emitter,
    logger: createLogger(false),
    meter: new UsageMeter(),
  };
  return ctx;
}

const confirming: ClaimValidator = async (claim) => ({
  claimId: claim.claimId,
  verdict: 'confirmed',
  summary: 'checks out',
  evidence: [{ url: 'https://independent.example.com', stance: 'supports', excerpt: 'x' }],
  independentEvidence: true,
});

describe('deriveClaims (S1 fixture)', () => {
  it('produces one claim per criterion and per non-null enrichment, with Websets references', () => {
    const claims = deriveClaims(fixtureCandidate);
    const criteria = claims.filter((c) => c.source.kind === 'criterion');
    const enrichments = claims.filter((c) => c.source.kind === 'enrichment');
    expect(criteria).toHaveLength(3);
    expect(enrichments.length).toBe(
      fixtureCandidate.enrichments.filter((e) => e.values && e.values.length > 0).length,
    );
    for (const c of claims) expect(c.text).toContain(fixtureCandidate.name);
    expect(criteria[0]?.websetsReferences.length).toBeGreaterThan(0);
  });

  it('derives person context for validator anchoring from preserved properties', () => {
    const person = personContextOf(fixtureCandidate);
    expect(person.name).toBe(fixtureCandidate.name);
    expect(person.url).toContain('linkedin.com');
  });
});

describe('finalizeVerdict — independence downgrade (Q1: scoped to drop-gating claims)', () => {
  const refuted: ClaimVerdict = {
    claimId: 'c1',
    verdict: 'refuted',
    summary: 'stale profile says otherwise',
    evidence: [],
    independentEvidence: false,
  };

  it('downgrades a criterion refutation with no independent evidence to unverifiable', () => {
    const finalized = finalizeVerdict(refuted, 'criterion');
    expect(finalized.verdict).toBe('unverifiable');
    expect(finalized.summary).toContain('downgraded');
  });

  it('Q1 (ratified 2026-07-06): an enrichment refutation survives without independent evidence', () => {
    // The profile is the only reliable source for profile-shaped cells; the
    // spike found zero wrong profile-cited corrections (findings §Q1). A
    // refuted enrichment claim only corrects the cell — it can never drop.
    const finalized = finalizeVerdict(refuted, 'enrichment');
    expect(finalized.verdict).toBe('refuted');
    expect(finalized.summary).not.toContain('downgraded');
  });

  it('leaves independently-evidenced criterion refutations alone', () => {
    expect(finalizeVerdict({ ...refuted, independentEvidence: true }, 'criterion').verdict).toBe(
      'refuted',
    );
  });
});

describe('reduceCandidate — the filtering policy', () => {
  const claims = deriveClaims(fixtureCandidate);
  const confirmAll = claims.map((c) => ({
    claimId: c.claimId,
    verdict: 'confirmed' as const,
    summary: 'ok',
    evidence: [],
    independentEvidence: true,
  }));

  it('all confirmed → verified', () => {
    const report = reduceCandidate(fixtureCandidate, confirmAll);
    expect(report.status).toBe('verified');
    expect(report.validationSkipped).toBe(false);
  });

  it('a refuted criterion claim → dropped', () => {
    const verdicts = confirmAll.map((v) =>
      v.claimId.startsWith('crit-0') ? { ...v, verdict: 'refuted' as const } : v,
    );
    expect(reduceCandidate(fixtureCandidate, verdicts).status).toBe('dropped');
  });

  it('a refuted enrichment claim corrects the cell but keeps the row', () => {
    const verdicts = confirmAll.map((v) =>
      v.claimId.startsWith('enr-') ? { ...v, verdict: 'refuted' as const } : v,
    );
    expect(reduceCandidate(fixtureCandidate, verdicts).status).toBe('kept-flagged');
  });

  it('a skipped criterion claim can never yield verified', () => {
    const verdicts = confirmAll.filter((v) => !v.claimId.startsWith('crit-0'));
    const report = reduceCandidate(fixtureCandidate, verdicts);
    expect(report.status).toBe('kept-flagged');
    expect(report.validationSkipped).toBe(true);
  });

  it('unverifiable never drops a candidate', () => {
    const verdicts = confirmAll.map((v) => ({ ...v, verdict: 'unverifiable' as const }));
    expect(reduceCandidate(fixtureCandidate, verdicts).status).toBe('kept-flagged');
  });
});

describe('runValidate', () => {
  it('validates criteria before enrichments and reports progress', async () => {
    const order: string[] = [];
    const validator: ClaimValidator = async (claim) => {
      order.push(claim.source.kind);
      return confirming(claim, personContextOf(fixtureCandidate));
    };
    const ctx = makeCtx([fixtureCandidate]);
    const result = await runValidate(ctx, validator);
    expect(result.ok).toBe(true);
    const firstEnrichment = order.indexOf('enrichment');
    const lastCriterion = order.lastIndexOf('criterion');
    if (firstEnrichment !== -1) expect(lastCriterion).toBeLessThan(firstEnrichment);
  });

  it('is incremental: claims with current-validator verdicts are not re-purchased', async () => {
    const ctx = makeCtx([fixtureCandidate]);
    const allClaims = deriveClaims(fixtureCandidate);
    ctx.state.verdicts = allClaims.slice(0, 2).map((c, i) => ({
      claimId: c.claimId,
      verdict: 'confirmed' as const,
      summary: 'from a prior run',
      evidence: [],
      independentEvidence: true,
      validator: {
        name: EXA_VALIDATOR_NAME,
        model: i === 0 ? EXA_DEEP_MODEL : EXA_CONTENTS_JUDGE_MODEL,
      },
    }));
    let calls = 0;
    const counting: ClaimValidator = async (claim, person) => {
      calls += 1;
      return confirming(claim, person);
    };
    const result = await runValidate(ctx, counting);
    expect(result.ok).toBe(true);
    expect(calls).toBe(allClaims.length - 2);
  });

  it('re-validates verdicts produced by a different validator identity on resume', async () => {
    // Codex P2 on PR #11: settling on claimId alone let pre-calibration
    // verdicts survive --resume-from untouched. Post-D4 the identity match is
    // the exa stamp — sonar-stamped verdicts invalidating on the first resume
    // is DESIRED re-validation, not a bug (s3-exa-validation design.md §5).
    const ctx = makeCtx([fixtureCandidate]);
    const allClaims = deriveClaims(fixtureCandidate);
    ctx.state.verdicts = allClaims.map((c, i) => ({
      claimId: c.claimId,
      verdict: 'confirmed' as const,
      summary: 'from a prior run',
      evidence: [],
      independentEvidence: true,
      // First claim: legacy sonar stamp. Second: failed call (no stamp). Rest: current exa.
      ...(i === 0
        ? { sonar: { model: SONAR_MODEL } }
        : i === 1
          ? {}
          : { validator: { name: EXA_VALIDATOR_NAME, model: EXA_DEEP_MODEL } }),
    }));
    let calls = 0;
    const counting: ClaimValidator = async (claim, person) => {
      calls += 1;
      return confirming(claim, person);
    };
    const result = await runValidate(ctx, counting);
    expect(result.ok).toBe(true);
    expect(calls).toBe(2); // the sonar-stamped verdict and the unstamped one re-enter the queue
  });

  it('sums exaCostUsd from the validator stamps of this run’s verdicts', async () => {
    const stamped: ClaimValidator = async (claim) => ({
      claimId: claim.claimId,
      verdict: 'confirmed',
      summary: 'ok',
      evidence: [],
      independentEvidence: true,
      validator: { name: EXA_VALIDATOR_NAME, model: EXA_DEEP_MODEL, costUsd: 0.015 },
    });
    const ctx = makeCtx([fixtureCandidate]);
    const result = await runValidate(ctx, stamped);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const settled = result.value.verdicts.filter((v) => v.verdict !== 'skipped');
      expect(result.value.exaCostUsd).toBeCloseTo(settled.length * 0.015, 10);
      expect(result.value.sonarCostUsd).toBe(0);
    }
  });

  it('records the verdict’s validator stamp in the audit cell', async () => {
    const stamped: ClaimValidator = async (claim) => ({
      claimId: claim.claimId,
      verdict: 'confirmed',
      summary: 'ok',
      evidence: [],
      independentEvidence: true,
      validator: { name: EXA_VALIDATOR_NAME, model: EXA_DEEP_MODEL, costUsd: 0.015 },
    });
    const ctx = makeCtx([fixtureCandidate], 1);
    const result = await runValidate(ctx, stamped);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.cells[0]?.processing.validator).toEqual({
        name: EXA_VALIDATOR_NAME,
        model: EXA_DEEP_MODEL,
        costUsd: 0.015,
      });
    }
  });

  it('re-validates previously-skipped claims when fresh budget is available', async () => {
    const ctx = makeCtx([fixtureCandidate]);
    const allClaims = deriveClaims(fixtureCandidate);
    // Simulate a prior budget-exhausted run: every claim carries a skipped verdict.
    ctx.state.verdicts = allClaims.map((c) => ({
      claimId: c.claimId,
      verdict: 'skipped' as const,
      summary: 'validation budget exhausted (--max-validations)',
      evidence: [],
      independentEvidence: false,
    }));
    let calls = 0;
    const counting: ClaimValidator = async (claim, person) => {
      calls += 1;
      return confirming(claim, person);
    };
    const result = await runValidate(ctx, counting);
    expect(result.ok).toBe(true);
    expect(calls).toBe(allClaims.length); // skipped ≠ settled — all re-enter the queue
  });

  it('marks claims beyond the budget as skipped, never silently passed', async () => {
    const ctx = makeCtx([fixtureCandidate], 2);
    const result = await runValidate(ctx, confirming);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const skipped = result.value.verdicts.filter((v) => v.verdict === 'skipped');
      const executed = result.value.verdicts.filter((v) => v.verdict !== 'skipped');
      expect(executed).toHaveLength(2);
      expect(skipped.length).toBe(deriveClaims(fixtureCandidate).length - 2);
    }
  });

  it('applies the independence downgrade to criterion claims only (Q1)', async () => {
    const dependentRefuter: ClaimValidator = async (claim) => ({
      claimId: claim.claimId,
      verdict: 'refuted',
      summary: 'same-source refutation',
      evidence: [],
      independentEvidence: false,
    });
    const ctx = makeCtx([fixtureCandidate]);
    const result = await runValidate(ctx, dependentRefuter);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const criterion = result.value.verdicts.filter((v) => v.claimId.startsWith('crit-'));
      const enrichment = result.value.verdicts.filter((v) => v.claimId.startsWith('enr-'));
      expect(criterion.length).toBeGreaterThan(0);
      expect(enrichment.length).toBeGreaterThan(0);
      // Drop-gating refutations still need evidence beyond Websets' citations…
      expect(criterion.every((v) => v.verdict === 'unverifiable')).toBe(true);
      // …but profile-cited enrichment corrections are effective (Q1 ratified).
      expect(enrichment.every((v) => v.verdict === 'refuted')).toBe(true);
    }
  });
});
