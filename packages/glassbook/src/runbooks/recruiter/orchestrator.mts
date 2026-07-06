import fs from 'node:fs/promises';
import Path from 'node:path';
import type { RecruiterPhase } from '@srcbook/shared';
import { NotebookEmitter } from '../../emitter.mjs';
import { createLogger, type Logger } from '../../logger.mjs';
import { UsageMeter } from '../../cost.mjs';
import { runResultSection } from '../../effect-runtime.mjs';
import { makeError, type GlassbookError, type Result } from '../../types.mjs';
import { runIntake } from './sections/intake.mjs';
import { runWebsetCreate, runWebsetCollect } from './sections/webset.mjs';
import { runValidate, type ClaimValidator } from './sections/validate.mjs';
import { runReport } from './sections/report.mjs';
import { makeExaClaimValidator } from './exa-validator.mjs';
import { makeWebsetsApi, type WebsetsApi } from './websets-client.mjs';
import { mergeCollect, mergeVerdicts, parseResumeState } from './store.mjs';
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
 * Sections: intake → websetCreate → websetCollect → validate. The report section
 * (implementation-plan step 9) lands next; until then a run ends after validation
 * with the full verdict overlay persisted in the sidecar.
 */

export interface RecruiterRunResult {
  readonly ok: boolean;
  readonly notebookDir: string;
  readonly state: RecruiterState;
}

/** Injection seams so orchestration is testable without LLMs, network, or ~/.srcbook writes. */
export interface RecruiterDeps {
  readonly createEmitter?: (title: string) => Promise<RecruiterEmitter>;
  readonly intake?: typeof runIntake;
  readonly websetCreate?: typeof runWebsetCreate;
  readonly websetCollect?: typeof runWebsetCollect;
  readonly validate?: typeof runValidate;
  readonly report?: typeof runReport;
  /** Real default reads EXA_API_KEY; tests inject a fake. */
  readonly api?: WebsetsApi;
  /** Real default is the kind-routed Exa validator (EXA_API_KEY); tests inject a stub. */
  readonly claimValidator?: ClaimValidator;
}

function defaultApi(): Result<WebsetsApi> {
  const key = process.env.EXA_API_KEY;
  if (!key) {
    return {
      ok: false,
      error: makeError('ConfigError', 'EXA_API_KEY is not set (required for Websets access)'),
    };
  }
  return { ok: true, value: makeWebsetsApi(key) };
}

function defaultClaimValidator(meter: UsageMeter): Result<ClaimValidator> {
  const key = process.env.EXA_API_KEY;
  if (!key) {
    return {
      ok: false,
      error: makeError('ConfigError', 'EXA_API_KEY is not set (required for claim validation)'),
    };
  }
  return { ok: true, value: makeExaClaimValidator({ apiKey: key, meter }) };
}

export async function runRecruiterRunbook(
  config: RecruiterRunConfig,
  logger: Logger = createLogger(),
  deps: RecruiterDeps = {},
): Promise<RecruiterRunResult> {
  const createEmitter = deps.createEmitter ?? ((title: string) => NotebookEmitter.create(title));
  const intake = deps.intake ?? runIntake;
  const websetCreate = deps.websetCreate ?? runWebsetCreate;
  const websetCollect = deps.websetCollect ?? runWebsetCollect;
  const validate = deps.validate ?? runValidate;
  const report = deps.report ?? runReport;

  const state = initialRecruiterState(config);
  const emitter = await createEmitter(`glassBook Recruiter: ${config.jobSpec.jobTitle}`);
  state.notebookDir = emitter.dir;
  logger.info(`notebook: ${emitter.dir}`);

  const meter = new UsageMeter();
  const ctx: RecruiterSectionContext = { config, state, emitter, logger, meter };

  const progress = (phase: RecruiterPhase, message: string): void => {
    logger.info(`[${phase}] ${message}`);
    config.onProgress?.({
      phase,
      message,
      // Stamped once known so machine consumers can resume a failed run.
      ...(state.websetId ? { websetId: state.websetId } : {}),
    });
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

  // 0. Resume — hydrate the local store + verdict overlay from a prior sidecar,
  // so settled claims are never re-purchased (design.md §6).
  if (config.resumeFrom) {
    try {
      const resumed = parseResumeState(JSON.parse(await fs.readFile(config.resumeFrom, 'utf8')));
      state.candidates = resumed.candidates;
      state.websetsRejected = resumed.websetsRejected;
      state.verdicts = resumed.verdicts;
      if (!config.websetId && resumed.websetId) state.websetId = resumed.websetId;
      progress(
        'intake',
        `resumed prior state: ${resumed.candidates.length} candidates, ` +
          `${resumed.verdicts.length} verdicts${resumed.websetId ? `, webset ${resumed.websetId}` : ''}`,
      );
    } catch (e) {
      return fail(
        makeError(
          'ConfigError',
          `could not load resume state from ${config.resumeFrom}: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    }
  }

  // 1. Intake — skipped entirely when adopting an existing Webset (--webset or
  // resume) or when executing an approved plan (--plan, checkpoint phase 2).
  if (config.websetId) state.websetId = config.websetId;
  if (state.websetId) {
    progress('intake', `adopting existing webset ${state.websetId}; intake skipped`);
    await emitter.section(
      'Intake — Skipped',
      `Adopting existing Webset \`${state.websetId}\`; the definition is not re-planned.`,
    );
  } else if (config.plan) {
    state.websetSpec = config.plan;
    progress('intake', `executing approved plan (${config.plan.criteria.length} criteria)`);
    await emitter.section(
      'Intake — Approved plan',
      `Executing a human-approved Webset definition; intake planning skipped.\n\n` +
        `\`\`\`json\n${JSON.stringify(config.plan, null, 2)}\n\`\`\``,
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

  // Checkpoint (addendum D1): persist the plan for human review and stop. The
  // caller re-enters with --plan <edited plan.json> to execute.
  if (config.planOnly) {
    const planDir = config.runDir ?? emitter.dir;
    const planPath = Path.join(planDir, 'plan.json');
    await fs.mkdir(planDir, { recursive: true });
    await fs.writeFile(planPath, `${JSON.stringify(state.websetSpec, null, 2)}\n`);
    await emitter.section(
      'Plan — Awaiting approval',
      `Webset definition written to \`${planPath}\`; no discovery has been purchased. ` +
        `Approve or edit it, then execute with \`glassbook recruit --plan ${planPath}\`.\n\n` +
        `\`\`\`json\n${JSON.stringify(state.websetSpec, null, 2)}\n\`\`\``,
    );
    progress('intake', `plan written to ${planPath}; awaiting approval`);
    await finalize();
    return { ok: true, notebookDir: emitter.dir, state };
  }

  // Websets access is needed from here on.
  const apiR = deps.api ? { ok: true as const, value: deps.api } : defaultApi();
  if (!apiR.ok) return fail(apiR.error);
  const api = apiR.value;

  // 2. websetCreate — skipped when adopting an existing Webset.
  if (!state.websetId) {
    progress('websetCreate', 'creating webset');
    const createdR = await runResultSection('websetCreate', () => websetCreate(ctx, api));
    if (!createdR.ok) return fail(createdR.error);
    state.websetId = createdR.value.websetId;
    state.cells.push(createdR.value.cell);
    progress('websetCreate', `webset ${createdR.value.websetId} created`);
  }

  // 3. websetCollect — poll to idle, parse into the local store.
  progress('websetCollect', 'polling webset until idle');
  const collectR = await runResultSection('websetCollect', () =>
    websetCollect(ctx, api, config.onProgress),
  );
  if (!collectR.ok) return fail(collectR.error);
  const merged = mergeCollect(
    { candidates: state.candidates, websetsRejected: state.websetsRejected },
    { accepted: collectR.value.candidates, rejected: collectR.value.websetsRejected },
  );
  state.candidates = merged.candidates;
  state.websetsRejected = merged.websetsRejected;
  state.collectTimedOut = collectR.value.timedOut;
  if (collectR.value.funnel) state.funnel = collectR.value.funnel;
  state.cells.push(collectR.value.cell);
  progress(
    'websetCollect',
    `collected ${collectR.value.discovered} items (${state.candidates.length} to validate, ` +
      `${state.websetsRejected.length} websets-rejected)${collectR.value.timedOut ? ' — poll timed out; partial' : ''}`,
  );

  // 4. validate — independent verification of every claim in the local store.
  const validatorR = deps.claimValidator
    ? { ok: true as const, value: deps.claimValidator }
    : defaultClaimValidator(meter);
  if (!validatorR.ok) return fail(validatorR.error);

  progress('validate', 'validating claims via Exa');
  const validateR = await runResultSection('validate', () =>
    validate(ctx, validatorR.value, config.onProgress),
  );
  if (!validateR.ok) return fail(validateR.error);
  state.verdicts = mergeVerdicts(state.verdicts, validateR.value.verdicts);
  state.sonarCostUsd += validateR.value.sonarCostUsd;
  state.exaCostUsd += validateR.value.exaCostUsd;
  state.cells.push(...validateR.value.cells);
  progress(
    'validate',
    `${validateR.value.verdicts.length} claims processed ($${validateR.value.exaCostUsd.toFixed(2)} Exa)`,
  );

  // 5. report — reduce store + overlay into the deliverables.
  progress('report', 'assembling candidate table');
  const reportR = await runResultSection('report', () => report(ctx));
  if (!reportR.ok) return fail(reportR.error);
  state.report = reportR.value.report;
  state.cells.push(reportR.value.cell);
  const t = reportR.value.report.totals;
  progress(
    'report',
    `discovered ${reportR.value.report.discovered} → ${t.verified} verified, ${t.flagged} flagged, ` +
      `${t.dropped} dropped, ${t.websetsRejected} websets-rejected · Exa $${(t.exaCostUsd ?? 0).toFixed(2)}`,
  );

  await emitter.section(
    'Outcome — Completed',
    `Report written to \`${reportR.value.reportPath}\`; CSV at \`${reportR.value.csvPath}\`.`,
  );
  await finalize();
  return { ok: true, notebookDir: emitter.dir, state };
}
