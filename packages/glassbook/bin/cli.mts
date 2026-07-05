#!/usr/bin/env node
import Path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { Command, InvalidArgumentError } from 'commander';
import { JobSpecSchema } from '@srcbook/shared';
import { runGlassbook } from '../src/orchestrator.mjs';
import { runRecruiterRunbook } from '../src/runbooks/recruiter/orchestrator.mjs';
import { WebsetSpecSchema, type WebsetSpec } from '../src/runbooks/recruiter/schemas.mjs';
import type { RecruiterRunConfig } from '../src/runbooks/recruiter/types.mjs';
import { createLogger } from '../src/logger.mjs';
import { formatRunSummary, parsePositiveInt } from '../src/cli-output.mjs';
import { getTemplate, codebaseUpdateTemplate } from '../src/templates/codebase-update.mjs';
import { replayRun } from '../src/replay.mjs';
import type { RunConfig } from '../src/types.mjs';

interface RunOptions {
  prompt?: string;
  promptFile?: string;
  repo: string;
  template: string;
  base: string;
  skipPr?: boolean;
  out?: string;
  budgetResearch?: number;
  budgetExec?: number;
  gate: string[];
  allowInstall?: boolean;
  envFile?: string;
  quiet?: boolean;
}

function collect(value: string, previous: string[]): string[] {
  return previous.concat([value]);
}

/**
 * Load environment variables (API keys, provider/model overrides) from a .env
 * file so headless runs don't require the web settings UI. Checks an explicit
 * path first, then ./.env, then ~/.srcbook/.env. Returns the path used.
 */
function loadEnv(explicit?: string): string | undefined {
  const candidates = explicit
    ? [Path.resolve(explicit)]
    : [Path.resolve(process.cwd(), '.env'), Path.join(os.homedir(), '.srcbook', '.env')];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      loadEnvFile(candidate);
      return candidate;
    }
  }
  return undefined;
}

function loadEnvFile(path: string): void {
  const values = parseEnvContent(fs.readFileSync(path, 'utf8'));
  for (const [key, value] of Object.entries(values)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function parseEnvContent(content: string): Record<string, string> {
  const values: Record<string, string> = {};

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const assignment = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const equals = assignment.indexOf('=');
    if (equals <= 0) continue;

    const key = assignment.slice(0, equals).trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) continue;

    values[key] = parseEnvValue(assignment.slice(equals + 1).trim());
  }

  return values;
}

function parseEnvValue(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t');
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1);
  }
  return value.replace(/\s+#.*$/, '').trim();
}

const program = new Command();

program
  .name('glassbook')
  .description('Run a glassBook notebook-agent: an agent that is an auditable notebook.')
  .version('0.0.0');

program
  .command('run')
  .description('Run the full glassBook pipeline against a git repo')
  .option('-p, --prompt <text>', 'the objective for the run')
  .option('--prompt-file <path>', 'read the prompt from a file')
  .option('-r, --repo <path>', 'path to the target git repo', process.cwd())
  .option('-t, --template <id>', 'notebook template', 'codebase-update')
  .option('--base <branch>', 'base branch for the PR', 'main')
  .option('--skip-pr', 'do not push or open a PR (local dry run)', false)
  .option('-o, --out <file>', 'also write the exported .src.md to this path')
  .option('--budget-research <n>', 'max research cells', (v) => parseInt(v, 10))
  .option('--budget-exec <n>', 'max Ulysses turns', (v) => parseInt(v, 10))
  .option(
    '--gate <command>',
    'pin a verification gate command (exit 0 == pass); repeatable',
    collect,
    [],
  )
  .option('--allow-install', 'allow installing dependencies in the target repo', false)
  .option('--env-file <path>', 'load API keys / provider / model from a .env file')
  .option('-q, --quiet', 'reduce logging', false)
  .action(async (opts: RunOptions) => {
    const envPath = loadEnv(opts.envFile);

    const prompt =
      opts.prompt ??
      (opts.promptFile ? fs.readFileSync(opts.promptFile, 'utf8').trim() : undefined);

    if (!prompt) {
      process.stderr.write('Error: provide --prompt or --prompt-file\n');
      process.exit(1);
    }

    const template = getTemplate(opts.template) ?? codebaseUpdateTemplate;
    const budgets = template.defaultBudgets();
    if (typeof opts.budgetResearch === 'number' && Number.isFinite(opts.budgetResearch)) {
      budgets.research.limit = opts.budgetResearch;
    }
    if (typeof opts.budgetExec === 'number' && Number.isFinite(opts.budgetExec)) {
      budgets.workExecution.limit = opts.budgetExec;
    }

    const config: RunConfig = {
      prompt,
      repoDir: Path.resolve(opts.repo),
      template: template.id,
      budgets,
      baseBranch: opts.base,
      skipPullRequest: Boolean(opts.skipPr),
      gateCommands: opts.gate.length > 0 ? opts.gate : undefined,
      allowInstall: Boolean(opts.allowInstall),
      outFile: opts.out ? Path.resolve(opts.out) : undefined,
    };

    const logger = createLogger(!opts.quiet);
    if (envPath) logger.info(`env: ${envPath}`);
    try {
      const result = await runGlassbook(config, logger);
      if (opts.quiet) {
        process.stdout.write(`${formatRunSummary(result)}\n`);
      } else {
        logger.info(`\nNotebook: ${result.notebookDir}`);
        if (result.srcmdPath) logger.info(`Exported: ${result.srcmdPath}`);
        if (result.pullRequestUrl) logger.info(`PR: ${result.pullRequestUrl}`);
      }
      process.exit(result.ok ? 0 : 1);
    } catch (e) {
      const message = `unexpected error: ${e instanceof Error ? e.message : String(e)}`;
      if (opts.quiet) {
        process.stderr.write(`${message}\n`);
      } else {
        logger.error(message);
      }
      process.exit(1);
    }
  });

interface RecruitOptions {
  params: string;
  count: number;
  webset?: string;
  planOnly?: boolean;
  plan?: string;
  resumeFrom?: string;
  maxValidations: number;
  runDir?: string;
  progress?: string;
  out?: string;
  envFile?: string;
  quiet?: boolean;
}

/** Commander arg parser: reject anything that isn't a plain positive integer.
 * A NaN limit would silently disable the validation spending cap. */
function positiveIntArg(raw: string): number {
  const value = parsePositiveInt(raw);
  if (value === undefined) {
    throw new InvalidArgumentError('must be a positive integer');
  }
  return value;
}

program
  .command('recruit')
  .description('Run the recruiter runbook: Websets discovery + independent claim validation')
  .requiredOption('--params <path>', 'JobSpec JSON file (see @srcbook/shared JobSpecSchema)')
  .option('--count <n>', 'target Webset size', positiveIntArg, 25)
  .option('--webset <id>', 'adopt an existing Webset (skips intake + create)')
  .option(
    '--plan-only',
    'stop after intake: write the planned webset definition to <run-dir>/plan.json for review',
    false,
  )
  .option('--plan <path>', 'execute an approved/edited plan.json (skips intake planning)')
  .option('--resume-from <path>', "a prior run's recruiter-run.json to hydrate state from")
  .option('--max-validations <n>', 'ceiling on Sonar validation calls', positiveIntArg, 200)
  .option('--run-dir <path>', 'where report.json / candidates.csv land (default: notebook dir)')
  .option('--progress <mode>', "'ndjson' emits progress events on stdout, logs on stderr")
  .option('-o, --out <file>', 'also write the exported .src.md to this path')
  .option('--env-file <path>', 'load API keys from a .env file')
  .option('-q, --quiet', 'reduce logging', false)
  .action(async (opts: RecruitOptions) => {
    loadEnv(opts.envFile);

    let rawParams: unknown;
    try {
      rawParams = JSON.parse(fs.readFileSync(opts.params, 'utf8'));
    } catch (e) {
      process.stderr.write(
        `Error: could not read params file ${opts.params}: ${e instanceof Error ? e.message : String(e)}\n`,
      );
      process.exit(1);
    }
    const jobSpec = JobSpecSchema.safeParse(rawParams);
    if (!jobSpec.success) {
      process.stderr.write('Error: invalid JobSpec:\n');
      for (const issue of jobSpec.error.issues) {
        process.stderr.write(`  - ${issue.path.join('.') || '(root)'}: ${issue.message}\n`);
      }
      process.exit(1);
    }

    // The checkpoint flags only make sense on a fresh planning/execution pass.
    if (opts.planOnly && (opts.webset || opts.plan || opts.resumeFrom)) {
      process.stderr.write(
        'Error: --plan-only cannot be combined with --webset/--plan/--resume-from\n',
      );
      process.exit(1);
    }
    if (opts.plan && opts.webset) {
      process.stderr.write('Error: --plan and --webset both define the webset; pass one\n');
      process.exit(1);
    }

    let planSpec: WebsetSpec | undefined;
    if (opts.plan) {
      let rawPlan: unknown;
      try {
        rawPlan = JSON.parse(fs.readFileSync(opts.plan, 'utf8'));
      } catch (e) {
        process.stderr.write(
          `Error: could not read plan file ${opts.plan}: ${e instanceof Error ? e.message : String(e)}\n`,
        );
        process.exit(1);
      }
      const parsedPlan = WebsetSpecSchema.safeParse(rawPlan);
      if (!parsedPlan.success) {
        process.stderr.write('Error: invalid plan:\n');
        for (const issue of parsedPlan.error.issues) {
          process.stderr.write(`  - ${issue.path.join('.') || '(root)'}: ${issue.message}\n`);
        }
        process.exit(1);
      }
      planSpec = parsedPlan.data;
    }

    const ndjson = opts.progress === 'ndjson';
    // In ndjson mode stdout carries exactly one JSON event per line; all human
    // logging moves to stderr so machine consumers can parse the stream.
    const logger = createLogger(!opts.quiet, ndjson ? process.stderr : process.stdout);

    const config: RecruiterRunConfig = {
      jobSpec: jobSpec.data,
      count: opts.count,
      maxValidations: opts.maxValidations,
      ...(opts.webset ? { websetId: opts.webset } : {}),
      ...(opts.planOnly ? { planOnly: true } : {}),
      ...(planSpec ? { plan: planSpec } : {}),
      ...(opts.resumeFrom ? { resumeFrom: Path.resolve(opts.resumeFrom) } : {}),
      ...(opts.runDir ? { runDir: Path.resolve(opts.runDir) } : {}),
      ...(opts.out ? { outFile: Path.resolve(opts.out) } : {}),
      ...(ndjson
        ? { onProgress: (e: unknown) => process.stdout.write(`${JSON.stringify(e)}\n`) }
        : {}),
    };

    try {
      const result = await runRecruiterRunbook(config, logger);
      const rep = result.state.report;
      if (rep) {
        const t = rep.totals;
        logger.success(
          `discovered ${rep.discovered} → ${t.verified} verified, ` +
            `${t.flagged} flagged, ${t.dropped} dropped, ${t.websetsRejected} websets-rejected ` +
            `· Sonar $${t.sonarCostUsd.toFixed(2)}`,
        );
        if (rep.requestedCount !== undefined && rep.discovered < rep.requestedCount) {
          logger.warn(
            `discovery shortfall: ${rep.discovered} of ${rep.requestedCount} requested ` +
              `candidates found — consider loosening criteria and re-running`,
          );
        }
      }
      if (opts.planOnly && result.ok) {
        logger.success(
          `Plan: ${Path.join(opts.runDir ? Path.resolve(opts.runDir) : result.notebookDir, 'plan.json')} ` +
            `(execute with --plan)`,
        );
      }
      logger.info(`Notebook: ${result.notebookDir}`);
      if (result.state.websetId)
        logger.info(`Webset: ${result.state.websetId} (reusable via --webset)`);
      process.exit(result.ok ? 0 : 1);
    } catch (e) {
      process.stderr.write(`unexpected error: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(1);
    }
  });

program
  .command('replay')
  .description('Replay the saved final gates from a glassBook glassbook.json sidecar')
  .argument('<glassbook-json>', 'path to glassbook.json')
  .action(async (sidecarPath: string) => {
    const result = await replayRun(Path.resolve(sidecarPath));
    process.stdout.write(`${result.output}\n`);
    process.exit(result.passed ? 0 : 1);
  });

program
  .command('replay-evaluation')
  .description('Replay the saved evaluation gates from a glassBook glassbook.json sidecar')
  .argument('<glassbook-json>', 'path to glassbook.json')
  .action(async (sidecarPath: string) => {
    const result = await replayRun(Path.resolve(sidecarPath));
    process.stdout.write(`${result.output}\n`);
    process.exit(result.passed ? 0 : 1);
  });

program.parseAsync(process.argv).catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
