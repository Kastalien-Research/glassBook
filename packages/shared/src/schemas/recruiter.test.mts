import { describe, it, expect } from 'vitest';
import {
  JobSpecSchema,
  CandidateItemSchema,
  ClaimVerdictSchema,
  RunReportSchema,
  RecruiterProgressEventSchema,
  RecruiterRunStatusSchema,
} from './recruiter.mjs';

const minimalJobSpec = {
  jobTitle: 'Mid-Level Power Engineer',
  jobDescription: 'Transmission planning for a Texas utility.',
};

const candidateItem = {
  itemId: 'witem_1',
  name: 'Jane Doe',
  url: 'https://www.linkedin.com/in/jane-doe',
  properties: { type: 'person' },
  criteria: [
    {
      criterion: 'Is based in Texas',
      satisfied: 'yes',
      reasoning: 'Profile lists Austin, TX.',
      references: [{ url: 'https://example.com', title: null, snippet: null }],
    },
  ],
  enrichments: [
    {
      enrichmentId: 'wenrich_1',
      description: 'Current job title and employer',
      format: 'text',
      values: ['Engineer at Utility Co'],
      reasoning: null,
      references: [],
    },
  ],
};

describe('JobSpecSchema', () => {
  it('accepts a minimal spec and defaults requiredCredentials to []', () => {
    const parsed = JobSpecSchema.parse(minimalJobSpec);
    expect(parsed.requiredCredentials).toEqual([]);
  });

  it('rejects a missing jobTitle with a field-level path', () => {
    const result = JobSpecSchema.safeParse({ jobDescription: 'x' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((i) => i.path.join('.'))).toContain('jobTitle');
    }
  });

  it('rejects an empty jobTitle with the required message', () => {
    const result = JobSpecSchema.safeParse({ ...minimalJobSpec, jobTitle: '' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe('jobTitle is required');
    }
  });
});

describe('CandidateItemSchema', () => {
  it('accepts a parsed webset item', () => {
    expect(CandidateItemSchema.parse(candidateItem)).toMatchObject({ itemId: 'witem_1' });
  });

  it('rejects a satisfied value outside yes/no/unclear', () => {
    const bad = {
      ...candidateItem,
      criteria: [{ ...candidateItem.criteria[0], satisfied: 'maybe' }],
    };
    expect(CandidateItemSchema.safeParse(bad).success).toBe(false);
  });

  it('accepts null enrichment values (enrichment produced no result)', () => {
    const withNull = {
      ...candidateItem,
      enrichments: [{ ...candidateItem.enrichments[0], values: null }],
    };
    expect(CandidateItemSchema.safeParse(withNull).success).toBe(true);
  });
});

describe('ClaimVerdictSchema', () => {
  it('accepts a skipped verdict without sonar provenance', () => {
    const parsed = ClaimVerdictSchema.parse({
      claimId: 'c1',
      verdict: 'skipped',
      summary: 'validation budget exhausted',
      evidence: [],
      independentEvidence: false,
    });
    expect(parsed.sonar).toBeUndefined();
  });

  it('still parses a legacy sonar-stamped verdict (pre-D4 sidecars)', () => {
    const parsed = ClaimVerdictSchema.parse({
      claimId: 'c1',
      verdict: 'confirmed',
      summary: 'ok',
      evidence: [],
      independentEvidence: true,
      sonar: { model: 'sonar-reasoning-pro', usage: { cost: { total_cost: 0.014 } } },
    });
    expect(parsed.sonar?.model).toBe('sonar-reasoning-pro');
    expect(parsed.validator).toBeUndefined();
  });

  it('round-trips the validator identity stamp with per-call cost', () => {
    const verdict = {
      claimId: 'c1',
      verdict: 'confirmed',
      summary: 'ok',
      evidence: [],
      independentEvidence: true,
      validator: { name: 'exa', model: 'deep-reasoning', costUsd: 0.015 },
    };
    const parsed = ClaimVerdictSchema.parse(verdict);
    expect(parsed.validator).toEqual(verdict.validator);
  });

  it('accepts a validator stamp without costUsd', () => {
    const parsed = ClaimVerdictSchema.parse({
      claimId: 'c1',
      verdict: 'unverifiable',
      summary: 'profile insufficient',
      evidence: [],
      independentEvidence: false,
      validator: { name: 'exa', model: 'contents-judge' },
    });
    expect(parsed.validator).toEqual({ name: 'exa', model: 'contents-judge' });
  });

  it('rejects a validator stamp missing the model', () => {
    const result = ClaimVerdictSchema.safeParse({
      claimId: 'c1',
      verdict: 'confirmed',
      summary: 'ok',
      evidence: [],
      independentEvidence: true,
      validator: { name: 'exa' },
    });
    expect(result.success).toBe(false);
  });
});

describe('RunReportSchema', () => {
  it('accepts a complete empty-result report', () => {
    const report = {
      jobSpec: JobSpecSchema.parse(minimalJobSpec),
      websetId: 'webset_1',
      discovered: 0,
      candidates: [],
      dropped: [],
      websetsRejected: [],
      totals: { verified: 0, flagged: 0, dropped: 0, websetsRejected: 0, sonarCostUsd: 0 },
    };
    expect(RunReportSchema.safeParse(report).success).toBe(true);
  });

  it('accepts funnel diagnostics (analyzed count + per-criterion success rates)', () => {
    const report = {
      jobSpec: JobSpecSchema.parse(minimalJobSpec),
      websetId: 'webset_1',
      discovered: 3,
      candidates: [],
      dropped: [],
      websetsRejected: [],
      totals: { verified: 0, flagged: 0, dropped: 0, websetsRejected: 0, sonarCostUsd: 0 },
      funnel: {
        analyzed: 333,
        criteria: [
          { description: 'Holds an active PE license', successRate: 15.5 },
          { description: 'Holds a BSEE from an ABET-accredited program', successRate: 8.86 },
        ],
      },
    };
    const parsed = RunReportSchema.safeParse(report);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.funnel).toEqual(report.funnel);
  });

  it('rejects a funnel with a negative analyzed count', () => {
    const report = {
      jobSpec: JobSpecSchema.parse(minimalJobSpec),
      websetId: 'webset_1',
      discovered: 0,
      candidates: [],
      dropped: [],
      websetsRejected: [],
      totals: { verified: 0, flagged: 0, dropped: 0, websetsRejected: 0, sonarCostUsd: 0 },
      funnel: { analyzed: -1, criteria: [] },
    };
    expect(RunReportSchema.safeParse(report).success).toBe(false);
  });

  it('round-trips optional exaCostUsd in totals (absent on pre-D4 reports)', () => {
    const report = {
      jobSpec: JobSpecSchema.parse(minimalJobSpec),
      websetId: 'webset_1',
      discovered: 0,
      candidates: [],
      dropped: [],
      websetsRejected: [],
      totals: {
        verified: 0,
        flagged: 0,
        dropped: 0,
        websetsRejected: 0,
        sonarCostUsd: 0,
        exaCostUsd: 0.075,
      },
    };
    const parsed = RunReportSchema.safeParse(report);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.totals.exaCostUsd).toBe(0.075);
  });

  it('rejects a negative exaCostUsd', () => {
    const report = {
      jobSpec: JobSpecSchema.parse(minimalJobSpec),
      websetId: 'webset_1',
      discovered: 0,
      candidates: [],
      dropped: [],
      websetsRejected: [],
      totals: {
        verified: 0,
        flagged: 0,
        dropped: 0,
        websetsRejected: 0,
        sonarCostUsd: 0,
        exaCostUsd: -0.01,
      },
    };
    expect(RunReportSchema.safeParse(report).success).toBe(false);
  });

  it('rejects negative totals', () => {
    const report = {
      jobSpec: JobSpecSchema.parse(minimalJobSpec),
      websetId: 'webset_1',
      discovered: 0,
      candidates: [],
      dropped: [],
      websetsRejected: [],
      totals: { verified: -1, flagged: 0, dropped: 0, websetsRejected: 0, sonarCostUsd: 0 },
    };
    expect(RunReportSchema.safeParse(report).success).toBe(false);
  });
});

describe('progress protocol', () => {
  it('round-trips an NDJSON progress line', () => {
    const event = {
      phase: 'websetCollect',
      message: 'found 10/46 analyzed',
      itemsDiscovered: 10,
    };
    const line = JSON.stringify(RecruiterProgressEventSchema.parse(event));
    expect(RecruiterProgressEventSchema.parse(JSON.parse(line))).toEqual(event);
  });

  it('accepts a failed run status carrying the error tag and websetId', () => {
    const status = {
      runId: 'run_1',
      state: 'failed',
      websetId: 'webset_1',
      error: { tag: 'WebsetError', message: 'timed out before idle' },
    };
    expect(RecruiterRunStatusSchema.safeParse(status).success).toBe(true);
  });
});
