import type {
  CandidateItem,
  FunnelDiagnostics,
  RecruiterProgressEvent,
  WebsetsRejectedItem,
} from '@srcbook/shared';
import { makeError, ok, err, type Result } from '../../../types.mjs';
import {
  collectItems,
  createWebset,
  enrichmentDescriptionsOf,
  funnelDiagnosticsOf,
  parseCandidateItem,
  pollUntilIdle,
  type PollOptions,
  type WebsetsApi,
} from '../websets-client.mjs';
import { splitByWebsetsVerdict } from '../store.mjs';
import {
  consumeRecruiterBudget,
  type RecruiterCell,
  type RecruiterSectionContext,
} from '../types.mjs';

/**
 * The two deterministic Webset sections. websetCreate turns the intake definition
 * into a live Webset; websetCollect polls it to idle (progress surfaced per poll)
 * and parses items into the local store. A poll timeout is not an error: collect
 * still runs, so the store holds whatever exists and the state records the
 * partial-ness (design.md §3.3).
 */

export interface WebsetCreateOutput {
  readonly websetId: string;
  readonly cell: RecruiterCell;
}

export async function runWebsetCreate(
  ctx: RecruiterSectionContext,
  api: WebsetsApi,
): Promise<Result<WebsetCreateOutput>> {
  const budget = consumeRecruiterBudget(ctx.state, 'websetCreate');
  if (!budget.ok) return err(budget.error);

  const spec = ctx.state.websetSpec;
  if (!spec) {
    return err(makeError('ConfigError', 'websetCreate requires a webset definition from intake'));
  }

  const created = await createWebset(api, spec, {
    externalId: `glassbook-recruiter-${Date.now().toString(36)}`,
  });
  if (!created.ok) return err(created.error);
  const { websetId } = created.value;

  await ctx.emitter.section(
    'Webset — Created',
    `Webset \`${websetId}\` created (target ${spec.count} candidates, ` +
      `${spec.criteria.length} criteria, ${spec.enrichments.length} enrichments).`,
  );

  return ok({
    websetId,
    cell: {
      section: 'websetCreate',
      input: { websetSpec: spec },
      processing: { client: 'exa-js' },
      output: { websetId },
    },
  });
}

export interface WebsetCollectOutput {
  readonly candidates: CandidateItem[];
  readonly websetsRejected: WebsetsRejectedItem[];
  readonly discovered: number;
  readonly timedOut: boolean;
  /** Discovery funnel over the webset's searches, when the API reported one. */
  readonly funnel?: FunnelDiagnostics;
  readonly cell: RecruiterCell;
}

export async function runWebsetCollect(
  ctx: RecruiterSectionContext,
  api: WebsetsApi,
  onProgress?: (event: RecruiterProgressEvent) => void,
  pollOverrides: Pick<PollOptions, 'sleep' | 'now'> = {},
): Promise<Result<WebsetCollectOutput>> {
  const budget = consumeRecruiterBudget(ctx.state, 'websetCollect');
  if (!budget.ok) return err(budget.error);

  const websetId = ctx.state.websetId;
  if (!websetId) {
    return err(makeError('ConfigError', 'websetCollect requires a websetId'));
  }

  const polled = await pollUntilIdle(api, websetId, {
    ...pollOverrides,
    ...(ctx.config.pollIntervalMs !== undefined ? { intervalMs: ctx.config.pollIntervalMs } : {}),
    ...(ctx.config.pollTimeoutMs !== undefined ? { timeoutMs: ctx.config.pollTimeoutMs } : {}),
    onPoll: (p) => {
      onProgress?.({
        phase: 'websetCollect',
        message: `webset ${p.status}: found ${p.found ?? 0}, analyzed ${p.analyzed ?? 0}`,
        websetId,
        ...(p.found !== undefined ? { itemsDiscovered: p.found } : {}),
      });
    },
  });
  if (!polled.ok) return err(polled.error);
  const { timedOut } = polled.value;

  // Collect runs even after a timeout — a partial store beats an empty one.
  try {
    const rawWebset = await api.getWebset(websetId);
    const descriptions = enrichmentDescriptionsOf(rawWebset);
    const funnel = funnelDiagnosticsOf(rawWebset);
    const rawItems = await collectItems(api, websetId);
    if (!rawItems.ok) return err(rawItems.error);

    const parsed = rawItems.value.map((raw) => parseCandidateItem(raw, descriptions));
    const { accepted, rejected } = splitByWebsetsVerdict(parsed);

    await ctx.emitter.section(
      'Webset — Collected',
      [
        `Discovered ${parsed.length} items from \`${websetId}\`${timedOut ? ' (poll timed out; partial)' : ''}.`,
        `- full matches proceeding to validation: ${accepted.length}`,
        `- websets-rejected (a criterion evaluated 'no'): ${rejected.length}`,
        ...(funnel
          ? [
              `- funnel: analyzed ${funnel.analyzed} → delivered ${parsed.length}` +
                (funnel.criteria.length > 0
                  ? '; per-criterion pass rates: ' +
                    funnel.criteria
                      .map((c) => `${c.description} ${c.successRate.toFixed(1)}%`)
                      .join(' · ')
                  : ''),
            ]
          : []),
      ].join('\n'),
    );

    return ok({
      candidates: accepted,
      websetsRejected: rejected,
      discovered: parsed.length,
      timedOut,
      ...(funnel ? { funnel } : {}),
      cell: {
        section: 'websetCollect',
        input: { websetId },
        processing: { timedOut },
        output: {
          discovered: parsed.length,
          accepted: accepted.length,
          rejected: rejected.length,
          ...(funnel ? { funnel } : {}),
        },
      },
    });
  } catch (e) {
    return err(
      makeError(
        'WebsetError',
        `parsing collected items failed: ${e instanceof Error ? e.message : String(e)}`,
        e,
      ),
    );
  }
}
