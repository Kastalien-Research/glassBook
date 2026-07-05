import type { RecruiterPhase } from '@srcbook/shared';
import { NotebookEmitter } from '../../emitter.mjs';
import { createLogger, type Logger } from '../../logger.mjs';
import { UsageMeter } from '../../cost.mjs';
import { runResultSection } from '../../effect-runtime.mjs';
import type { GlassbookError } from '../../types.mjs';
import { runIntake } from './sections/intake.mjs';
import {
  initialRecruiterState,
  serializeRecruiterState,
  type RecruiterEmitter,
  type RecruiterRunConfig,
  type RecruiterSectionContext,
  type RecruiterState,
} from './types.mjs';

/**
 * Run the recruiter runbook. Mirrors the codebase pipeline's contract: the
 * orchestrator is the only writer of RecruiterState; sections return typed Results
 * reduced here; no exceptions cross section boundaries (runResultSection).
 *
 * Current sections: intake. websetCreate/websetCollect/validate/report land next
 * (implementation-plan steps 7-9); until then a run ends after intake with the
 * definition persisted, which is still a useful dry-run of the planning step.
 */

export interface RecruiterRunResult {
  readonly ok: boolean;
  readonly notebookDir: string;
  readonly state: RecruiterState;
}

/** Injection seams so orchestration is testable without LLMs or ~/.srcbook writes. */
export interface RecruiterDeps {
  readonly createEmitter?: (title: string) => Promise<RecruiterEmitter>;
  readonly intake?: typeof runIntake;
}

export async function runRecruiterRunbook(
  config: RecruiterRunConfig,
  logger: Logger = createLogger(),
  deps: RecruiterDeps = {},
): Promise<RecruiterRunResult> {
  const createEmitter = deps.createEmitter ?? ((title: string) => NotebookEmitter.create(title));
  const intake = deps.intake ?? runIntake;

  const state = initialRecruiterState(config);
  const emitter = await createEmitter(`glassBook Recruiter: ${config.jobSpec.jobTitle}`);
  state.notebookDir = emitter.dir;
  logger.info(`notebook: ${emitter.dir}`);

  const meter = new UsageMeter();
  const ctx: RecruiterSectionContext = { config, state, emitter, logger, meter };

  const progress = (phase: RecruiterPhase, message: string): void => {
    logger.info(`[${phase}] ${message}`);
    config.onProgress?.({ phase, message });
  };

  const finalize = async (): Promise<void> => {
    state.usage = meter.toJSON();
    await emitter.persistJson('recruiter-run.json', serializeRecruiterState(state));
    if (config.outFile) await emitter.writeSrcMd(config.outFile);
  };

  const fail = async (error: GlassbookError): Promise<RecruiterRunResult> => {
    state.failures.push(error);
    logger.error(`${error._tag}: ${error.message}`);
    await emitter.section('Outcome — Failed', `\`${error._tag}\`: ${error.message}`);
    await finalize();
    return { ok: false, notebookDir: emitter.dir, state };
  };

  // 1. Intake — skipped entirely when adopting an existing Webset (--webset).
  if (config.websetId) {
    state.websetId = config.websetId;
    progress('intake', `adopting existing webset ${config.websetId}; intake skipped`);
    await emitter.section(
      'Intake — Skipped',
      `Adopting existing Webset \`${config.websetId}\`; the definition is not re-planned.`,
    );
  } else {
    progress('intake', 'translating job spec into a webset definition');
    const intakeR = await runResultSection('intake', () => intake(ctx));
    if (!intakeR.ok) return fail(intakeR.error);
    state.websetSpec = intakeR.value.websetSpec;
    state.cells.push(intakeR.value.cell);
    progress(
      'intake',
      `webset definition ready (${intakeR.value.websetSpec.criteria.length} criteria)`,
    );
  }

  // 2-5. websetCreate / websetCollect / validate / report: subsequent rungs.
  await emitter.section(
    'Status — Partial pipeline',
    'Sections websetCreate/websetCollect/validate/report are not yet implemented; this run ends after intake.',
  );
  await finalize();
  return { ok: true, notebookDir: emitter.dir, state };
}
