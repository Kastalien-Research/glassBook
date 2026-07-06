import fs from 'node:fs/promises';
import Path from 'node:path';
import type { CandidateItem, CandidateReport, ClaimVerdict, RunReport } from '@srcbook/shared';
import { makeError, ok, err, type Result } from '../../../types.mjs';
import { deriveClaims, reduceCandidate } from './validate.mjs';
import {
  consumeRecruiterBudget,
  type RecruiterCell,
  type RecruiterSectionContext,
} from '../types.mjs';

/**
 * Report: reduce the local store + verdict overlay into the deliverables —
 * RunReport (json), candidates.csv, and the notebook's human-readable table.
 * Everything derives from state; this section performs no network calls.
 */

const GLYPH: Record<ClaimVerdict['verdict'], string> = {
  confirmed: '✓',
  refuted: '✗',
  unverifiable: '?',
  skipped: '—',
};

/** Pure reduction: candidates + dropped partition the validated set. */
export function buildRunReport(ctx: RecruiterSectionContext): RunReport {
  const reports = ctx.state.candidates.map((c) => reduceCandidate(c, ctx.state.verdicts));
  const surviving = reports.filter((r) => r.status !== 'dropped');
  const dropped = reports.filter((r) => r.status === 'dropped');
  return {
    jobSpec: ctx.state.jobSpec,
    websetId: ctx.state.websetId ?? '',
    ...(ctx.state.notebookDir !== undefined ? { notebookDir: ctx.state.notebookDir } : {}),
    // The webset definition's count is what discovery actually asked for — an
    // approved/edited plan (--plan) may differ from config.count's CLI default.
    requestedCount: ctx.state.websetSpec?.count ?? ctx.config.count,
    ...(ctx.state.funnel !== undefined ? { funnel: ctx.state.funnel } : {}),
    discovered: ctx.state.candidates.length + ctx.state.websetsRejected.length,
    candidates: surviving,
    dropped,
    websetsRejected: ctx.state.websetsRejected,
    totals: {
      verified: reports.filter((r) => r.status === 'verified').length,
      flagged: reports.filter((r) => r.status === 'kept-flagged').length,
      dropped: dropped.length,
      websetsRejected: ctx.state.websetsRejected.length,
      sonarCostUsd: ctx.state.sonarCostUsd,
      // Derived from the overlay stamps, not this invocation's accumulator:
      // a resumed run's report must carry what its verdicts actually cost
      // across every invocation that produced them.
      exaCostUsd: ctx.state.verdicts.reduce((sum, v) => sum + (v.validator?.costUsd ?? 0), 0),
    },
  };
}

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function verdictFor(report: CandidateReport, claimId: string): ClaimVerdict | undefined {
  return report.verdicts.find((v) => v.claimId === claimId);
}

/** Union of column labels across candidates, in first-seen order. */
function collectColumns(items: readonly CandidateItem[]): {
  criteria: string[];
  enrichments: string[];
} {
  const criteria: string[] = [];
  const enrichments: string[] = [];
  for (const item of items) {
    for (const c of item.criteria) if (!criteria.includes(c.criterion)) criteria.push(c.criterion);
    for (const e of item.enrichments)
      if (!enrichments.includes(e.description)) enrichments.push(e.description);
  }
  return { criteria, enrichments };
}

/**
 * One CSV over everything the run saw — surviving first, then dropped, then
 * websets-rejected — with a status column, so nothing is silently discarded
 * and the recruiter can filter in any spreadsheet tool.
 */
export function reportToCsv(report: RunReport): string {
  const allReports = [...report.candidates, ...report.dropped];
  const { criteria, enrichments } = collectColumns(allReports.map((r) => r.candidate));
  const header = ['Name', 'Profile URL', 'Status', ...criteria, ...enrichments, 'Notes'];

  const rows: string[][] = allReports.map((r) => {
    const claims = deriveClaims(r.candidate);
    const criterionCells = criteria.map((criterion) => {
      const claim = claims.find((c) => c.source.kind === 'criterion' && c.source.ref === criterion);
      const v = claim && verdictFor(r, claim.claimId);
      return v ? GLYPH[v.verdict] : '';
    });
    const enrichmentCells = enrichments.map((description) => {
      const e = r.candidate.enrichments.find((en) => en.description === description);
      if (!e) return '';
      const claim = claims.find(
        (c) => c.source.kind === 'enrichment' && c.source.ref === e.enrichmentId,
      );
      const v = claim && verdictFor(r, claim.claimId);
      const value = e.values?.join('; ') ?? '';
      return v ? `${value} ${GLYPH[v.verdict]}`.trim() : value;
    });
    const notes =
      r.status === 'dropped'
        ? r.verdicts
            .filter((v) => v.verdict === 'refuted')
            .map((v) => v.summary)
            .join(' | ')
        : r.validationSkipped
          ? 'some claims not validated (budget)'
          : '';
    return [
      r.candidate.name,
      r.candidate.url,
      r.status,
      ...criterionCells,
      ...enrichmentCells,
      notes,
    ];
  });

  for (const rejected of report.websetsRejected) {
    rows.push([
      rejected.name,
      rejected.url,
      'websets-rejected',
      ...criteria.map(() => ''),
      ...enrichments.map(() => ''),
      rejected.reasoning.replace(/\n/g, ' | '),
    ]);
  }

  return [header, ...rows].map((row) => row.map(csvEscape).join(',')).join('\n') + '\n';
}

function notebookTable(report: RunReport): string {
  const lines = [
    '| Name | Status | Criteria | Flags |',
    '| --- | --- | --- | --- |',
    ...[...report.candidates, ...report.dropped].map((r) => {
      const claims = deriveClaims(r.candidate);
      const glyphs = claims
        .filter((c) => c.source.kind === 'criterion')
        .map((c) => GLYPH[verdictFor(r, c.claimId)?.verdict ?? 'skipped'])
        .join(' ');
      const flags = r.validationSkipped ? 'validation incomplete' : '';
      return `| [${r.candidate.name}](${r.candidate.url}) | ${r.status} | ${glyphs} | ${flags} |`;
    }),
  ];
  return lines.join('\n');
}

export interface ReportOutput {
  readonly report: RunReport;
  readonly reportPath: string;
  readonly csvPath: string;
  readonly cell: RecruiterCell;
}

export async function runReport(ctx: RecruiterSectionContext): Promise<Result<ReportOutput>> {
  const budget = consumeRecruiterBudget(ctx.state, 'report');
  if (!budget.ok) return err(budget.error);

  const report = buildRunReport(ctx);
  const runDir = ctx.config.runDir ?? ctx.emitter.dir;

  try {
    await fs.mkdir(runDir, { recursive: true });
    const reportPath = Path.join(runDir, 'report.json');
    const csvPath = Path.join(runDir, 'candidates.csv');
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
    await fs.writeFile(csvPath, reportToCsv(report), 'utf8');

    const t = report.totals;
    await ctx.emitter.section(
      'Report — Candidate table',
      [
        `Discovered ${report.discovered} → **${t.verified} verified**, ${t.flagged} flagged, ` +
          `${t.dropped} dropped, ${t.websetsRejected} websets-rejected · Exa $${(t.exaCostUsd ?? 0).toFixed(2)}` +
          (t.sonarCostUsd > 0 ? ` · Sonar $${t.sonarCostUsd.toFixed(2)}` : ''),
        '',
        notebookTable(report),
        '',
        ...(report.dropped.length > 0
          ? [
              '### Dropped — with the evidence that disqualified them',
              ...report.dropped.flatMap((r) => [
                `- **${r.candidate.name}** (${r.candidate.url})`,
                ...r.verdicts.filter((v) => v.verdict === 'refuted').map((v) => `  - ${v.summary}`),
              ]),
            ]
          : []),
      ].join('\n'),
    );

    return ok({
      report,
      reportPath,
      csvPath,
      cell: {
        section: 'report',
        input: { candidates: ctx.state.candidates.length, verdicts: ctx.state.verdicts.length },
        processing: { runDir },
        output: { totals: report.totals },
      },
    });
  } catch (e) {
    return err(
      makeError(
        'ExecutionError',
        `writing report artifacts to ${runDir} failed: ${e instanceof Error ? e.message : String(e)}`,
        e,
      ),
    );
  }
}
