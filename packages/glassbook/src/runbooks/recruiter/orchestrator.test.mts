import { describe, it, expect } from 'vitest';
import type { JobSpec } from '@srcbook/shared';
import { createLogger } from '../../logger.mjs';
import { ok, err, makeError } from '../../types.mjs';
import { runRecruiterRunbook } from './orchestrator.mjs';
import { runIntake } from './sections/intake.mjs';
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

const quiet = createLogger(false);

describe('runRecruiterRunbook', () => {
  it('reduces intake output into state and persists the sidecar', async () => {
    const emitter = fakeEmitter();
    const events: string[] = [];
    const result = await runRecruiterRunbook(
      config({ onProgress: (e) => events.push(`${e.phase}:${e.message}`) }),
      quiet,
      {
        createEmitter: async () => emitter,
        intake: async (ctx) =>
          ok({
            websetSpec,
            cell: {
              section: 'intake',
              input: { jobSpec: ctx.config.jobSpec },
              processing: {},
              output: { websetSpec },
            },
          }),
      },
    );

    expect(result.ok).toBe(true);
    expect(result.state.websetSpec).toEqual(websetSpec);
    expect(result.state.cells).toHaveLength(1);
    expect(events.some((e) => e.startsWith('intake:'))).toBe(true);

    const sidecar = emitter.persisted['recruiter-run.json'] as Record<string, unknown>;
    expect(sidecar).toBeDefined();
    expect(sidecar.websetSpec).toEqual(websetSpec);
    expect(sidecar.failures).toEqual([]);
  });

  it('fails loudly on intake error: failure cell + persisted partial state', async () => {
    const emitter = fakeEmitter();
    const result = await runRecruiterRunbook(config(), quiet, {
      createEmitter: async () => emitter,
      intake: async () => err(makeError('PlanningError', 'planner returned garbage')),
    });

    expect(result.ok).toBe(false);
    expect(result.state.failures).toHaveLength(1);
    expect(result.state.failures[0]?._tag).toBe('PlanningError');
    expect(emitter.sections.some((s) => s.title === 'Outcome — Failed')).toBe(true);

    const sidecar = emitter.persisted['recruiter-run.json'] as Record<string, unknown>;
    const failures = sidecar.failures as { _tag: string }[];
    expect(failures[0]?._tag).toBe('PlanningError');
  });

  it('adopts an existing webset and never runs intake', async () => {
    const emitter = fakeEmitter();
    let intakeCalled = false;
    const result = await runRecruiterRunbook(config({ websetId: 'webset_existing' }), quiet, {
      createEmitter: async () => emitter,
      intake: (async () => {
        intakeCalled = true;
        return err(makeError('PlanningError', 'should not run'));
      }) as typeof runIntake,
    });

    expect(result.ok).toBe(true);
    expect(intakeCalled).toBe(false);
    expect(result.state.websetId).toBe('webset_existing');
    expect(emitter.sections.some((s) => s.title === 'Intake — Skipped')).toBe(true);
  });
});
