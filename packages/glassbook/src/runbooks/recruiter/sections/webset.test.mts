import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import type { JobSpec, RecruiterProgressEvent } from '@srcbook/shared';
import { createLogger } from '../../../logger.mjs';
import { UsageMeter } from '../../../cost.mjs';
import type { WebsetsApi } from '../websets-client.mjs';
import { runWebsetCreate, runWebsetCollect } from './webset.mjs';
import type { WebsetSpec } from '../schemas.mjs';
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
) as Record<string, unknown>;

const jobSpec: JobSpec = { jobTitle: 'Engineer', jobDescription: 'x', requiredCredentials: [] };

const websetSpec: WebsetSpec = {
  query: 'power engineers in Texas',
  count: 10,
  entityType: 'person',
  criteria: [{ description: 'Is based in Texas' }],
  enrichments: [],
};

function makeCtx(configOverrides: Partial<RecruiterRunConfig> = {}) {
  const config: RecruiterRunConfig = {
    jobSpec,
    count: 10,
    maxValidations: 200,
    ...configOverrides,
  };
  const state = initialRecruiterState(config);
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

function fakeApi(overrides: Partial<WebsetsApi> = {}): WebsetsApi {
  return {
    createWebset: async () => ({ id: 'webset_new' }),
    getWebset: async () => ({ ...rawWebset, status: 'idle' }),
    listAllItems: async function* () {
      for (const item of rawItems) yield item;
    },
    ...overrides,
  };
}

describe('runWebsetCreate', () => {
  it('creates the webset from the intake definition and records the cell', async () => {
    const ctx = makeCtx();
    ctx.state.websetSpec = websetSpec;
    const result = await runWebsetCreate(ctx, fakeApi());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.websetId).toBe('webset_new');
      expect(result.value.cell.section).toBe('websetCreate');
    }
    expect(ctx.state.budgets.websetCreate.used).toBe(1);
  });

  it('fails with ConfigError when intake produced no definition', async () => {
    const ctx = makeCtx();
    const result = await runWebsetCreate(ctx, fakeApi());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error._tag).toBe('ConfigError');
  });
});

describe('runWebsetCollect', () => {
  it('polls to idle, parses the fixture into the three-state split, and reports progress', async () => {
    const ctx = makeCtx();
    ctx.state.websetId = 'webset_fixture';
    const events: RecruiterProgressEvent[] = [];
    const result = await runWebsetCollect(ctx, fakeApi(), (e) => events.push(e));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.discovered).toBe(10);
      expect(result.value.candidates).toHaveLength(10); // S1 fixture is all-yes
      expect(result.value.websetsRejected).toHaveLength(0);
      expect(result.value.timedOut).toBe(false);
    }
    expect(events.some((e) => e.phase === 'websetCollect')).toBe(true);
  });

  it('captures funnel diagnostics from the raw webset for the report', async () => {
    const ctx = makeCtx();
    ctx.state.websetId = 'webset_fixture';
    const result = await runWebsetCollect(ctx, fakeApi());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.funnel?.analyzed).toBe(46);
      expect(result.value.funnel?.criteria).toHaveLength(3);
      expect(result.value.funnel?.criteria[2]).toEqual({
        description: 'Is based in Texas',
        successRate: 78.05,
      });
    }
  });

  it('a poll timeout is not an error: collect still returns the partial store', async () => {
    const ctx = makeCtx({ pollTimeoutMs: 10, pollIntervalMs: 30 });
    ctx.state.websetId = 'webset_slow';
    let clock = 0;
    const api = fakeApi({
      getWebset: async () => ({ ...rawWebset, status: 'running' }),
    });
    const result = await runWebsetCollect(ctx, api, undefined, {
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.timedOut).toBe(true);
      expect(result.value.discovered).toBe(10);
    }
  });

  it('fails loudly when the webset pauses', async () => {
    const ctx = makeCtx();
    ctx.state.websetId = 'webset_paused';
    const api = fakeApi({ getWebset: async () => ({ ...rawWebset, status: 'paused' }) });
    const result = await runWebsetCollect(ctx, api);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error._tag).toBe('WebsetError');
  });
});
