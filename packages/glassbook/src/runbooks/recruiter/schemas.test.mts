import { describe, it, expect } from 'vitest';
import { IntakePlanSchema, WebsetSpecSchema, CandidateClaimSchema } from './schemas.mjs';

const validPlan = {
  query: 'Mid-level power systems engineers in Texas at electric utilities',
  criteria: [{ description: 'Has between 4 and 8 years of professional engineering experience' }],
  enrichments: [{ description: 'Current job title and employer', format: 'text' }],
};

describe('IntakePlanSchema', () => {
  it('accepts a valid plan', () => {
    expect(IntakePlanSchema.safeParse(validPlan).success).toBe(true);
  });

  it('rejects zero criteria (criteria are the hard requirements)', () => {
    expect(IntakePlanSchema.safeParse({ ...validPlan, criteria: [] }).success).toBe(false);
  });

  it('rejects more than 5 criteria (Websets API limit)', () => {
    const criteria = Array.from({ length: 6 }, (_, i) => ({ description: `criterion ${i}` }));
    expect(IntakePlanSchema.safeParse({ ...validPlan, criteria }).success).toBe(false);
  });

  it('rejects more than 10 enrichments (Websets API limit)', () => {
    const enrichments = Array.from({ length: 11 }, (_, i) => ({
      description: `column ${i}`,
      format: 'text',
    }));
    expect(IntakePlanSchema.safeParse({ ...validPlan, enrichments }).success).toBe(false);
  });

  it('rejects an unknown enrichment format', () => {
    const bad = { ...validPlan, enrichments: [{ description: 'x', format: 'spreadsheet' }] };
    expect(IntakePlanSchema.safeParse(bad).success).toBe(false);
  });
});

describe('WebsetSpecSchema', () => {
  it('requires count and the person entity type on top of the plan', () => {
    expect(WebsetSpecSchema.safeParse(validPlan).success).toBe(false);
    expect(
      WebsetSpecSchema.safeParse({ ...validPlan, count: 25, entityType: 'person' }).success,
    ).toBe(true);
    expect(
      WebsetSpecSchema.safeParse({ ...validPlan, count: 25, entityType: 'company' }).success,
    ).toBe(false);
  });
});

describe('CandidateClaimSchema', () => {
  it('binds a claim to its source kind and Websets references', () => {
    const claim = {
      candidateId: 'witem_1',
      claimId: 'crit-0-witem_1',
      text: 'Jane Doe has between 4 and 8 years of professional engineering experience.',
      source: { kind: 'criterion', ref: 'crit-0' },
      websetsReferences: ['https://www.linkedin.com/in/jane-doe'],
    };
    expect(CandidateClaimSchema.safeParse(claim).success).toBe(true);
    expect(
      CandidateClaimSchema.safeParse({ ...claim, source: { kind: 'gossip', ref: 'x' } }).success,
    ).toBe(false);
  });
});
