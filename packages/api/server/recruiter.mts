import { spawn } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import Path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Router } from 'express';
import cors from 'cors';
import z from 'zod';
import {
  JobSpecSchema,
  RecruiterPlanSchema,
  RecruiterProgressEventSchema,
  RunReportSchema,
  randomid,
  type RecruiterPlan,
  type RecruiterProgressEvent,
  type RecruiterRunStatus,
  type RunReport,
} from '@srcbook/shared';
import { SRCBOOK_DIR } from '../constants.mjs';

/**
 * Recruiter runbook HTTP surface. The api process never imports
 * `@kastalien-research/glassbook` (that would create a workspace dependency
 * cycle); instead it spawns the glassbook CLI (`glassbook recruit`) as a child
 * process and relays its NDJSON progress stream and final artifacts.
 */

const STDERR_TAIL_LIMIT = 4096;

/** Optional knobs on POST /runs; jobSpec is validated separately with JobSpecSchema. */
const RunOptionsSchema = z.object({
  count: z.number().int().positive().optional(),
  websetId: z.string().min(1).optional(),
  maxValidations: z.number().int().nonnegative().optional(),
  resumeFrom: z.string().min(1).optional(),
  /**
   * Criteria-review checkpoint (addendum D1): plan only, enter
   * 'awaiting-approval', and wait for POST /runs/:runId/approve.
   */
  planOnly: z.boolean().optional(),
});

type RunOptions = z.infer<typeof RunOptionsSchema>;

/** Minimal child-process surface so tests can substitute a fake. */
export interface RecruiterChild extends EventEmitter {
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
}

export interface RecruiterDeps {
  /** Spawns `glassbook recruit` with the given CLI arguments. */
  spawnCli: (args: string[]) => RecruiterChild;
  /** Base directory holding one subdirectory per run. */
  runsDir: string;
}

interface RunEntry {
  runId: string;
  state: 'running' | 'awaiting-approval' | 'succeeded' | 'failed';
  /** Which artifact the current child produces: a plan.json or the full run. */
  phase: 'plan' | 'execute';
  runDir: string;
  jobSpecPath: string;
  options: RunOptions;
  websetId?: string;
  latest?: RecruiterProgressEvent;
  plan?: RecruiterPlan;
  report?: RunReport;
  error?: { tag: string; message: string };
}

function apiPackageRoot(): string {
  const moduleDir = Path.dirname(fileURLToPath(import.meta.url));
  // This module lives at <apiRoot>/server/ in dev and <apiRoot>/dist/server/ in builds.
  const parent = Path.resolve(moduleDir, '..');
  return Path.basename(parent) === 'dist' ? Path.resolve(parent, '..') : parent;
}

export function resolveGlassbookBin(): string {
  return (
    process.env.GLASSBOOK_BIN ?? Path.resolve(apiPackageRoot(), '../glassbook/dist/bin/cli.mjs')
  );
}

function defaultSpawnCli(args: string[]): RecruiterChild {
  const binPath = resolveGlassbookBin();
  const child = spawn(process.execPath, [binPath, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    // Silence @srcbook/api's startup session-scan warnings in the headless CLI;
    // they otherwise pollute the stderr tail we surface as the failure message.
    env: { ...process.env, SRCBOOK_QUIET: '1' },
  });
  const { stdout, stderr } = child;
  if (stdout === null || stderr === null) {
    throw new Error(`glassbook CLI (${binPath}) spawned without stdout/stderr pipes`);
  }
  return Object.assign(child, { stdout, stderr });
}

const RUN_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function isValidRunId(runId: string): boolean {
  return RUN_ID_PATTERN.test(runId);
}

async function readRunReport(runDir: string): Promise<RunReport> {
  const raw = await fsPromises.readFile(Path.join(runDir, 'report.json'), 'utf8');
  return RunReportSchema.parse(JSON.parse(raw));
}

function extractWebsetId(rawEvent: unknown): string | undefined {
  // The progress schema strips unknown keys; the CLI includes websetId on the
  // raw NDJSON lines so a failed run can be resumed with --webset.
  if (typeof rawEvent === 'object' && rawEvent !== null && 'websetId' in rawEvent) {
    const { websetId } = rawEvent as { websetId: unknown };
    if (typeof websetId === 'string' && websetId.length > 0) {
      return websetId;
    }
  }
  return undefined;
}

function wireChild(entry: RunEntry, child: RecruiterChild): void {
  let stdoutBuffer = '';
  let stderrTail = '';

  child.stdout.on('data', (chunk: Buffer | string) => {
    stdoutBuffer += chunk.toString();
    let newlineIdx = stdoutBuffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = stdoutBuffer.slice(0, newlineIdx).trim();
      stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
      newlineIdx = stdoutBuffer.indexOf('\n');
      if (line === '') {
        continue;
      }
      let rawEvent: unknown;
      try {
        rawEvent = JSON.parse(line);
      } catch {
        continue; // Not JSON: stray output, never a progress event.
      }
      const event = RecruiterProgressEventSchema.safeParse(rawEvent);
      if (!event.success) {
        continue;
      }
      entry.latest = event.data;
      const websetId = extractWebsetId(rawEvent);
      if (websetId !== undefined) {
        entry.websetId = websetId;
      }
    }
  });

  child.stderr.on('data', (chunk: Buffer | string) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-STDERR_TAIL_LIMIT);
  });

  child.on('error', (error: Error) => {
    entry.state = 'failed';
    entry.error = { tag: 'spawn-error', message: `failed to run glassbook CLI: ${error.message}` };
  });

  child.on('close', (code: number | null) => {
    void finalizeRun(entry, code, stderrTail);
  });
}

async function readRunPlan(runDir: string): Promise<RecruiterPlan> {
  const raw = await fsPromises.readFile(Path.join(runDir, 'plan.json'), 'utf8');
  return RecruiterPlanSchema.parse(JSON.parse(raw));
}

async function finalizeRun(
  entry: RunEntry,
  code: number | null,
  stderrTail: string,
): Promise<void> {
  if (entry.state !== 'running') {
    return; // Already failed via the 'error' event.
  }
  if (code === 0) {
    try {
      if (entry.phase === 'plan') {
        entry.plan = await readRunPlan(entry.runDir);
        entry.state = 'awaiting-approval';
      } else {
        const report = await readRunReport(entry.runDir);
        entry.report = report;
        entry.websetId = report.websetId;
        entry.state = 'succeeded';
      }
    } catch (e) {
      const error = e as Error;
      const artifact = entry.phase === 'plan' ? 'plan.json' : 'report.json';
      entry.state = 'failed';
      entry.error = {
        tag: entry.phase === 'plan' ? 'plan-error' : 'report-error',
        message: `glassbook recruit exited 0 but ${entry.runDir}/${artifact} is unreadable: ${error.message}`,
      };
    }
    return;
  }
  entry.state = 'failed';
  entry.error = {
    tag: 'cli-exit',
    message:
      stderrTail.trim() !== ''
        ? stderrTail.trim()
        : `glassbook recruit exited with code ${String(code)}`,
  };
}

function runStatus(entry: RunEntry): RecruiterRunStatus & { report?: RunReport } {
  return {
    runId: entry.runId,
    state: entry.state,
    ...(entry.websetId !== undefined ? { websetId: entry.websetId } : {}),
    ...(entry.latest !== undefined ? { latest: entry.latest } : {}),
    ...(entry.state === 'awaiting-approval' && entry.plan !== undefined
      ? { plan: entry.plan }
      : {}),
    ...(entry.error !== undefined ? { error: entry.error } : {}),
    ...(entry.state === 'succeeded' && entry.report !== undefined ? { report: entry.report } : {}),
    ...(entry.state === 'succeeded' && entry.report?.notebookDir !== undefined
      ? { notebookDir: entry.report.notebookDir }
      : {}),
  };
}

export function createRecruiterRouter(deps: Partial<RecruiterDeps> = {}): Router {
  const spawnCli = deps.spawnCli ?? defaultSpawnCli;
  const runsDir = deps.runsDir ?? Path.join(SRCBOOK_DIR, 'recruiter-runs');
  const runs = new Map<string, RunEntry>();

  const router = express.Router();
  router.use(cors());

  router.post('/runs', async (req, res) => {
    const body = (req.body ?? {}) as { jobSpec?: unknown };

    const parsed = JobSpecSchema.safeParse(body.jobSpec);
    if (!parsed.success) {
      return res.status(400).json({
        error: true,
        result: 'Invalid jobSpec',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    const options = RunOptionsSchema.safeParse(body);
    if (!options.success) {
      return res.status(400).json({
        error: true,
        result: 'Invalid run options',
        issues: options.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    const { count, websetId, maxValidations, resumeFrom, planOnly } = options.data;
    if (planOnly === true && (websetId !== undefined || resumeFrom !== undefined)) {
      return res.status(400).json({
        error: true,
        result: 'planOnly cannot be combined with websetId or resumeFrom',
      });
    }

    const runId = randomid();
    const runDir = Path.join(runsDir, runId);
    await fsPromises.mkdir(runDir, { recursive: true });
    const jobSpecPath = Path.join(runDir, 'jobspec.json');
    await fsPromises.writeFile(jobSpecPath, JSON.stringify(parsed.data, null, 2));

    const args = ['recruit', '--params', jobSpecPath, '--progress', 'ndjson', '--run-dir', runDir];
    if (planOnly === true) {
      args.push('--plan-only');
    }
    if (websetId !== undefined) {
      args.push('--webset', websetId);
    }
    if (resumeFrom !== undefined) {
      args.push('--resume-from', resumeFrom);
    }
    if (count !== undefined) {
      args.push('--count', String(count));
    }
    if (maxValidations !== undefined) {
      args.push('--max-validations', String(maxValidations));
    }

    const entry: RunEntry = {
      runId,
      state: 'running',
      phase: planOnly === true ? 'plan' : 'execute',
      runDir,
      jobSpecPath,
      options: options.data,
    };
    runs.set(runId, entry);

    try {
      const child = spawnCli(args);
      wireChild(entry, child);
    } catch (e) {
      const error = e as Error;
      entry.state = 'failed';
      entry.error = { tag: 'spawn-error', message: error.message };
    }

    return res.json({ runId });
  });

  // Checkpoint approval: accept the (possibly edited) plan and start execution.
  // Approval state is session-bound: if the api restarts between plan and
  // approve, the run must be re-submitted (no discovery was purchased yet).
  router.post('/runs/:runId/approve', async (req, res) => {
    const { runId } = req.params;
    if (!isValidRunId(runId)) {
      return res.status(400).json({ error: true, result: `Invalid runId: ${runId}` });
    }
    const entry = runs.get(runId);
    if (entry === undefined) {
      return res.status(404).json({ error: true, result: `Unknown recruiter run: ${runId}` });
    }
    if (entry.state !== 'awaiting-approval') {
      return res.status(409).json({
        error: true,
        result: `Run ${runId} is ${entry.state}, not awaiting-approval`,
      });
    }

    const body = (req.body ?? {}) as { plan?: unknown };
    const plan = RecruiterPlanSchema.safeParse(body.plan);
    if (!plan.success) {
      return res.status(400).json({
        error: true,
        result: 'Invalid plan',
        issues: plan.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    // Claim the run synchronously before the first await: a concurrent approve
    // request must 409 above rather than double-spawn discovery for this runDir.
    entry.plan = plan.data;
    entry.phase = 'execute';
    entry.state = 'running';
    delete entry.latest;

    const planPath = Path.join(entry.runDir, 'plan.json');
    try {
      await fsPromises.writeFile(planPath, JSON.stringify(plan.data, null, 2));
    } catch (e) {
      const error = e as Error;
      entry.state = 'failed';
      entry.error = { tag: 'plan-error', message: `could not write plan.json: ${error.message}` };
      return res
        .status(500)
        .json({ error: true, result: `could not write plan.json: ${error.message}` });
    }

    const args = [
      'recruit',
      '--params',
      entry.jobSpecPath,
      '--progress',
      'ndjson',
      '--run-dir',
      entry.runDir,
      '--plan',
      planPath,
      // The approved plan's count is authoritative (the human may have edited
      // it); keep the report's requestedCount in step with it.
      '--count',
      String(plan.data.count),
    ];
    if (entry.options.maxValidations !== undefined) {
      args.push('--max-validations', String(entry.options.maxValidations));
    }

    try {
      const child = spawnCli(args);
      wireChild(entry, child);
    } catch (e) {
      const error = e as Error;
      entry.state = 'failed';
      entry.error = { tag: 'spawn-error', message: error.message };
    }

    return res.json({ runId });
  });

  router.get('/runs/:runId', async (req, res) => {
    const { runId } = req.params;
    if (!isValidRunId(runId)) {
      return res.status(400).json({ error: true, result: `Invalid runId: ${runId}` });
    }

    const entry = runs.get(runId);
    if (entry !== undefined) {
      return res.json(runStatus(entry));
    }

    // Server restart fallback: a completed run is recoverable from disk.
    const runDir = Path.join(runsDir, runId);
    if (!fs.existsSync(Path.join(runDir, 'report.json'))) {
      return res.status(404).json({ error: true, result: `Unknown recruiter run: ${runId}` });
    }
    try {
      const report = await readRunReport(runDir);
      const status: RecruiterRunStatus & { report: RunReport } = {
        runId,
        state: 'succeeded',
        websetId: report.websetId,
        ...(report.notebookDir !== undefined ? { notebookDir: report.notebookDir } : {}),
        report,
      };
      return res.json(status);
    } catch (e) {
      const error = e as Error;
      return res.status(500).json({
        error: true,
        result: `report.json for run ${runId} exists but is unreadable: ${error.message}`,
      });
    }
  });

  router.get('/runs/:runId/csv', (req, res) => {
    const { runId } = req.params;
    if (!isValidRunId(runId)) {
      return res.status(400).json({ error: true, result: `Invalid runId: ${runId}` });
    }

    const runDir = runs.get(runId)?.runDir ?? Path.join(runsDir, runId);
    const csvPath = Path.join(runDir, 'candidates.csv');
    if (!fs.existsSync(csvPath)) {
      return res
        .status(404)
        .json({ error: true, result: `No candidates.csv for recruiter run: ${runId}` });
    }
    return res.download(csvPath, 'candidates.csv');
  });

  return router;
}
