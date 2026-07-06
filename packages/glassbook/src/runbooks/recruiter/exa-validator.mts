import z from 'zod';
import type { ClaimVerdict } from '@srcbook/shared';
import { withRetry } from '../../retry.mjs';
import type { UsageMeter } from '../../cost.mjs';
import type { CandidateClaim } from './schemas.mjs';
import type { PersonContext } from './perplexity.mjs';

/**
 * Claim validation via Exa, kind-routed (s3-exa-validation design.md §5, OQ1
 * resolved by the spike in findings-exa-replay.md):
 *
 * - criterion claims → deep-reasoning Deep Search (one sync POST /search):
 *   independent web evidence for the drop-gating decisions, with automatic
 *   field-level grounding as the evidence trail.
 * - enrichment claims → POST /contents (livecrawl preferred) on the profile
 *   URL + a local judge on the configured glassbook model: the profile is the
 *   source of truth for enrichment values, at ~1/75th the deep-search cost.
 *
 * Raw REST throughout: exa-js 2.3.0 predates the deep search types and its
 * ResearchClient targets the deprecated Research API. Wire shapes are pinned
 * by the committed spike fixtures, not SDK types.
 *
 * The prompt framing is the S2-frozen validation framing (namesake
 * disambiguation, numeric tolerance, date anchor) as replayed by the spike
 * probes — one-shot judge prompts are calibration-fragile, so the text is
 * frozen and fixture-tested rather than re-derived.
 */

export const EXA_VALIDATOR_NAME = 'exa';
/** Identity stamp of the criterion route (the Exa search type). */
export const EXA_DEEP_MODEL = 'deep-reasoning';
/** Identity stamp of the enrichment route (contents fetch + local judge). */
export const EXA_CONTENTS_JUDGE_MODEL = 'contents-judge';

/**
 * The resume filter's identity match (validate.mts): a verdict is settled only
 * if this pipeline's current validator produced it. Sonar-stamped and unstamped
 * verdicts are deliberately re-purchased on the first post-D4 resume.
 */
export function isCurrentExaVerdict(verdict: ClaimVerdict): boolean {
  return (
    verdict.validator?.name === EXA_VALIDATOR_NAME &&
    (verdict.validator.model === EXA_DEEP_MODEL ||
      verdict.validator.model === EXA_CONTENTS_JUDGE_MODEL)
  );
}

// ---------------------------------------------------------------------------
// Wire shapes (pinned by spike fixtures: fixtures/exa-deep-raw.json)
// ---------------------------------------------------------------------------

const ExaVerdictContentSchema = z.object({
  supported: z.boolean(),
  confidence: z.enum(['high', 'medium', 'low', 'insufficient_evidence']),
  summary: z.string(),
});

export type ExaVerdictContent = z.infer<typeof ExaVerdictContentSchema>;

/**
 * Deep Search response envelope. Docs say `output.content` is a JSON string;
 * the spike observed it arriving pre-parsed on all 42 calls — accept both and
 * normalize in code. Grounding is automatic (never requested via outputSchema).
 */
export const ExaDeepResponseSchema = z.object({
  output: z.object({
    content: z.union([z.string(), ExaVerdictContentSchema]),
    grounding: z
      .array(
        z.object({
          field: z.string(),
          citations: z.array(z.object({ url: z.string(), title: z.string().nullish() })).optional(),
        }),
      )
      .optional(),
  }),
  costDollars: z.object({ total: z.number() }).optional(),
});

export const ExaContentsResponseSchema = z.object({
  results: z.array(z.object({ url: z.string().optional(), text: z.string().optional() })),
  // Per-URL crawl failures arrive here with HTTP 200 (contents API docs
  // §error-handling) — res.ok alone does not mean the fetch succeeded.
  statuses: z
    .array(
      z.object({
        id: z.string().optional(),
        status: z.string().optional(),
        error: z.object({ tag: z.string().optional() }).passthrough().optional(),
      }),
    )
    .optional(),
  costDollars: z.object({ total: z.number() }).optional(),
});

// ---------------------------------------------------------------------------
// Prompts (S2-frozen framing, split query/systemPrompt per Exa docs)
// ---------------------------------------------------------------------------

const NUMERIC_TOLERANCE =
  'For numeric claims phrased as "approximately N", treat values within ±1 year (for durations) ' +
  'or ±20% (for other quantities) as satisfying the claim.';

function dateAnchor(now: Date): string {
  return (
    `Today's date is ${now.toISOString().slice(0, 10)}. Evaluate durations, years of experience, ` +
    'ages, and recency by computing against this date.'
  );
}

export function buildDeepQuery(claim: CandidateClaim, person: PersonContext): string {
  return [
    'Fact-check this claim about a specific person.',
    `Claim: ${claim.text}`,
    `Person identification (to disambiguate from namesakes): profile URL ${person.url}; ` +
      `current position: ${person.position ?? 'unknown'}; company: ${person.company ?? 'unknown'}; ` +
      `location: ${person.location ?? 'unknown'}.`,
  ].join('\n');
}

export function buildDeepSystemPrompt(now: Date): string {
  return (
    'You are validating a factual claim about one specific person. ' +
    'If you cannot confidently establish that the sources refer to this exact person (not a namesake), ' +
    'set confidence to "insufficient_evidence". Never judge the claim based on a different person with a similar name. ' +
    `${NUMERIC_TOLERANCE} ` +
    dateAnchor(now)
  );
}

export function buildJudgePrompt(
  claim: CandidateClaim,
  person: PersonContext,
  profileText: string,
  now: Date,
): string {
  return [
    "Fact-check this claim using ONLY the person's profile text below.",
    '',
    `Claim: ${claim.text}`,
    '',
    `Profile URL: ${person.url}`,
    '',
    'If the profile text is insufficient to judge the claim, set confidence to "insufficient_evidence". ' +
      `${NUMERIC_TOLERANCE} ` +
      dateAnchor(now),
    '',
    `Profile text:\n\n${profileText || '(fetch returned no text)'}`,
  ].join('\n');
}

// JSON Schema twin of ExaVerdictContentSchema for Exa's outputSchema parameter
// (shape only — citation/confidence fields must NOT be requested; grounding is
// automatic). Must stay in sync with ExaVerdictContentSchema.
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    supported: { type: 'boolean' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low', 'insufficient_evidence'] },
    summary: { type: 'string' },
  },
  required: ['supported', 'confidence', 'summary'],
} as const;

// ---------------------------------------------------------------------------
// The validator
// ---------------------------------------------------------------------------

/** Local judge over fetched profile text; injected in tests. */
export type JudgeFn = (prompt: string) => Promise<ExaVerdictContent>;

export interface ExaValidatorOptions {
  readonly apiKey: string;
  /** Injected for tests; defaults to the configured glassbook model. */
  readonly judge?: JudgeFn;
  /** Records judge token usage when the default judge runs. */
  readonly meter?: UsageMeter;
  /** Injected for tests. */
  readonly fetchFn?: typeof fetch;
  readonly retries?: number;
  /** Injected for tests; defaults to the wall clock. Anchors the prompts' date. */
  readonly now?: Date;
}

function verdictOf(content: ExaVerdictContent): 'confirmed' | 'refuted' | 'unverifiable' {
  return content.confidence === 'low' || content.confidence === 'insufficient_evidence'
    ? 'unverifiable' // `supported` is unreliable here and is deliberately ignored
    : content.supported
      ? 'confirmed'
      : 'refuted';
}

function defaultJudge(meter?: UsageMeter): JudgeFn {
  return async (prompt) => {
    // Dynamic import: subagent.mjs pulls in @srcbook/api/headless, whose DB
    // migration runs at import time — keep that out of this module's static
    // graph so importing the validator (tests, isCurrentExaVerdict callers)
    // never touches the database.
    const { runPlanSubagent } = await import('../../subagent.mjs');
    const result = await runPlanSubagent({
      system: 'You fact-check one claim against one profile text and report a verdict.',
      prompt,
      schema: ExaVerdictContentSchema,
      schemaName: 'claim_verdict',
      role: 'worker',
      ...(meter ? { meter } : {}),
    });
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };
}

/**
 * Build the kind-routed ClaimValidator. Never throws: a call that still fails
 * after retries returns an unstamped 'unverifiable' verdict carrying the error,
 * so one flaky validation cannot destroy a long Webset run — and the missing
 * stamp makes a resumed run re-purchase the claim. The independence downgrade
 * is NOT applied here — that is the reducer's job (sections/validate.mts).
 */
export function makeExaClaimValidator(
  opts: ExaValidatorOptions,
): (claim: CandidateClaim, person: PersonContext) => Promise<ClaimVerdict> {
  const fetchFn = opts.fetchFn ?? fetch;
  const judge = opts.judge ?? defaultJudge(opts.meter);

  // One /contents fetch per profile URL per run: enrichment claims share their
  // candidate's profile, and the fetch cost is attributed to whichever claim
  // lands it first. Failed fetches are evicted so a later claim can retry.
  const profiles = new Map<string, Promise<{ text: string; costUsd: number }>>();
  const costClaimed = new Set<string>();

  const fetchProfile = (url: string): Promise<{ text: string; costUsd: number }> => {
    const cached = profiles.get(url);
    if (cached) return cached;
    const pending = withRetry(
      async () => {
        const res = await fetchFn('https://api.exa.ai/contents', {
          method: 'POST',
          headers: { 'x-api-key': opts.apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({
            urls: [url],
            text: { maxCharacters: 8000 },
            livecrawl: 'preferred',
          }),
        });
        if (!res.ok) throw new Error(`exa contents ${res.status}: ${await res.text()}`);
        const body = ExaContentsResponseSchema.parse(await res.json());
        // A failed or empty crawl must throw (→ unstamped unverifiable →
        // re-purchased on resume), never settle a verdict on no profile text.
        const status = body.statuses?.find((s) => s.status && s.status !== 'success');
        if (status) {
          throw new Error(
            `exa contents crawl failed for ${url}: ${status.error?.tag ?? status.status}`,
          );
        }
        const text = body.results[0]?.text;
        if (!text) throw new Error(`exa contents returned no text for ${url}`);
        return { text, costUsd: body.costDollars?.total ?? 0 };
      },
      { retries: opts.retries },
    );
    profiles.set(url, pending);
    pending.catch(() => profiles.delete(url));
    return pending;
  };

  const validateCriterion = async (
    claim: CandidateClaim,
    person: PersonContext,
  ): Promise<ClaimVerdict> => {
    const body = await withRetry(
      async () => {
        const res = await fetchFn('https://api.exa.ai/search', {
          method: 'POST',
          headers: { 'x-api-key': opts.apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({
            query: buildDeepQuery(claim, person),
            type: EXA_DEEP_MODEL,
            systemPrompt: buildDeepSystemPrompt(opts.now ?? new Date()),
            outputSchema: OUTPUT_SCHEMA,
          }),
        });
        if (!res.ok) throw new Error(`exa search ${res.status}: ${await res.text()}`);
        return ExaDeepResponseSchema.parse(await res.json());
      },
      { retries: opts.retries },
    );

    const content =
      typeof body.output.content === 'string'
        ? ExaVerdictContentSchema.parse(JSON.parse(body.output.content))
        : body.output.content;
    const verdict = verdictOf(content);

    // Grounding backs the verdict itself, so every citation carries the
    // verdict's stance; independence then reduces to "cites beyond Websets"
    // (the drop-gating invariant, recruiter design.md §4).
    const stance = verdict === 'refuted' ? ('refutes' as const) : ('supports' as const);
    const urls = [
      ...new Set(
        (body.output.grounding ?? []).flatMap((g) => (g.citations ?? []).map((c) => c.url)),
      ),
    ];
    return {
      claimId: claim.claimId,
      verdict,
      summary: content.summary,
      evidence: urls.map((url) => ({ url, stance, excerpt: '' })),
      independentEvidence: urls.some((url) => !claim.websetsReferences.includes(url)),
      validator: {
        name: EXA_VALIDATOR_NAME,
        model: EXA_DEEP_MODEL,
        costUsd: body.costDollars?.total ?? 0,
      },
    };
  };

  const validateEnrichment = async (
    claim: CandidateClaim,
    person: PersonContext,
  ): Promise<ClaimVerdict> => {
    const profile = await fetchProfile(person.url);
    const first = !costClaimed.has(person.url);
    if (first) costClaimed.add(person.url);

    const content = ExaVerdictContentSchema.parse(
      await judge(buildJudgePrompt(claim, person, profile.text, opts.now ?? new Date())),
    );
    const verdict = verdictOf(content);
    const stance = verdict === 'refuted' ? ('refutes' as const) : ('supports' as const);
    return {
      claimId: claim.claimId,
      verdict,
      summary: content.summary,
      evidence: [{ url: person.url, stance, excerpt: content.summary }],
      // The profile is the item's own source by construction — never
      // independent. Under Q1 (ratified 2026-07-06) the reducer's downgrade
      // is scoped to drop-gating claims, so these refutations still correct
      // cells; the honest false here keeps the audit trail truthful.
      independentEvidence: false,
      validator: {
        name: EXA_VALIDATOR_NAME,
        model: EXA_CONTENTS_JUDGE_MODEL,
        costUsd: first ? profile.costUsd : 0,
      },
    };
  };

  return async (claim, person) => {
    try {
      return claim.source.kind === 'enrichment'
        ? await validateEnrichment(claim, person)
        : await validateCriterion(claim, person);
    } catch (e) {
      return {
        claimId: claim.claimId,
        verdict: 'unverifiable',
        summary: `validation call failed: ${e instanceof Error ? e.message : String(e)}`,
        evidence: [],
        independentEvidence: false,
      };
    }
  };
}
