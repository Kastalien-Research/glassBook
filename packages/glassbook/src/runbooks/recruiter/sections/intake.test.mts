import { describe, it, expect } from 'vitest';
import type { JobSpec } from '@srcbook/shared';
import { createLogger } from '../../../logger.mjs';
import { UsageMeter } from '../../../cost.mjs';
import { ok, err, makeError } from '../../../types.mjs';
import { runIntake, type PlanFn } from './intake.mjs';
import {
  initialRecruiterState,
  type RecruiterEmitter,
  type RecruiterRunConfig,
  type RecruiterSectionContext,
} from '../types.mjs';

const jobSpec: JobSpec = {
  jobTitle: 'Mid-Level Power Engineer',
  jobDescription: 'Transmission planning for a Texas utility.',
  requiredCredentials: [],
};

const plan = {
  query: 'power systems engineers in Texas at electric utilities',
  criteria: [{ description: 'Is based in Texas' }],
  enrichments: [{ description: 'Current job title and employer', format: 'text' as const }],
};

function makeCtx(): RecruiterSectionContext & { emitted: string[] } {
  const emitted: string[] = [];
  const emitter: RecruiterEmitter = {
    dir: '/tmp/fake',
    async section(title) {
      emitted.push(title);
    },
    async evidence(title) {
      emitted.push(title);
    },
    async persistJson() {},
    async writeSrcMd() {},
  };
  const config: RecruiterRunConfig = { jobSpec, count: 25, maxValidations: 200 };
  return {
    config,
    state: initialRecruiterState(config),
    emitter,
    logger: createLogger(false),
    meter: new UsageMeter(),
    emitted,
  };
}

const planReturns =
  (value: unknown): PlanFn =>
  async () =>
    ok(value as never);

describe('runIntake', () => {
  it('assembles the WebsetSpec from the plan plus run parameters', async () => {
    const ctx = makeCtx();
    const result = await runIntake(ctx, planReturns(plan));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.websetSpec).toEqual({ ...plan, count: 25, entityType: 'person' });
      expect(result.value.cell.section).toBe('intake');
    }
    expect(ctx.emitted).toContain('Intake — Webset definition');
    expect(ctx.state.budgets.intake.used).toBe(1);
  });

  it('enforces the intake budget on a second attempt', async () => {
    const ctx = makeCtx();
    await runIntake(ctx, planReturns(plan));
    const second = await runIntake(ctx, planReturns(plan));
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error._tag).toBe('BudgetExceeded');
  });

  it('propagates subagent failures', async () => {
    const ctx = makeCtx();
    const failing: PlanFn = async () => err(makeError('SubagentError', 'model timed out'));
    const result = await runIntake(ctx, failing);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error._tag).toBe('SubagentError');
  });

  it('rejects a plan that violates the webset bounds as a PlanningError', async () => {
    const ctx = makeCtx();
    const oversized = {
      ...plan,
      criteria: Array.from({ length: 6 }, (_, i) => ({ description: `c${i}` })),
    };
    const result = await runIntake(ctx, planReturns(oversized));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error._tag).toBe('PlanningError');
      expect(result.error.message).toContain('criteria');
    }
  });
});
