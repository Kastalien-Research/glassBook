import fs from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import {
  ExaDeepResponseSchema,
  buildDeepQuery,
  buildDeepSystemPrompt,
  buildJudgePrompt,
  isCurrentExaVerdict,
  makeExaClaimValidator,
  EXA_VALIDATOR_NAME,
  EXA_DEEP_MODEL,
  EXA_CONTENTS_JUDGE_MODEL,
  type JudgeFn,
} from './exa-validator.mjs';
import type { CandidateClaim } from './schemas.mjs';

/**
 * Wire-shape fixtures are live POST /search (type deep-reasoning) envelopes
 * captured by the S3 spike probes — the source of truth for the Exa response
 * shape (exa-js 2.3.0 lags the API; implementation-plan.md "Exa wire shapes
 * come from the committed probe fixtures").
 */
const deepFixture = JSON.parse(
  fs.readFileSync(new URL('./fixtures/exa-deep-raw.json', import.meta.url), 'utf8'),
) as { envelopes: Record<string, { output: { content: unknown; grounding: unknown } }> };

const criterionClaim: CandidateClaim = {
  candidateId: 'witem_1',
  claimId: 'crit-0-witem_1',
  text: 'About Jane Doe: Has between 4 and 8 years of professional engineering experience',
  source: { kind: 'criterion', ref: 'yoe' },
  websetsReferences: ['https://www.linkedin.com/in/jane-doe'],
};

const enrichmentClaim: CandidateClaim = {
  candidateId: 'witem_1',
  claimId: 'enr-wenrich_1-witem_1',
  text: 'For Jane Doe, "Current job title and employer" is: Engineer at Utility Co.',
  source: { kind: 'enrichment', ref: 'wenrich_1' },
  websetsReferences: ['https://www.linkedin.com/in/jane-doe'],
};

const person = {
  name: 'Jane Doe',
  url: 'https://www.linkedin.com/in/jane-doe',
  position: 'Power Systems Engineer',
  company: 'Utility Co',
  location: 'Austin, TX',
};

const NOW = new Date('2026-07-06T12:00:00Z');

interface DeepContent {
  supported: boolean;
  confidence: string;
  summary?: string;
}

/** A /search deep-reasoning envelope in the probe-verified wire shape. */
function deepEnvelope(
  content: DeepContent,
  opts: { citations?: string[]; contentAsString?: boolean; costUsd?: number } = {},
): unknown {
  const body = { summary: 'test summary', ...content };
  return {
    output: {
      content: opts.contentAsString ? JSON.stringify(body) : body,
      grounding: [
        {
          field: 'summary',
          citations: (opts.citations ?? ['https://independent.example.com']).map((url) => ({
            url,
            title: 'Source',
          })),
          confidence: 'high',
        },
      ],
    },
    costDollars: { total: opts.costUsd ?? 0.015 },
    requestId: 'req_1',
  };
}

/** A /contents envelope in the probe-verified wire shape. */
function contentsEnvelope(text: string, costUsd = 0.001): unknown {
  return {
    results: [{ url: person.url, text }],
    statuses: [{ id: person.url, status: 'success' }],
    costDollars: { total: costUsd },
  };
}

function fetchStub(
  handler: (url: string, body: Record<string, unknown>) => unknown,
): typeof fetch & { calls: { url: string; body: Record<string, unknown> }[] } {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fn = (async (input: unknown, init?: { body?: string }) => {
    const url = String(input);
    const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
    calls.push({ url, body });
    return new Response(JSON.stringify(handler(url, body)), { status: 200 });
  }) as unknown as typeof fetch & { calls: typeof calls };
  fn.calls = calls;
  return fn;
}

const judgeStub =
  (verdict: DeepContent): JudgeFn =>
  async () =>
    ({ summary: 'judge summary', ...verdict }) as never;

describe('ExaDeepResponseSchema (probe-captured wire shape, fails loud)', () => {
  it.each(Object.entries(deepFixture.envelopes))('parses the %s spike envelope', (_, raw) => {
    const parsed = ExaDeepResponseSchema.parse(raw);
    expect(typeof parsed.output.content).toBe('object');
  });

  it('parses output.content arriving as a JSON string (the documented shape)', () => {
    const parsed = ExaDeepResponseSchema.parse(
      deepEnvelope({ supported: true, confidence: 'high' }, { contentAsString: true }),
    );
    expect(typeof parsed.output.content).toBe('string');
  });

  it('rejects an envelope with no output', () => {
    expect(ExaDeepResponseSchema.safeParse({ results: [] }).success).toBe(false);
  });
});

describe('prompts (S2-frozen framing, split query/systemPrompt per Exa docs)', () => {
  it('query anchors the person for namesake disambiguation', () => {
    const query = buildDeepQuery(criterionClaim, person);
    expect(query).toContain(criterionClaim.text);
    expect(query).toContain(person.url);
    expect(query).toContain('Power Systems Engineer');
  });

  it('system prompt carries namesake, tolerance, and date-anchor clauses', () => {
    const system = buildDeepSystemPrompt(NOW);
    expect(system).toContain('namesake');
    expect(system).toContain('approximately N');
    expect(system).toContain("Today's date is 2026-07-06");
  });

  it('judge prompt confines judgment to the fetched profile text', () => {
    const prompt = buildJudgePrompt(enrichmentClaim, person, 'PROFILE TEXT HERE', NOW);
    expect(prompt).toContain(enrichmentClaim.text);
    expect(prompt).toContain('PROFILE TEXT HERE');
    expect(prompt).toContain('approximately N');
    expect(prompt).toContain("Today's date is 2026-07-06");
  });
});

describe('criterion route (deep-reasoning /search)', () => {
  it.each([
    ['high', true, 'confirmed'],
    ['medium', true, 'confirmed'],
    ['high', false, 'refuted'],
    ['medium', false, 'refuted'],
    ['low', true, 'unverifiable'],
    ['low', false, 'unverifiable'],
    ['insufficient_evidence', true, 'unverifiable'],
  ])('confidence=%s supported=%s → %s', async (confidence, supported, expected) => {
    const fetchFn = fetchStub(() => deepEnvelope({ supported, confidence }));
    const validate = makeExaClaimValidator({ apiKey: 'k', fetchFn, judge: judgeStub({} as never) });
    const verdict = await validate(criterionClaim, person);
    expect(verdict.verdict).toBe(expected);
    expect(verdict.claimId).toBe(criterionClaim.claimId);
  });

  it('routes criterion claims to POST /search with deep-reasoning + outputSchema', async () => {
    const fetchFn = fetchStub(() => deepEnvelope({ supported: true, confidence: 'high' }));
    const validate = makeExaClaimValidator({ apiKey: 'k', fetchFn });
    await validate(criterionClaim, person);
    expect(fetchFn.calls).toHaveLength(1);
    expect(fetchFn.calls[0]!.url).toBe('https://api.exa.ai/search');
    expect(fetchFn.calls[0]!.body.type).toBe('deep-reasoning');
    expect(fetchFn.calls[0]!.body.outputSchema).toBeDefined();
    expect(fetchFn.calls[0]!.body.systemPrompt).toContain('namesake');
  });

  it('collects deduplicated grounding citations as stance-aware evidence', async () => {
    const fetchFn = fetchStub(() =>
      deepEnvelope(
        { supported: false, confidence: 'high' },
        { citations: ['https://a.example.com', 'https://a.example.com', 'https://b.example.com'] },
      ),
    );
    const validate = makeExaClaimValidator({ apiKey: 'k', fetchFn });
    const verdict = await validate(criterionClaim, person);
    expect(verdict.evidence.map((e) => e.url)).toEqual([
      'https://a.example.com',
      'https://b.example.com',
    ]);
    expect(verdict.evidence.every((e) => e.stance === 'refutes')).toBe(true);
    expect(verdict.independentEvidence).toBe(true);
  });

  it('parses string-JSON output.content (the documented wire shape)', async () => {
    const fetchFn = fetchStub(() =>
      deepEnvelope({ supported: true, confidence: 'high' }, { contentAsString: true }),
    );
    const validate = makeExaClaimValidator({ apiKey: 'k', fetchFn });
    const verdict = await validate(criterionClaim, person);
    expect(verdict.verdict).toBe('confirmed');
    expect(verdict.summary).toBe('test summary');
  });

  it('marks evidence non-independent when grounding never leaves Websets citations', async () => {
    const fetchFn = fetchStub(() =>
      deepEnvelope(
        { supported: false, confidence: 'high' },
        { citations: ['https://www.linkedin.com/in/jane-doe'] },
      ),
    );
    const validate = makeExaClaimValidator({ apiKey: 'k', fetchFn });
    const verdict = await validate(criterionClaim, person);
    expect(verdict.verdict).toBe('refuted');
    expect(verdict.independentEvidence).toBe(false); // reducer will downgrade this
  });

  it('stamps the verdict with the exa deep identity and the per-call cost', async () => {
    const fetchFn = fetchStub(() =>
      deepEnvelope({ supported: true, confidence: 'high' }, { costUsd: 0.015 }),
    );
    const validate = makeExaClaimValidator({ apiKey: 'k', fetchFn });
    const verdict = await validate(criterionClaim, person);
    expect(verdict.validator).toEqual({
      name: EXA_VALIDATOR_NAME,
      model: EXA_DEEP_MODEL,
      costUsd: 0.015,
    });
    expect(verdict.sonar).toBeUndefined();
  });
});

describe('enrichment route (/contents livecrawl + local judge)', () => {
  it('routes enrichment claims to POST /contents on the profile URL', async () => {
    const fetchFn = fetchStub(() => contentsEnvelope('Jane Doe — Engineer at Utility Co'));
    const judge = vi.fn(judgeStub({ supported: true, confidence: 'high' }));
    const validate = makeExaClaimValidator({ apiKey: 'k', fetchFn, judge });
    const verdict = await validate(enrichmentClaim, person);
    expect(fetchFn.calls).toHaveLength(1);
    expect(fetchFn.calls[0]!.url).toBe('https://api.exa.ai/contents');
    expect(fetchFn.calls[0]!.body.urls).toEqual([person.url]);
    expect(fetchFn.calls[0]!.body.livecrawl).toBe('preferred');
    expect(judge).toHaveBeenCalledOnce();
    expect(String(judge.mock.calls[0]![0])).toContain('Jane Doe — Engineer at Utility Co');
    expect(verdict.verdict).toBe('confirmed');
  });

  it('never claims independence: the profile is the item’s own source by construction', async () => {
    const fetchFn = fetchStub(() => contentsEnvelope('profile text'));
    const validate = makeExaClaimValidator({
      apiKey: 'k',
      fetchFn,
      judge: judgeStub({ supported: false, confidence: 'high' }),
    });
    const verdict = await validate(enrichmentClaim, person);
    expect(verdict.verdict).toBe('refuted');
    expect(verdict.independentEvidence).toBe(false); // reducer downgrades unless Q1 lands
    expect(verdict.evidence.map((e) => e.url)).toEqual([person.url]);
  });

  it('maps judge low/insufficient confidence to unverifiable', async () => {
    const fetchFn = fetchStub(() => contentsEnvelope('profile text'));
    const validate = makeExaClaimValidator({
      apiKey: 'k',
      fetchFn,
      judge: judgeStub({ supported: true, confidence: 'insufficient_evidence' }),
    });
    const verdict = await validate(enrichmentClaim, person);
    expect(verdict.verdict).toBe('unverifiable');
  });

  it('stamps the contents-judge identity with the contents fetch cost', async () => {
    const fetchFn = fetchStub(() => contentsEnvelope('profile text', 0.001));
    const validate = makeExaClaimValidator({
      apiKey: 'k',
      fetchFn,
      judge: judgeStub({ supported: true, confidence: 'high' }),
    });
    const verdict = await validate(enrichmentClaim, person);
    expect(verdict.validator).toEqual({
      name: EXA_VALIDATOR_NAME,
      model: EXA_CONTENTS_JUDGE_MODEL,
      costUsd: 0.001,
    });
  });

  it('fetches each profile once across claims and attributes the cost once', async () => {
    const fetchFn = fetchStub(() => contentsEnvelope('profile text', 0.001));
    const validate = makeExaClaimValidator({
      apiKey: 'k',
      fetchFn,
      judge: judgeStub({ supported: true, confidence: 'high' }),
    });
    const second: CandidateClaim = { ...enrichmentClaim, claimId: 'enr-wenrich_2-witem_1' };
    const [v1, v2] = await Promise.all([
      validate(enrichmentClaim, person),
      validate(second, person),
    ]);
    expect(fetchFn.calls).toHaveLength(1);
    const costs = [v1.validator?.costUsd, v2.validator?.costUsd].sort();
    expect(costs).toEqual([0, 0.001]);
  });
});

describe('never-throws contract (one flaky validation cannot destroy a run)', () => {
  it('HTTP failure after retries → unverifiable, unstamped (re-purchased on resume)', async () => {
    const failing: typeof fetch = async () => new Response('rate limited', { status: 429 });
    const validate = makeExaClaimValidator({ apiKey: 'k', fetchFn: failing, retries: 0 });
    const verdict = await validate(criterionClaim, person);
    expect(verdict.verdict).toBe('unverifiable');
    expect(verdict.summary).toContain('429');
    expect(verdict.validator).toBeUndefined();
    expect(verdict.evidence).toEqual([]);
  });

  it('garbage output.content → unverifiable, unstamped', async () => {
    const garbage = fetchStub(() => ({
      output: { content: 'not json at all' },
      costDollars: { total: 0.015 },
    }));
    const validate = makeExaClaimValidator({ apiKey: 'k', fetchFn: garbage, retries: 0 });
    const verdict = await validate(criterionClaim, person);
    expect(verdict.verdict).toBe('unverifiable');
    expect(verdict.summary).toContain('validation call failed');
    expect(verdict.validator).toBeUndefined();
  });

  it('judge failure → unverifiable, unstamped', async () => {
    const fetchFn = fetchStub(() => contentsEnvelope('profile text'));
    const judge: JudgeFn = async () => {
      throw new Error('judge exploded');
    };
    const validate = makeExaClaimValidator({ apiKey: 'k', fetchFn, judge, retries: 0 });
    const verdict = await validate(enrichmentClaim, person);
    expect(verdict.verdict).toBe('unverifiable');
    expect(verdict.summary).toContain('judge exploded');
    expect(verdict.validator).toBeUndefined();
  });

  it('a 200 /contents with a per-URL failure status → unverifiable, unstamped', async () => {
    // Exa reports crawl failures in `statuses`, not via res.ok (contents API
    // docs §error-handling) — a failed fetch must not become a settled verdict.
    const fetchFn = fetchStub(() => ({
      results: [],
      statuses: [{ id: person.url, status: 'error', error: { tag: 'CRAWL_TIMEOUT' } }],
      costDollars: { total: 0.001 },
    }));
    const validate = makeExaClaimValidator({
      apiKey: 'k',
      fetchFn,
      judge: judgeStub({ supported: true, confidence: 'high' }),
      retries: 0,
    });
    const verdict = await validate(enrichmentClaim, person);
    expect(verdict.verdict).toBe('unverifiable');
    expect(verdict.summary).toContain('CRAWL_TIMEOUT');
    expect(verdict.validator).toBeUndefined(); // re-purchased on resume
  });

  it('a 200 /contents with no extracted text → unverifiable, unstamped', async () => {
    const fetchFn = fetchStub(() => contentsEnvelope(''));
    const validate = makeExaClaimValidator({
      apiKey: 'k',
      fetchFn,
      judge: judgeStub({ supported: true, confidence: 'high' }),
      retries: 0,
    });
    const verdict = await validate(enrichmentClaim, person);
    expect(verdict.verdict).toBe('unverifiable');
    expect(verdict.validator).toBeUndefined(); // judging against no text settles nothing
  });

  it('a failed profile fetch is not cached: the next claim retries it', async () => {
    let calls = 0;
    const flaky = (async () => {
      calls += 1;
      if (calls === 1) return new Response('server error', { status: 500 });
      return new Response(JSON.stringify(contentsEnvelope('profile text')), { status: 200 });
    }) as typeof fetch;
    const validate = makeExaClaimValidator({
      apiKey: 'k',
      fetchFn: flaky,
      judge: judgeStub({ supported: true, confidence: 'high' }),
      retries: 0,
    });
    const first = await validate(enrichmentClaim, person);
    expect(first.verdict).toBe('unverifiable');
    const second = await validate({ ...enrichmentClaim, claimId: 'enr-wenrich_2-witem_1' }, person);
    expect(second.verdict).toBe('confirmed');
  });
});

describe('isCurrentExaVerdict (the resume-filter identity match)', () => {
  it('accepts both current exa stamps', () => {
    const base = {
      claimId: 'c1',
      verdict: 'confirmed' as const,
      summary: 's',
      evidence: [],
      independentEvidence: true,
    };
    expect(
      isCurrentExaVerdict({
        ...base,
        validator: { name: EXA_VALIDATOR_NAME, model: EXA_DEEP_MODEL },
      }),
    ).toBe(true);
    expect(
      isCurrentExaVerdict({
        ...base,
        validator: { name: EXA_VALIDATOR_NAME, model: EXA_CONTENTS_JUDGE_MODEL },
      }),
    ).toBe(true);
  });

  it('rejects sonar-stamped, unstamped, and foreign-stamped verdicts', () => {
    const base = {
      claimId: 'c1',
      verdict: 'confirmed' as const,
      summary: 's',
      evidence: [],
      independentEvidence: true,
    };
    expect(
      isCurrentExaVerdict({ ...base, sonar: { model: 'sonar-reasoning-pro', usage: {} } }),
    ).toBe(false);
    expect(isCurrentExaVerdict(base)).toBe(false);
    expect(isCurrentExaVerdict({ ...base, validator: { name: 'exa', model: 'agent' } })).toBe(
      false,
    );
  });
});
