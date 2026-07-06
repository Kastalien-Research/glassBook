import type {
  CandidateItem,
  ClaimVerdict,
  FunnelDiagnostics,
  JobSpec,
  RecruiterProgressEvent,
  RunReport,
  WebsetsRejectedItem,
} from '@srcbook/shared';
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
  /**
   * Stop after intake: write the planned Webset definition to
   * `<runDir>/plan.json` and exit, awaiting approval (checkpoint, addendum D1).
   */
  readonly planOnly?: boolean;
  /** An approved/edited plan to execute; skips intake planning. */
  readonly plan?: WebsetSpec;
  /** Ceiling on Sonar validation calls; sets the validate budget. */
  readonly maxValidations: number;
  /** Where report.json / candidates.csv land (defaults to the notebook dir). */
  readonly runDir?: string;
  /** Where to also write the exported .src.md, if set. */
  readonly outFile?: string;
  /** Progress sink; the CLI turns these into NDJSON stdout lines. */
  readonly onProgress?: (event: RecruiterProgressEvent) => void;
  /**
   * Path to a prior run's recruiter-run.json. Hydrates the local store and the
   * verdict overlay so already-settled claims are never re-purchased (§6 resume).
   */
  readonly resumeFrom?: string;
  /** Webset poll cadence override (default: client constant, probe-validated). */
  readonly pollIntervalMs?: number;
  /** Webset poll overall cap (default 45 min; runs can exceed 20 min). */
  readonly pollTimeoutMs?: number;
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
  /** The local store: parsed Webset items (design.md §3.3). */
  candidates: CandidateItem[];
  /** Items Websets itself rejected (a criterion 'no'); never validated. */
  websetsRejected: WebsetsRejectedItem[];
  /** Verdict overlay keyed by claimId; survives re-collection merges. */
  verdicts: ClaimVerdict[];
  /** True when collect hit the poll timeout and the store is partial. */
  collectTimedOut?: boolean;
  /** Discovery funnel over the webset's searches, captured at collect time. */
  funnel?: FunnelDiagnostics;
  /** Legacy Sonar spend (USD); 0 post-D4, kept until the channel is deleted. */
  sonarCostUsd: number;
  /** Summed Exa spend (USD) across validation calls. */
  exaCostUsd: number;
  /** The final deliverable, set by the report section. */
  report?: RunReport;
  cells: RecruiterCell[];
  budgets: RecruiterBudgets;
  usage?: { totals: unknown; byRole: unknown };
  failures: GlassbookError[];
}

export function initialRecruiterState(config: RecruiterRunConfig): RecruiterState {
  return {
    jobSpec: config.jobSpec,
    candidates: [],
    websetsRejected: [],
    verdicts: [],
    sonarCostUsd: 0,
    exaCostUsd: 0,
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
    candidates: state.candidates,
    websetsRejected: state.websetsRejected,
    verdicts: state.verdicts,
    collectTimedOut: state.collectTimedOut,
    funnel: state.funnel,
    sonarCostUsd: state.sonarCostUsd,
    exaCostUsd: state.exaCostUsd,
    report: state.report,
    cells: state.cells,
    budgets: state.budgets,
    usage: state.usage,
    failures: state.failures.map((e) => ({ _tag: e._tag, message: e.message })),
  };
}
