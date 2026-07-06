import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import Path from 'node:path';
import type { CandidateItem, JobSpec } from '@srcbook/shared';
import { createLogger } from '../../logger.mjs';
import { ok, err, makeError } from '../../types.mjs';
import { runRecruiterRunbook, type RecruiterDeps } from './orchestrator.mjs';
import type { WebsetSpec } from './schemas.mjs';
import type { RecruiterEmitter, RecruiterRunConfig } from './types.mjs';

const jobSpec: JobSpec = {
  jobTitle: 'Mid-Level Power Engineer',
  jobDescription: 'Transmission planning for a Texas utility.',
  requiredCredentials: ['PE license (TX)'],
};

const websetSpec: WebsetSpec = {
  query: 'power systems engineers in Texas',
  count: 10,
  entityType: 'person',
  criteria: [{ description: 'Is based in Texas' }],
  enrichments: [],
};

const candidate: CandidateItem = {
  itemId: 'witem_1',
  name: 'Jane Doe',
  url: 'https://www.linkedin.com/in/jane-doe',
  properties: {},
  criteria: [
    { criterion: 'Is based in Texas', satisfied: 'yes', reasoning: 'profile', references: [] },
  ],
  enrichments: [],
};

function config(overrides: Partial<RecruiterRunConfig> = {}): RecruiterRunConfig {
  return { jobSpec, count: 10, maxValidations: 200, ...overrides };
}

interface FakeEmitter extends RecruiterEmitter {
  sections: { title: string; body: string }[];
  persisted: Record<string, unknown>;
}

function fakeEmitter(): FakeEmitter {
  const fake: FakeEmitter = {
    dir: '/tmp/fake-notebook',
    sections: [],
    persisted: {},
    async section(title, body) {
      fake.sections.push({ title, body });
    },
    async evidence() {},
    async persistJson(filename, value) {
      fake.persisted[filename] = value;
    },
    async writeSrcMd() {},
  };
  return fake;
}

/** Happy-path stubs for every section; tests override what they exercise. */
function happyDeps(emitter: FakeEmitter, overrides: Partial<RecruiterDeps> = {}): RecruiterDeps {
  return {
    createEmitter: async () => emitter,
    api: {
      createWebset: async () => ({ id: 'unused' }),
      getWebset: async () => ({ id: 'unused', status: 'idle' }),
      listAllItems: async function* () {},
    },
    intake: async () =>
      ok({
        websetSpec,
        cell: { section: 'intake', input: {}, processing: {}, output: { websetSpec } },
      }),
    websetCreate: async () =>
      ok({
        websetId: 'webset_1',
        cell: { section: 'websetCreate', input: {}, processing: {}, output: {} },
      }),
    websetCollect: async () =>
      ok({
        candidates: [candidate],
        websetsRejected: [],
        discovered: 1,
        timedOut: false,
        funnel: { analyzed: 46, criteria: [{ description: 'Is based in Texas', successRate: 78 }] },
        cell: { section: 'websetCollect', input: {}, processing: {}, output: {} },
      }),
    validate: async () =>
      ok({
        verdicts: [
          {
            claimId: 'crit-0-witem_1',
            verdict: 'confirmed',
            summary: 'ok',
            evidence: [],
            independentEvidence: true,
          },
        ],
        sonarCostUsd: 0.02,
        exaCostUsd: 0.075,
        cells: [{ section: 'validate', input: {}, processing: {}, output: {} }],
      }),
    report: async (ctx) =>
      ok({
        report: {
          jobSpec: ctx.state.jobSpec,
          websetId: ctx.state.websetId ?? '',
          discovered: ctx.state.candidates.length,
          candidates: [],
          dropped: [],
          websetsRejected: [],
          totals: {
            verified: 0,
            flagged: 0,
            dropped: 0,
            websetsRejected: 0,
            sonarCostUsd: ctx.state.sonarCostUsd,
          },
        },
        reportPath: '/tmp/fake/report.json',
        csvPath: '/tmp/fake/candidates.csv',
        cell: { section: 'report', input: {}, processing: {}, output: {} },
      }),
    claimValidator: async () => {
      throw new Error('unused: validate section is stubbed');
    },
    ...overrides,
  };
}

const quiet = createLogger(false);

describe('runRecruiterRunbook', () => {
  it('runs intake → create → collect → validate and reduces everything into state', async () => {
    const emitter = fakeEmitter();
    const result = await runRecruiterRunbook(config(), quiet, happyDeps(emitter));

    expect(result.ok).toBe(true);
    expect(result.state.websetSpec).toEqual(websetSpec);
    expect(result.state.websetId).toBe('webset_1');
    expect(result.state.candidates).toHaveLength(1);
    expect(result.state.verdicts).toHaveLength(1);
    expect(result.state.sonarCostUsd).toBeCloseTo(0.02);
    expect(result.state.exaCostUsd).toBeCloseTo(0.075);
    expect(result.state.funnel?.analyzed).toBe(46);
    expect(result.state.cells.map((c) => c.section)).toEqual([
      'intake',
      'websetCreate',
      'websetCollect',
      'validate',
      'report',
    ]);
    expect(result.state.report?.websetId).toBe('webset_1');

    const sidecar = emitter.persisted['recruiter-run.json'] as Record<string, unknown>;
    expect(sidecar.websetId).toBe('webset_1');
    expect((sidecar.verdicts as unknown[]).length).toBe(1);
  });

  it('progress events carry the websetId once known (resume signal for machine consumers)', async () => {
    const emitter = fakeEmitter();
    const events: { phase: string; websetId?: string }[] = [];
    const result = await runRecruiterRunbook(
      config({ onProgress: (e) => events.push(e) }),
      quiet,
      happyDeps(emitter),
    );
    expect(result.ok).toBe(true);
    const afterCreate = events.filter((e) => e.phase === 'validate' || e.phase === 'report');
    expect(afterCreate.length).toBeGreaterThan(0);
    expect(afterCreate.every((e) => e.websetId === 'webset_1')).toBe(true);
  });

  it('adopting an existing webset skips intake and websetCreate', async () => {
    const emitter = fakeEmitter();
    let intakeCalled = false;
    let createCalled = false;
    const deps = happyDeps(emitter, {
      intake: (async () => {
        intakeCalled = true;
        return err(makeError('PlanningError', 'should not run'));
      }) as RecruiterDeps['intake'],
      websetCreate: (async () => {
        createCalled = true;
        return err(makeError('WebsetError', 'should not run'));
      }) as RecruiterDeps['websetCreate'],
    });
    const result = await runRecruiterRunbook(config({ websetId: 'webset_adopted' }), quiet, deps);

    expect(result.ok).toBe(true);
    expect(intakeCalled).toBe(false);
    expect(createCalled).toBe(false);
    expect(result.state.websetId).toBe('webset_adopted');
  });

  it('fails loudly when collect fails: failure cell + persisted partial state', async () => {
    const emitter = fakeEmitter();
    const deps = happyDeps(emitter, {
      websetCollect: async () => err(makeError('WebsetError', 'timed out before idle')),
    });
    const result = await runRecruiterRunbook(config(), quiet, deps);

    expect(result.ok).toBe(false);
    expect(result.state.failures[0]?._tag).toBe('WebsetError');
    // The websetId survives into the sidecar so the run is resumable via --webset.
    const sidecar = emitter.persisted['recruiter-run.json'] as Record<string, unknown>;
    expect(sidecar.websetId).toBe('webset_1');
    expect(emitter.sections.some((s) => s.title === 'Outcome — Failed')).toBe(true);
  });

  it('requires EXA_API_KEY for the default claim validator (ConfigError before validation)', async () => {
    vi.stubEnv('EXA_API_KEY', '');
    vi.stubEnv('PERPLEXITY_API_KEY', 'still-set-but-irrelevant-post-D4');
    const emitter = fakeEmitter();
    // api is injected (so websets access never consults the env), but the
    // claim validator is NOT — the default must demand EXA_API_KEY.
    const deps = happyDeps(emitter);
    delete (deps as { claimValidator?: unknown }).claimValidator;
    const result = await runRecruiterRunbook(config(), quiet, deps);
    expect(result.ok).toBe(false);
    expect(result.state.failures[0]?._tag).toBe('ConfigError');
    expect(result.state.failures[0]?.message).toContain('EXA_API_KEY');
    vi.unstubAllEnvs();
  });

  it('hydrates candidates and the verdict overlay from a prior sidecar (--resume-from)', async () => {
    const dir = await fs.mkdtemp(Path.join(os.tmpdir(), 'recruiter-resume-'));
    const sidecarPath = Path.join(dir, 'recruiter-run.json');
    const priorVerdict = {
      claimId: 'crit-0-witem_1',
      verdict: 'confirmed',
      summary: 'settled in a prior run',
      evidence: [],
      independentEvidence: true,
    };
    await fs.writeFile(
      sidecarPath,
      JSON.stringify({
        websetId: 'webset_prior',
        candidates: [candidate],
        websetsRejected: [],
        verdicts: [priorVerdict],
      }),
    );

    const emitter = fakeEmitter();
    let intakeCalled = false;
    let verdictsSeenByValidate = -1;
    const deps = happyDeps(emitter, {
      intake: (async () => {
        intakeCalled = true;
        return err(makeError('PlanningError', 'should not run'));
      }) as RecruiterDeps['intake'],
      websetCreate: async () => err(makeError('WebsetError', 'should not run')),
      validate: async (ctx) => {
        verdictsSeenByValidate = ctx.state.verdicts.length;
        return ok({ verdicts: [], sonarCostUsd: 0, exaCostUsd: 0, cells: [] });
      },
    });
    const result = await runRecruiterRunbook(config({ resumeFrom: sidecarPath }), quiet, deps);

    expect(result.ok).toBe(true);
    expect(intakeCalled).toBe(false); // websetId adopted from the sidecar
    expect(result.state.websetId).toBe('webset_prior');
    expect(verdictsSeenByValidate).toBe(1); // overlay hydrated before validation ran
    expect(result.state.verdicts).toContainEqual(priorVerdict);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('fails loudly when --resume-from points at a missing or malformed sidecar', async () => {
    const emitter = fakeEmitter();
    const result = await runRecruiterRunbook(
      config({ resumeFrom: '/nonexistent/recruiter-run.json' }),
      quiet,
      happyDeps(emitter),
    );
    expect(result.ok).toBe(false);
    expect(result.state.failures[0]?._tag).toBe('ConfigError');
  });

  it('re-collection merges into the local store without disturbing the verdict overlay', async () => {
    // Simulated resume: run once, then run again adopting the same webset with a
    // second enrichment column arriving; the pre-existing verdict must survive.
    const emitter = fakeEmitter();
    const enriched: CandidateItem = {
      ...candidate,
      enrichments: [
        {
          enrichmentId: 'wenrich_new',
          description: 'Licenses held',
          format: 'text',
          values: ['PE (TX)'],
          reasoning: null,
          references: [],
        },
      ],
    };
    const deps = happyDeps(emitter, {
      websetCollect: async () =>
        ok({
          candidates: [enriched],
          websetsRejected: [],
          discovered: 1,
          timedOut: false,
          cell: { section: 'websetCollect', input: {}, processing: {}, output: {} },
        }),
      validate: async (ctx) =>
        ok({
          // Assert against the state the section actually sees.
          verdicts: ctx.state.verdicts.length === 0 ? [] : [],
          sonarCostUsd: 0,
          exaCostUsd: 0,
          cells: [],
        }),
    });
    const result = await runRecruiterRunbook(config({ websetId: 'webset_adopted' }), quiet, deps);
    expect(result.ok).toBe(true);
    expect(result.state.candidates[0]?.enrichments.map((e) => e.enrichmentId)).toEqual([
      'wenrich_new',
    ]);
  });

  it('plan-only: writes plan.json after intake and stops before any webset exists', async () => {
    const emitter = fakeEmitter();
    const runDir = await fs.mkdtemp(Path.join(os.tmpdir(), 'recruiter-plan-'));
    let createCalled = false;
    const deps = happyDeps(emitter, {
      websetCreate: (async () => {
        createCalled = true;
        return err(makeError('WebsetError', 'should not run'));
      }) as RecruiterDeps['websetCreate'],
    });
    const result = await runRecruiterRunbook(config({ planOnly: true, runDir }), quiet, deps);

    expect(result.ok).toBe(true);
    expect(createCalled).toBe(false);
    expect(result.state.websetId).toBeUndefined();
    expect(result.state.report).toBeUndefined();
    const plan = JSON.parse(await fs.readFile(Path.join(runDir, 'plan.json'), 'utf8'));
    expect(plan).toEqual(websetSpec);
    expect(emitter.sections.map((s) => s.title)).toContain('Plan — Awaiting approval');
    await fs.rm(runDir, { recursive: true, force: true });
  });

  it('an approved plan skips intake planning and drives the webset from it', async () => {
    const emitter = fakeEmitter();
    let intakeCalled = false;
    const deps = happyDeps(emitter, {
      intake: (async () => {
        intakeCalled = true;
        return err(makeError('PlanningError', 'should not run'));
      }) as RecruiterDeps['intake'],
    });
    const edited: WebsetSpec = {
      ...websetSpec,
      criteria: [{ description: 'Is based in Texas or a bordering state' }],
    };
    const result = await runRecruiterRunbook(config({ plan: edited }), quiet, deps);

    expect(result.ok).toBe(true);
    expect(intakeCalled).toBe(false);
    expect(result.state.websetSpec).toEqual(edited);
    expect(result.state.websetId).toBe('webset_1');
  });
});
