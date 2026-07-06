import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import {
  createWebset,
  pollUntilIdle,
  collectItems,
  enrichmentDescriptionsOf,
  funnelDiagnosticsOf,
  parseCandidateItem,
  type WebsetsApi,
} from './websets-client.mjs';

const rawItems = JSON.parse(
  fs.readFileSync(new URL('./fixtures/items-raw.json', import.meta.url), 'utf8'),
) as unknown[];
const rawWebset = JSON.parse(
  fs.readFileSync(new URL('./fixtures/webset-raw.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;

function fakeApi(overrides: Partial<WebsetsApi>): WebsetsApi {
  return {
    createWebset: async () => ({ id: 'webset_fake' }),
    getWebset: async () => rawWebset,
    listAllItems: async function* () {},
    ...overrides,
  };
}

describe('parseCandidateItem (S1 fixture)', () => {
  const descriptions = enrichmentDescriptionsOf(rawWebset);

  it('parses every captured item into the shared CandidateItem shape', () => {
    const parsed = rawItems.map((raw) => parseCandidateItem(raw, descriptions));
    expect(parsed).toHaveLength(10);
    for (const item of parsed) {
      expect(item.name.length).toBeGreaterThan(0);
      expect(item.url).toContain('linkedin.com');
      expect(item.criteria).toHaveLength(3);
      for (const c of item.criteria) {
        expect(['yes', 'no', 'unclear']).toContain(c.satisfied);
      }
    }
  });

  it('joins enrichment descriptions from the webset enrichment list', () => {
    const parsed = rawItems.map((raw) => parseCandidateItem(raw, descriptions));
    const allEnrichments = parsed.flatMap((p) => p.enrichments);
    expect(allEnrichments.length).toBeGreaterThan(0);
    for (const e of allEnrichments) {
      expect(e.description.length).toBeGreaterThan(0);
    }
    // The S1 capture included null enrichment results; the null path must survive.
    expect(allEnrichments.some((e) => e.values === null)).toBe(true);
  });

  it('fails loudly when an enrichmentId is missing from the webset list', () => {
    expect(() => parseCandidateItem(rawItems[0], new Map())).toThrow(/missing from the webset/);
  });

  it('fails loudly when an item has no source URL (never emits url: "")', () => {
    const item = structuredClone(rawItems[0]) as { properties: Record<string, unknown> };
    delete item.properties.url;
    expect(() => parseCandidateItem(item, descriptions)).toThrow(/no URL/);
  });

  it('preserves nested person fields beyond name (workHistory, position, …)', () => {
    const parsed = parseCandidateItem(rawItems[0], descriptions);
    const person = parsed.properties.person as Record<string, unknown>;
    const rawPerson = (rawItems[0] as { properties: { person: Record<string, unknown> } })
      .properties.person;
    expect(Object.keys(person).sort()).toEqual(Object.keys(rawPerson).sort());
  });
});

describe('funnelDiagnosticsOf (S1 fixture)', () => {
  it('extracts analyzed count + per-criterion success rates from the latest search', () => {
    const funnel = funnelDiagnosticsOf(rawWebset);
    expect(funnel).toEqual({
      analyzed: 46,
      criteria: [
        {
          description:
            'Currently works as a power systems engineer or similar electrical engineering ' +
            'role at a utility, ISO/RTO, or energy consultancy',
          successRate: 58.54,
        },
        {
          description: 'Has between 4 and 8 years of professional engineering experience',
          successRate: 24.39,
        },
        { description: 'Is based in Texas', successRate: 78.05 },
      ],
    });
  });

  it('returns undefined when the webset carries no searches', () => {
    expect(funnelDiagnosticsOf({ id: 'w', status: 'idle' })).toBeUndefined();
  });

  it('aggregates across searches: analyzed sums, rates weight by analyzed count', () => {
    // Collect gathers items from EVERY search (e.g. a webset with an appended
    // search), so the funnel must describe the whole webset, not the latest search.
    const funnel = funnelDiagnosticsOf({
      id: 'w',
      status: 'idle',
      searches: [
        {
          progress: { analyzed: 100 },
          criteria: [
            { description: 'Holds a PE license', successRate: 10 },
            { description: 'Is based in Texas', successRate: 20 },
          ],
        },
        {
          progress: { analyzed: 50 },
          criteria: [{ description: 'Holds a PE license', successRate: 40 }],
        },
      ],
    });
    expect(funnel).toEqual({
      analyzed: 150,
      criteria: [
        // (10×100 + 40×50) / 150
        { description: 'Holds a PE license', successRate: 20 },
        // present in the first search only: weighted over that search's 100
        { description: 'Is based in Texas', successRate: 20 },
      ],
    });
  });

  it('skips criteria entries that carry no successRate instead of throwing', () => {
    const funnel = funnelDiagnosticsOf({
      id: 'w',
      status: 'running',
      searches: [
        {
          progress: { analyzed: 40 },
          criteria: [
            { description: 'Not yet scored' },
            { description: 'Is based in Texas', successRate: 50 },
          ],
        },
      ],
    });
    expect(funnel).toEqual({
      analyzed: 40,
      criteria: [{ description: 'Is based in Texas', successRate: 50 }],
    });
  });

  it('clamps out-of-range API rates so the report always satisfies RunReportSchema', () => {
    const funnel = funnelDiagnosticsOf({
      id: 'w',
      status: 'idle',
      searches: [
        {
          progress: { analyzed: 10 },
          criteria: [
            { description: 'Over', successRate: 125 },
            { description: 'Under', successRate: -5 },
          ],
        },
      ],
    });
    expect(funnel?.criteria).toEqual([
      { description: 'Over', successRate: 100 },
      { description: 'Under', successRate: 0 },
    ]);
  });
});

describe('createWebset', () => {
  it('maps the input onto the Websets create params', async () => {
    let sent: Record<string, unknown> | undefined;
    const api = fakeApi({
      createWebset: async (params) => {
        sent = params;
        return { id: 'webset_new' };
      },
    });
    const result = await createWebset(
      api,
      {
        query: 'power engineers in Texas',
        count: 10,
        entityType: 'person',
        criteria: [{ description: 'Is based in Texas' }],
        enrichments: [{ description: 'Current employer', format: 'text' }],
      },
      { externalId: 'run-1' },
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.websetId).toBe('webset_new');
    expect(sent).toMatchObject({
      search: {
        query: 'power engineers in Texas',
        count: 10,
        entity: { type: 'person' },
        criteria: [{ description: 'Is based in Texas' }],
      },
      externalId: 'run-1',
    });
  });

  it('wraps API failures in WebsetError', async () => {
    const api = fakeApi({
      createWebset: async () => {
        throw new Error('402 insufficient credits');
      },
    });
    const result = await createWebset(api, {
      query: 'q',
      count: 1,
      entityType: 'person',
      criteria: [],
      enrichments: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error._tag).toBe('WebsetError');
      expect(result.error.message).toContain('402');
    }
  });
});

describe('pollUntilIdle', () => {
  function statusSequence(statuses: string[]): WebsetsApi {
    let i = 0;
    return fakeApi({
      getWebset: async () => ({
        id: 'w',
        status: statuses[Math.min(i++, statuses.length - 1)],
        searches: [{ progress: { found: i, analyzed: i * 4 } }],
      }),
    });
  }

  it('polls until idle and reports progress on every poll', async () => {
    const sleeps: number[] = [];
    const seen: string[] = [];
    const result = await pollUntilIdle(statusSequence(['running', 'running', 'idle']), 'w', {
      intervalMs: 5,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      onPoll: (p) => {
        seen.push(p.status);
      },
    });
    expect(result).toEqual({ ok: true, value: { status: 'idle', timedOut: false } });
    expect(seen).toEqual(['running', 'running', 'idle']);
    expect(sleeps).toEqual([5, 5]);
  });

  it('keeps polling when in-flight criteria carry no successRate yet', async () => {
    let i = 0;
    const statuses = ['running', 'idle'];
    const api = fakeApi({
      getWebset: async () => ({
        id: 'w',
        status: statuses[Math.min(i++, statuses.length - 1)],
        searches: [
          { progress: { found: 1, analyzed: 4 }, criteria: [{ description: 'Not yet scored' }] },
        ],
      }),
    });
    const result = await pollUntilIdle(api, 'w', { sleep: async () => {} });
    expect(result).toEqual({ ok: true, value: { status: 'idle', timedOut: false } });
  });

  it('fails loudly with WebsetError when the webset is paused', async () => {
    const result = await pollUntilIdle(statusSequence(['running', 'paused']), 'w', {
      sleep: async () => {},
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error._tag).toBe('WebsetError');
      expect(result.error.message).toContain('paused');
    }
  });

  it('returns timedOut (not an error) when the deadline passes before idle', async () => {
    let clock = 0;
    const result = await pollUntilIdle(statusSequence(['running']), 'w', {
      timeoutMs: 100,
      intervalMs: 60,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ status: 'running', timedOut: true });
  });
});

describe('collectItems', () => {
  it('collects from the async iterator and respects the cap', async () => {
    const api = fakeApi({
      listAllItems: async function* () {
        for (let i = 0; i < 10; i++) yield { id: `item_${i}` };
      },
    });
    const all = await collectItems(api, 'w');
    expect(all.ok).toBe(true);
    if (all.ok) expect(all.value).toHaveLength(10);

    const capped = await collectItems(api, 'w', 3);
    expect(capped.ok).toBe(true);
    if (capped.ok) expect(capped.value).toHaveLength(3);
  });

  it('wraps iterator failures in WebsetError', async () => {
    const api = fakeApi({
      listAllItems: async function* () {
        yield { id: 'item_0' };
        throw new Error('cursor expired');
      },
    });
    const result = await collectItems(api, 'w');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error._tag).toBe('WebsetError');
  });
});
