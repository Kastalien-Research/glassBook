import type { JobSpec, RecruiterProgressEvent } from '@srcbook/shared';
import type { Logger } from '../../logger.mjs';
import type { UsageMeter } from '../../cost.mjs';
import { makeError, ok, err, type GlassbookError, type Result } from '../../types.mjs';
import type { WebsetSpec } from './schemas.mjs';

/**
 * Types for the recruiter runbook: a sibling pipeline sharing the glassbook chassis
 * (emitter, Result, subagents, budgets contract) but none of the git/PR sections.
 * The orchestrator is the only writer of RecruiterState.
 */

export type RecruiterSectionId =
  | 'intake'
  | 'websetCreate'
  | 'websetCollect'
  | 'validate'
  | 'report';

export const RECRUITER_SECTION_ORDER: readonly RecruiterSectionId[] = [
  'intake',
  'websetCreate',
  'websetCollect',
  'validate',
  'report',
] as const;

export interface RecruiterBudget {
  limit: number;
  used: number;
}

export type RecruiterBudgets = Record<RecruiterSectionId, RecruiterBudget>;

export function defaultRecruiterBudgets(maxValidations: number): RecruiterBudgets {
  return {
    intake: { limit: 1, used: 0 },
    websetCreate: { limit: 1, used: 0 },
    websetCollect: { limit: 1, used: 0 },
    validate: { limit: maxValidations, used: 0 },
    report: { limit: 1, used: 0 },
  };
}

/** Same enforceable contract as the codebase pipeline's consumeBudget. */
export function consumeRecruiterBudget(
  state: RecruiterState,
  id: RecruiterSectionId,
  n: number = 1,
): Result<void> {
  const budget = state.budgets[id];
  if (budget.used + n > budget.limit) {
    return err(
      makeError(
        'BudgetExceeded',
        `recruiter section "${id}" exceeded its budget (limit ${budget.limit}, attempted ${budget.used + n})`,
      ),
    );
  }
  budget.used += n;
  return ok(undefined);
}

export interface RecruiterRunConfig {
  readonly jobSpec: JobSpec;
  /** Target Webset size. */
  readonly count: number;
  /** Adopt an existing Webset (skips intake + websetCreate). */
  readonly websetId?: string;
  /** Ceiling on Sonar validation calls; sets the validate budget. */
  readonly maxValidations: number;
  /** Where report.json / candidates.csv land (defaults to the notebook dir). */
  readonly runDir?: string;
  /** Where to also write the exported .src.md, if set. */
  readonly outFile?: string;
  /** Progress sink; the CLI turns these into NDJSON stdout lines. */
  readonly onProgress?: (event: RecruiterProgressEvent) => void;
}

/** Typed input-processing-output record, mirroring GlassbookCell over this pipeline. */
export interface RecruiterCell {
  readonly section: RecruiterSectionId;
  readonly input: Record<string, unknown>;
  readonly processing: Record<string, unknown>;
  readonly output: Record<string, unknown>;
}

export interface RecruiterState {
  readonly jobSpec: JobSpec;
  notebookDir?: string;
  websetSpec?: WebsetSpec;
  websetId?: string;
  cells: RecruiterCell[];
  budgets: RecruiterBudgets;
  usage?: { totals: unknown; byRole: unknown };
  failures: GlassbookError[];
}

export function initialRecruiterState(config: RecruiterRunConfig): RecruiterState {
  return {
    jobSpec: config.jobSpec,
    cells: [],
    budgets: defaultRecruiterBudgets(config.maxValidations),
    failures: [],
  };
}

/**
 * The notebook surface sections write to. NotebookEmitter satisfies this; tests
 * inject an in-memory fake.
 */
export interface RecruiterEmitter {
  readonly dir: string;
  section(title: string, body: string): Promise<void>;
  evidence(title: string, lang: string, content: string): Promise<void>;
  persistJson(filename: string, value: unknown): Promise<void>;
  writeSrcMd(path: string): Promise<void>;
}

export interface RecruiterSectionContext {
  readonly config: RecruiterRunConfig;
  readonly state: RecruiterState;
  readonly emitter: RecruiterEmitter;
  readonly logger: Logger;
  readonly meter: UsageMeter;
}

export function serializeRecruiterState(state: RecruiterState): Record<string, unknown> {
  return {
    jobSpec: state.jobSpec,
    notebookDir: state.notebookDir,
    websetSpec: state.websetSpec,
    websetId: state.websetId,
    cells: state.cells,
    budgets: state.budgets,
    usage: state.usage,
    failures: state.failures.map((e) => ({ _tag: e._tag, message: e.message })),
  };
}
