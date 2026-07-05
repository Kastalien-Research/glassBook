import type { RunResult } from './orchestrator.mjs';

/**
 * Strict positive-integer parse for CLI flags that gate spending (e.g.
 * --max-validations). Number.parseInt('abc') is NaN, and a NaN budget limit
 * silently disables the cap (NaN comparisons are always false) — so anything
 * that isn't purely digits is rejected, not coerced.
 */
export function parsePositiveInt(raw: string): number | undefined {
  if (!/^\d+$/.test(raw.trim())) return undefined;
  const value = Number.parseInt(raw, 10);
  return value > 0 ? value : undefined;
}

/**
 * Flag combinations on `recruit` that would silently misbehave rather than
 * fail (checkpoint, addendum D1). Returns the error message, or undefined when
 * the combination is coherent.
 */
export function recruitFlagConflict(opts: {
  planOnly?: boolean;
  plan?: string;
  webset?: string;
  resumeFrom?: string;
}): string | undefined {
  if (opts.planOnly && (opts.webset || opts.plan || opts.resumeFrom)) {
    return '--plan-only cannot be combined with --webset/--plan/--resume-from';
  }
  if (opts.plan && opts.webset) {
    return '--plan and --webset both define the webset; pass one';
  }
  if (opts.plan && opts.resumeFrom) {
    // Resumed state adopts its existing webset before the plan branch runs,
    // so the approved plan would be silently ignored.
    return '--plan and --resume-from conflict: the resumed webset would silently override the plan';
  }
  return undefined;
}

export function formatRunSummary(result: RunResult): string {
  const lines = [`Status: ${result.ok ? 'approved' : 'failed'}`, `Notebook: ${result.notebookDir}`];
  if (result.srcmdPath) lines.push(`Exported: ${result.srcmdPath}`);
  if (result.pullRequestUrl) lines.push(`PR: ${result.pullRequestUrl}`);

  const failure = result.state.failures.at(-1);
  if (failure) lines.push(`Failure: ${failure._tag}: ${failure.message}`);

  return lines.join('\n');
}
