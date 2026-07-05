import { describe, it, expect } from 'vitest';
import { buildValidationPrompt, validateClaim } from './perplexity.mjs';
import type { CandidateClaim } from './schemas.mjs';

const claim: CandidateClaim = {
  candidateId: 'witem_1',
  claimId: 'crit-0-witem_1',
  text: 'About Jane Doe: Has between 4 and 8 years of professional engineering experience',
  source: { kind: 'criterion', ref: 'yoe' },
  websetsReferences: ['https://www.linkedin.com/in/jane-doe'],
};

const person = {
  name: 'Jane Doe',
  url: 'https://www.linkedin.com/in/jane-doe',
  position: 'Power Systems Engineer',
  company: 'Utility Co',
  location: 'Austin, TX',
};

function sonarReply(body: {
  supported: boolean;
  confidence: string;
  evidence?: { url: string; stance: string; excerpt: string }[];
}): typeof fetch {
  return (async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: 'test summary',
                evidence: [],
                ...body,
              }),
            },
          },
        ],
        usage: { cost: { total_cost: 0.017 } },
      }),
      { status: 200 },
    )) as typeof fetch;
}

describe('buildValidationPrompt (S2-frozen shape)', () => {
  it('anchors the person and carries the disambiguation + tolerance clauses', () => {
    const prompt = buildValidationPrompt(claim, person);
    expect(prompt).toContain(person.url);
    expect(prompt).toContain('Power Systems Engineer');
    expect(prompt).toContain('not a namesake');
    expect(prompt).toContain('approximately N');
  });
});

describe('validateClaim verdict mapping (fact-checker translation table)', () => {
  it.each([
    ['high', true, 'confirmed'],
    ['medium', true, 'confirmed'],
    ['high', false, 'refuted'],
    ['medium', false, 'refuted'],
    ['low', true, 'unverifiable'],
    ['low', false, 'unverifiable'],
    ['insufficient_evidence', true, 'unverifiable'],
  ])('confidence=%s supported=%s → %s', async (confidence, supported, expected) => {
    const verdict = await validateClaim(claim, person, {
      apiKey: 'k',
      fetchFn: sonarReply({ supported, confidence }),
    });
    expect(verdict.verdict).toBe(expected);
    expect(verdict.claimId).toBe(claim.claimId);
  });

  it('flags independent evidence only when a URL is outside Websets citations', async () => {
    const sameSource = await validateClaim(claim, person, {
      apiKey: 'k',
      fetchFn: sonarReply({
        supported: false,
        confidence: 'high',
        evidence: [
          { url: 'https://www.linkedin.com/in/jane-doe', stance: 'refutes', excerpt: 'x' },
        ],
      }),
    });
    expect(sameSource.independentEvidence).toBe(false);

    const independent = await validateClaim(claim, person, {
      apiKey: 'k',
      fetchFn: sonarReply({
        supported: false,
        confidence: 'high',
        evidence: [{ url: 'https://tx-pe-registry.example.com', stance: 'refutes', excerpt: 'x' }],
      }),
    });
    expect(independent.independentEvidence).toBe(true);
  });

  it('independence is stance-aware: an outside supporting URL cannot legitimize a refutation', async () => {
    const mixed = await validateClaim(claim, person, {
      apiKey: 'k',
      fetchFn: sonarReply({
        supported: false,
        confidence: 'high',
        evidence: [
          // The only refuting source is Websets' own citation…
          { url: 'https://www.linkedin.com/in/jane-doe', stance: 'refutes', excerpt: 'x' },
          // …and the outside URL merely supports.
          { url: 'https://conference-bio.example.com', stance: 'supports', excerpt: 'y' },
        ],
      }),
    });
    expect(mixed.verdict).toBe('refuted');
    expect(mixed.independentEvidence).toBe(false); // reducer will downgrade this
  });

  it('never throws: a garbage response becomes unverifiable with the error recorded', async () => {
    const garbage: typeof fetch = async () =>
      new Response('{"choices":[{"message":{"content":"not json at all"}}]}', { status: 200 });
    const verdict = await validateClaim(claim, person, {
      apiKey: 'k',
      fetchFn: garbage,
      retries: 0,
    });
    expect(verdict.verdict).toBe('unverifiable');
    expect(verdict.summary).toContain('validation call failed');
    expect(verdict.evidence).toEqual([]);
  });

  it('never throws: an HTTP failure after retries becomes unverifiable', async () => {
    const failing: typeof fetch = async () => new Response('rate limited', { status: 429 });
    const verdict = await validateClaim(claim, person, {
      apiKey: 'k',
      fetchFn: failing,
      retries: 0,
    });
    expect(verdict.verdict).toBe('unverifiable');
    expect(verdict.summary).toContain('429');
  });
});
