import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import Path from 'node:path';
import type { ClaimVerdict, JobSpec } from '@srcbook/shared';
import { createLogger } from '../../../logger.mjs';
import { UsageMeter } from '../../../cost.mjs';
import { enrichmentDescriptionsOf, parseCandidateItem } from '../websets-client.mjs';
import { deriveClaims } from './validate.mjs';
import { buildRunReport, reportToCsv, runReport } from './report.mjs';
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
);
const descriptions = enrichmentDescriptionsOf(rawWebset);
const candidates = rawItems.slice(0, 3).map((raw) => parseCandidateItem(raw, descriptions));

const jobSpec: JobSpec = { jobTitle: 'Engineer', jobDescription: 'x', requiredCredentials: [] };

function verdictsFor(
  overrides: (claimId: string) => ClaimVerdict['verdict'] | undefined = () => undefined,
): ClaimVerdict[] {
  return candidates.flatMap(deriveClaims).map((c) => ({
    claimId: c.claimId,
    verdict: overrides(c.claimId) ?? 'confirmed',
    summary: 'test',
    evidence: [],
    independentEvidence: true,
  }));
}

function makeCtx(verdicts: ClaimVerdict[], runDir?: string) {
  const config: RecruiterRunConfig = {
    jobSpec,
    count: 10,
    maxValidations: 200,
    ...(runDir ? { runDir } : {}),
  };
  const state = initialRecruiterState(config);
  state.candidates = candidates;
  state.websetId = 'webset_test';
  state.verdicts = verdicts;
  state.sonarCostUsd = 0.42;
  state.websetsRejected = [
    { itemId: 'witem_rej', name: 'Rejected Person', url: 'https://x', reasoning: 'not in Texas' },
  ];
  const sections: { title: string; body: string }[] = [];
  const emitter: RecruiterEmitter = {
    dir: '/tmp/fake-notebook',
    async section(title, body) {
      sections.push({ title, body });
    },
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
  return { ctx, sections };
}

describe('buildRunReport', () => {
  it('candidates + dropped partition the validated set; websets-rejected counted separately', () => {
    const dropCrit = deriveClaims(candidates[1]!).find((c) => c.source.kind === 'criterion')!;
    const { ctx } = makeCtx(verdictsFor((id) => (id === dropCrit.claimId ? 'refuted' : undefined)));
    const report = buildRunReport(ctx);

    expect(report.candidates.length + report.dropped.length).toBe(candidates.length);
    expect(report.dropped).toHaveLength(1);
    expect(report.totals.verified).toBe(2);
    expect(report.totals.dropped).toBe(1);
    expect(report.totals.websetsRejected).toBe(1);
    expect(report.discovered).toBe(candidates.length + 1);
    expect(report.totals.sonarCostUsd).toBeCloseTo(0.42);
  });

  it('derives exaCostUsd from the verdict overlay stamps, surviving resumes', () => {
    // Greptile P1 on PR #17: summing only the current pass's spend understates
    // a resumed run. The overlay stamps carry what each verdict actually cost,
    // across however many invocations produced them.
    const stamped = verdictsFor().map((v, i) => ({
      ...v,
      validator: { name: 'exa', model: 'deep-reasoning', costUsd: i < 3 ? 0.015 : 0 },
    }));
    const { ctx } = makeCtx(stamped);
    ctx.state.exaCostUsd = 0.015; // only the last pass's spend reached state
    const report = buildRunReport(ctx);
    expect(report.totals.exaCostUsd).toBeCloseTo(0.045);
    expect(report.totals.sonarCostUsd).toBeCloseTo(0.42);
  });

  it('carries the notebook dir so the results page can open the audit notebook', () => {
    const { ctx } = makeCtx(verdictsFor());
    ctx.state.notebookDir = '/tmp/audit-notebook';
    expect(buildRunReport(ctx).notebookDir).toBe('/tmp/audit-notebook');
  });

  it('carries funnel diagnostics when collect captured them, omits them otherwise', () => {
    const { ctx } = makeCtx(verdictsFor());
    expect(buildRunReport(ctx).funnel).toBeUndefined();

    ctx.state.funnel = {
      analyzed: 333,
      criteria: [{ description: 'Holds an active PE license', successRate: 15.5 }],
    };
    expect(buildRunReport(ctx).funnel).toEqual({
      analyzed: 333,
      criteria: [{ description: 'Holds an active PE license', successRate: 15.5 }],
    });
  });

  it('requestedCount tracks the webset definition, not the CLI count default', () => {
    // A direct `--plan` run creates the webset from plan.count while config.count
    // stays at Commander's default; the report must follow what discovery
    // actually asked for (Codex P2 on PR #12).
    const { ctx } = makeCtx(verdictsFor());
    ctx.state.websetSpec = {
      query: 'q',
      criteria: [{ description: 'c' }],
      enrichments: [],
      count: 40,
      entityType: 'person',
    };
    expect(buildRunReport(ctx).requestedCount).toBe(40); // config.count is 10
    ctx.state.websetSpec = undefined;
    expect(buildRunReport(ctx).requestedCount).toBe(10); // adoption path falls back
  });

  it('handles null enrichment values end-to-end (report + CSV, no throw)', () => {
    const { ctx } = makeCtx(verdictsFor());
    ctx.state.candidates = ctx.state.candidates.map((c, i) =>
      i === 0
        ? {
            ...c,
            enrichments: c.enrichments.map((e, j) =>
              j === 0 ? { ...e, values: null, reasoning: null } : e,
            ),
          }
        : c,
    );
    const csv = reportToCsv(buildRunReport(ctx));
    expect(csv).toContain('Profile URL'); // produced, not thrown
  });
});

describe('reportToCsv', () => {
  it('emits one row per candidate plus websets-rejected, with status and glyphs', () => {
    const { ctx } = makeCtx(verdictsFor());
    const csv = reportToCsv(buildRunReport(ctx));
    const lines = csv.trim().split('\n');

    expect(lines).toHaveLength(1 + candidates.length + 1); // header + candidates + rejected
    expect(lines[0]).toContain('Name,Profile URL,Status');
    for (const c of candidates) expect(csv).toContain(c.name);
    expect(csv).toContain('websets-rejected');
    expect(csv).toContain('✓');
  });

  it('escapes fields containing commas and quotes', () => {
    const { ctx } = makeCtx(verdictsFor());
    ctx.state.websetsRejected = [
      {
        itemId: 'x',
        name: 'Doe, Jane "JD"',
        url: 'https://x',
        reasoning: 'a, "quoted" reason',
      },
    ];
    const csv = reportToCsv(buildRunReport(ctx));
    expect(csv).toContain('"Doe, Jane ""JD"""');
    expect(csv).toContain('"a, ""quoted"" reason"');
  });
});

describe('runReport', () => {
  it('writes report.json + candidates.csv to the run dir and emits the table', async () => {
    const dir = await fsp.mkdtemp(Path.join(os.tmpdir(), 'recruiter-report-'));
    const { ctx, sections } = makeCtx(verdictsFor(), dir);
    const result = await runReport(ctx);

    expect(result.ok).toBe(true);
    if (result.ok) {
      const onDisk = JSON.parse(await fsp.readFile(result.value.reportPath, 'utf8'));
      expect(onDisk.totals.verified).toBe(candidates.length);
      const csv = await fsp.readFile(result.value.csvPath, 'utf8');
      expect(csv).toContain('Profile URL');
    }
    expect(sections.some((s) => s.title === 'Report — Candidate table')).toBe(true);
    await fsp.rm(dir, { recursive: true, force: true });
  });
});
