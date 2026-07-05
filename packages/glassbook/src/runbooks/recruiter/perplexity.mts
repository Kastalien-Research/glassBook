import z from 'zod';
import type { ClaimVerdict } from '@srcbook/shared';
import { withRetry } from '../../retry.mjs';
import type { CandidateClaim } from './schemas.mjs';

/**
 * Claim validation via Perplexity Sonar — the fact-checker thick-search pattern
 * (specs/fact-checker/design.md §4-5) with the recruiter prompt frozen by spike S2
 * (specs/recruiter-runbook/scratch/findings.md): person-context anchoring won the
 * shape tournament decisively (87% of real claims settled, zero planted falsehoods
 * falsely confirmed), plus a numeric-tolerance clause for "approximately N" claims.
 *
 * Two post-S2 calibrations from the first live UI run (run 7bpavoa9bq6jvv2buob2n8mgtk):
 * the prompt now anchors today's date (Sonar otherwise computes "years to present"
 * against its training-era date — a true 5-10y-experience claim was refuted as
 * "roughly 4 years"), and the model is sonar-reasoning-pro (CoT settles multi-step
 * temporal claims that sonar-pro answered incoherently).
 */

export const SONAR_MODEL = 'sonar-reasoning-pro';

export interface PersonContext {
  readonly name: string;
  readonly url: string;
  readonly position?: string | null;
  readonly company?: string | null;
  readonly location?: string | null;
}

const DISAMBIGUATION =
  'The claim concerns one specific person. If you cannot confidently establish that the ' +
  'sources you find refer to this exact person (not a namesake), respond with confidence ' +
  '"insufficient_evidence". Never judge the claim based on a different person with a similar name.';

const NUMERIC_TOLERANCE =
  'For numeric claims phrased as "approximately N", treat values within ±1 year (for ' +
  'durations) or ±20% (for other quantities) as satisfying the claim.';

/** The S2-frozen prompt (shape C + tolerance) plus the date anchor. Exported so tests can pin it. */
export function buildValidationPrompt(
  claim: CandidateClaim,
  person: PersonContext,
  now: Date,
): string {
  return [
    'Fact-check this claim about a specific person.',
    '',
    `Claim: ${claim.text}`,
    '',
    `Person identification (to disambiguate from namesakes): profile URL ${person.url}; ` +
      `current position: ${person.position ?? 'unknown'}; company: ${person.company ?? 'unknown'}; ` +
      `location: ${person.location ?? 'unknown'}.`,
    '',
    DISAMBIGUATION,
    NUMERIC_TOLERANCE,
    `Today's date is ${now.toISOString().slice(0, 10)}. Evaluate claims about durations, ` +
      'years of experience, ages, or recency by computing against this date.',
  ].join('\n');
}

/**
 * Sonar reasoning models emit a `<think>` block before the JSON object and
 * `response_format` does not strip it (docs.perplexity.ai/guides/structured-outputs).
 * Extract the JSON payload; plain JSON passes through untouched.
 */
export function extractSonarJson(content: string): string {
  const thinkEnd = content.lastIndexOf('</think>');
  const body = thinkEnd === -1 ? content : content.slice(thinkEnd + '</think>'.length);
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end < start) throw new Error('no JSON object in Sonar response');
  return body.slice(start, end + 1);
}

const SonarResponseSchema = z.object({
  supported: z.boolean(),
  confidence: z.enum(['high', 'medium', 'low', 'insufficient_evidence']),
  summary: z.string(),
  evidence: z.array(
    z.object({
      url: z.string(),
      stance: z.enum(['supports', 'refutes']),
      excerpt: z.string(),
    }),
  ),
});

// Hand-written JSON schema for Sonar's response_format (per the fact-checker's
// generate-vs-handwrite finding). Must stay in sync with SonarResponseSchema.
const RESPONSE_FORMAT = {
  type: 'json_schema',
  json_schema: {
    schema: {
      type: 'object',
      properties: {
        supported: { type: 'boolean' },
        confidence: {
          type: 'string',
          enum: ['high', 'medium', 'low', 'insufficient_evidence'],
        },
        summary: { type: 'string' },
        evidence: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              url: { type: 'string' },
              stance: { type: 'string', enum: ['supports', 'refutes'] },
              excerpt: { type: 'string' },
            },
            required: ['url', 'stance', 'excerpt'],
          },
        },
      },
      required: ['supported', 'confidence', 'summary', 'evidence'],
    },
  },
} as const;

export interface ValidateClaimOptions {
  readonly apiKey: string;
  /** Injected for tests. */
  readonly fetchFn?: typeof fetch;
  readonly retries?: number;
  /** Injected for tests; defaults to the wall clock. Anchors the prompt's date. */
  readonly now?: Date;
}

/** Extract Sonar's total cost (USD) from a verdict's provenance, if present. */
export function sonarCostOf(verdict: ClaimVerdict): number {
  const usage = verdict.sonar?.usage as { cost?: { total_cost?: number } } | undefined;
  return usage?.cost?.total_cost ?? 0;
}

/**
 * Validate one claim. Never throws: a call that still fails after retries returns
 * an 'unverifiable' verdict carrying the error, so one flaky validation cannot
 * destroy a long Webset run (design.md §8). The independence downgrade is NOT
 * applied here — that is the reducer's job (sections/validate.mts).
 */
export async function validateClaim(
  claim: CandidateClaim,
  person: PersonContext,
  opts: ValidateClaimOptions,
): Promise<ClaimVerdict> {
  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const response = await withRetry(
      async () => {
        const res = await fetchFn('https://api.perplexity.ai/chat/completions', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${opts.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: SONAR_MODEL,
            messages: [
              {
                role: 'user',
                content: buildValidationPrompt(claim, person, opts.now ?? new Date()),
              },
            ],
            response_format: RESPONSE_FORMAT,
            web_search_options: { search_context_size: 'medium' },
          }),
        });
        if (!res.ok) throw new Error(`sonar ${res.status}: ${await res.text()}`);
        return res.json() as Promise<{
          choices: { message: { content: string } }[];
          usage?: unknown;
        }>;
      },
      { retries: opts.retries },
    );

    const parsed = SonarResponseSchema.parse(
      JSON.parse(extractSonarJson(response.choices[0]!.message.content)),
    );
    const verdict =
      parsed.confidence === 'low' || parsed.confidence === 'insufficient_evidence'
        ? 'unverifiable' // `supported` is unreliable here and is deliberately ignored
        : parsed.supported
          ? 'confirmed'
          : 'refuted';

    // Independence is stance-aware: the evidence backing THIS verdict must go
    // beyond Websets' own citations. A supporting URL from elsewhere cannot
    // legitimize a refutation whose only refuting source is Websets' citation
    // (the drop-gating invariant, design.md §4).
    const verdictStance = verdict === 'refuted' ? 'refutes' : 'supports';
    return {
      claimId: claim.claimId,
      verdict,
      summary: parsed.summary,
      evidence: parsed.evidence,
      independentEvidence: parsed.evidence.some(
        (e) => e.stance === verdictStance && !claim.websetsReferences.includes(e.url),
      ),
      sonar: { model: SONAR_MODEL, usage: response.usage },
    };
  } catch (e) {
    return {
      claimId: claim.claimId,
      verdict: 'unverifiable',
      summary: `validation call failed: ${e instanceof Error ? e.message : String(e)}`,
      evidence: [],
      independentEvidence: false,
    };
  }
}
