import { describe, it, expect } from 'vitest';
import type { CandidateItem } from '@srcbook/shared';
import {
  mergeCandidates,
  mergeCollect,
  mergeRejected,
  mergeVerdicts,
  parseResumeState,
  splitByWebsetsVerdict,
} from './store.mjs';

function candidate(overrides: Partial<CandidateItem> = {}): CandidateItem {
  return {
    itemId: 'witem_1',
    name: 'Jane Doe',
    url: 'https://www.linkedin.com/in/jane-doe',
    properties: {},
    criteria: [
      { criterion: 'Is based in Texas', satisfied: 'yes', reasoning: 'profile', references: [] },
    ],
    enrichments: [
      {
        enrichmentId: 'wenrich_a',
        description: 'Current title',
        format: 'text',
        values: ['Engineer'],
        reasoning: null,
        references: [],
      },
    ],
    ...overrides,
  };
}

describe('mergeCandidates', () => {
  it('appends new enrichment columns without losing old ones (re-collect after adding enrichments)', () => {
    const existing = [candidate()];
    const incoming = [
      candidate({
        enrichments: [
          {
            enrichmentId: 'wenrich_b',
            description: 'Licenses held',
            format: 'text',
            values: ['PE (TX)'],
            reasoning: null,
            references: [],
          },
        ],
      }),
    ];
    const merged = mergeCandidates(existing, incoming);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.enrichments.map((e) => e.enrichmentId).sort()).toEqual([
      'wenrich_a',
      'wenrich_b',
    ]);
  });

  it('lets incoming data win for refreshed columns and adds new items', () => {
    const existing = [candidate()];
    const incoming = [
      candidate({
        enrichments: [
          {
            enrichmentId: 'wenrich_a',
            description: 'Current title',
            format: 'text',
            values: ['Senior Engineer'],
            reasoning: null,
            references: [],
          },
        ],
      }),
      candidate({ itemId: 'witem_2', name: 'John Roe' }),
    ];
    const merged = mergeCandidates(existing, incoming);
    expect(merged).toHaveLength(2);
    expect(merged.find((c) => c.itemId === 'witem_1')?.enrichments[0]?.values).toEqual([
      'Senior Engineer',
    ]);
  });
});

describe('splitByWebsetsVerdict', () => {
  it("rejects items with any 'no' and records Websets' own reasoning", () => {
    const failing = candidate({
      itemId: 'witem_no',
      criteria: [
        {
          criterion: 'Is based in Texas',
          satisfied: 'no',
          reasoning: 'lives in Ohio',
          references: [],
        },
      ],
    });
    const { accepted, rejected } = splitByWebsetsVerdict([candidate(), failing]);
    expect(accepted.map((c) => c.itemId)).toEqual(['witem_1']);
    expect(rejected).toEqual([
      {
        itemId: 'witem_no',
        name: 'Jane Doe',
        url: 'https://www.linkedin.com/in/jane-doe',
        reasoning: 'Is based in Texas: lives in Ohio',
      },
    ]);
  });

  it("keeps all-yes-except-unclear items in the funnel (validation resolves 'unclear')", () => {
    const unclear = candidate({
      itemId: 'witem_unclear',
      criteria: [
        { criterion: 'Is based in Texas', satisfied: 'yes', reasoning: 'x', references: [] },
        { criterion: 'Has 4-8 YOE', satisfied: 'unclear', reasoning: 'ambiguous', references: [] },
      ],
    });
    const { accepted, rejected } = splitByWebsetsVerdict([unclear]);
    expect(accepted).toHaveLength(1);
    expect(rejected).toHaveLength(0);
  });
});

describe('mergeRejected', () => {
  it('unions by itemId with incoming winning', () => {
    const merged = mergeRejected(
      [{ itemId: 'a', name: 'A', url: 'u', reasoning: 'old' }],
      [
        { itemId: 'a', name: 'A', url: 'u', reasoning: 'new' },
        { itemId: 'b', name: 'B', url: 'u', reasoning: 'r' },
      ],
    );
    expect(merged).toHaveLength(2);
    expect(merged.find((r) => r.itemId === 'a')?.reasoning).toBe('new');
  });
});

describe('mergeCollect — status transitions never leave stale rows', () => {
  it('an item that moves accepted → rejected leaves the candidate store', () => {
    const result = mergeCollect(
      { candidates: [candidate()], websetsRejected: [] },
      {
        accepted: [],
        rejected: [
          { itemId: 'witem_1', name: 'Jane Doe', url: 'u', reasoning: 'moved out of Texas' },
        ],
      },
    );
    expect(result.candidates).toHaveLength(0);
    expect(result.websetsRejected).toHaveLength(1);
  });

  it('an item that moves rejected → accepted leaves the rejected store', () => {
    const result = mergeCollect(
      {
        candidates: [],
        websetsRejected: [{ itemId: 'witem_1', name: 'Jane Doe', url: 'u', reasoning: 'old' }],
      },
      { accepted: [candidate()], rejected: [] },
    );
    expect(result.websetsRejected).toHaveLength(0);
    expect(result.candidates).toHaveLength(1);
  });
});

describe('mergeVerdicts', () => {
  it('upserts by claimId so a re-validated claim replaces its skipped placeholder', () => {
    const merged = mergeVerdicts(
      [
        {
          claimId: 'c1',
          verdict: 'skipped',
          summary: 'budget exhausted',
          evidence: [],
          independentEvidence: false,
        },
      ],
      [
        {
          claimId: 'c1',
          verdict: 'confirmed',
          summary: 'validated on resume',
          evidence: [],
          independentEvidence: true,
        },
      ],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.verdict).toBe('confirmed');
  });
});

describe('parseResumeState', () => {
  it('round-trips the resumable slice of a sidecar and tolerates extra keys', () => {
    const sidecar = {
      jobSpec: { jobTitle: 'x' }, // extra keys from the full sidecar are fine
      websetId: 'webset_1',
      candidates: [candidate()],
      websetsRejected: [],
      verdicts: [
        {
          claimId: 'c1',
          verdict: 'confirmed',
          summary: 'ok',
          evidence: [],
          independentEvidence: true,
        },
      ],
    };
    const resumed = parseResumeState(sidecar);
    expect(resumed.websetId).toBe('webset_1');
    expect(resumed.candidates).toHaveLength(1);
    expect(resumed.verdicts).toHaveLength(1);
  });

  it('fails loudly on a malformed sidecar', () => {
    expect(() => parseResumeState({ candidates: [{ nonsense: true }] })).toThrow();
  });
});
