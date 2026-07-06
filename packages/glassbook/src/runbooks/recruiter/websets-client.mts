import z from 'zod';
import Exa from 'exa-js';
import { CandidateItemSchema, type CandidateItem, type FunnelDiagnostics } from '@srcbook/shared';
import { makeError, ok, err, type Result } from '../../types.mjs';

/**
 * Thin typed wrapper over the Websets API (via exa-js) for the recruiter runbook's
 * deterministic sections: create → poll-until-idle → collect → parse. Poll/collect/
 * projection patterns transliterated from websets-mcp-codemode (helpers.ts,
 * lib/projections.ts). Everything here takes a `WebsetsApi` so tests inject fakes;
 * `makeWebsetsApi` is the sole constructor of the real client.
 */

export interface WebsetsApi {
  createWebset(params: Record<string, unknown>): Promise<unknown>;
  getWebset(websetId: string): Promise<unknown>;
  listAllItems(websetId: string): AsyncIterable<unknown>;
}

export function makeWebsetsApi(apiKey: string): WebsetsApi {
  const exa = new Exa(apiKey);
  return {
    createWebset: (params) => exa.websets.create(params as never),
    getWebset: (websetId) => exa.websets.get(websetId),
    listAllItems: (websetId) => exa.websets.items.listAll(websetId),
  };
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/** Structural input; the intake section's WebsetSpec satisfies this. */
export interface CreateWebsetInput {
  readonly query: string;
  readonly count: number;
  readonly entityType: 'person';
  readonly criteria: readonly { description: string }[];
  readonly enrichments: readonly {
    description: string;
    format: string;
    options?: string[];
  }[];
}

const CreatedWebsetSchema = z.object({ id: z.string().min(1) });

export async function createWebset(
  api: WebsetsApi,
  input: CreateWebsetInput,
  opts: { externalId?: string } = {},
): Promise<Result<{ websetId: string }>> {
  try {
    const created = await api.createWebset({
      search: {
        query: input.query,
        count: input.count,
        entity: { type: input.entityType },
        criteria: input.criteria.map((c) => ({ description: c.description })),
      },
      enrichments: input.enrichments.map((e) => ({
        description: e.description,
        format: e.format,
        ...(e.options ? { options: e.options.map((label) => ({ label })) } : {}),
      })),
      ...(opts.externalId ? { externalId: opts.externalId } : {}),
    });
    return ok({ websetId: CreatedWebsetSchema.parse(created).id });
  } catch (e) {
    return err(makeError('WebsetError', `webset creation failed: ${msg(e)}`, e));
  }
}

// ---------------------------------------------------------------------------
// Poll
// ---------------------------------------------------------------------------

const RawWebsetSchema = z.object({
  id: z.string(),
  status: z.string(),
  searches: z
    .array(
      z.object({
        progress: z
          .object({ found: z.number().optional(), analyzed: z.number().optional() })
          .optional(),
        // successRate may lag while a search is scoring — never let optional
        // diagnostics fail a poll or a collection.
        criteria: z
          .array(z.object({ description: z.string(), successRate: z.number().optional() }))
          .optional(),
      }),
    )
    .optional(),
  enrichments: z.array(z.object({ id: z.string(), description: z.string() })).optional(),
});

export interface PollProgress {
  readonly status: string;
  readonly found?: number;
  readonly analyzed?: number;
}

export interface PollOptions {
  /** Interval between polls; probe-validated default. */
  readonly intervalMs?: number;
  /** Overall cap; observed idle wall-clock can exceed 20 min at larger counts. */
  readonly timeoutMs?: number;
  /** Injected for tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  /** Called after every poll — the seam for incremental collect + progress events. */
  readonly onPoll?: (progress: PollProgress) => void | Promise<void>;
}

export const DEFAULT_POLL_INTERVAL_MS = 15_000;
export const DEFAULT_POLL_TIMEOUT_MS = 45 * 60_000;

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Poll until the webset reaches `idle`. `paused` fails loudly; hitting the timeout
 * is NOT an error — the caller decides what to do with a partial store.
 */
export async function pollUntilIdle(
  api: WebsetsApi,
  websetId: string,
  opts: PollOptions = {},
): Promise<Result<{ status: string; timedOut: boolean }>> {
  const intervalMs = opts.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? Date.now;
  const deadline = now() + timeoutMs;

  try {
    for (;;) {
      const webset = RawWebsetSchema.parse(await api.getWebset(websetId));
      const progress = webset.searches?.[webset.searches.length - 1]?.progress;
      await opts.onPoll?.({
        status: webset.status,
        ...(progress?.found !== undefined ? { found: progress.found } : {}),
        ...(progress?.analyzed !== undefined ? { analyzed: progress.analyzed } : {}),
      });

      if (webset.status === 'idle') return ok({ status: 'idle', timedOut: false });
      if (webset.status === 'paused') {
        return err(
          makeError('WebsetError', `webset ${websetId} was paused unexpectedly during polling`),
        );
      }
      if (now() >= deadline) return ok({ status: webset.status, timedOut: true });
      await sleep(intervalMs);
    }
  } catch (e) {
    return err(makeError('WebsetError', `polling webset ${websetId} failed: ${msg(e)}`, e));
  }
}

// ---------------------------------------------------------------------------
// Collect & parse
// ---------------------------------------------------------------------------

export async function collectItems(
  api: WebsetsApi,
  websetId: string,
  cap = 1000,
): Promise<Result<unknown[]>> {
  const items: unknown[] = [];
  try {
    for await (const item of api.listAllItems(websetId)) {
      items.push(item);
      if (items.length >= cap) break;
    }
    return ok(items);
  } catch (e) {
    return err(
      makeError('WebsetError', `collecting items from webset ${websetId} failed: ${msg(e)}`, e),
    );
  }
}

/**
 * Extract funnel diagnostics aggregated over every search that reports an
 * analyzed count. Collect gathers items from ALL searches (appended searches
 * included), so the funnel must describe the whole webset: `analyzed` sums
 * across searches, and each criterion's successRate (0–100) is pooled across
 * the searches where it appears, weighted by their analyzed counts. Undefined
 * when no search reports an analyzed count.
 */
export function funnelDiagnosticsOf(rawWebset: unknown): FunnelDiagnostics | undefined {
  const webset = RawWebsetSchema.parse(rawWebset);
  const searches = (webset.searches ?? []).flatMap((s) =>
    s.progress?.analyzed !== undefined
      ? [{ analyzed: s.progress.analyzed, criteria: s.criteria ?? [] }]
      : [],
  );
  if (searches.length === 0) return undefined;

  const pooled = new Map<string, { rateTimesAnalyzed: number; analyzed: number }>();
  for (const search of searches) {
    for (const criterion of search.criteria) {
      if (criterion.successRate === undefined) continue;
      const acc = pooled.get(criterion.description) ?? { rateTimesAnalyzed: 0, analyzed: 0 };
      acc.rateTimesAnalyzed += criterion.successRate * search.analyzed;
      acc.analyzed += search.analyzed;
      pooled.set(criterion.description, acc);
    }
  }

  // Clamp into RunReportSchema's 0–100 so a stray API value can never write a
  // report.json that fails to parse back.
  const clamp = (rate: number): number => Math.min(100, Math.max(0, rate));

  return {
    analyzed: searches.reduce((sum, s) => sum + s.analyzed, 0),
    criteria: [...pooled].map(([description, acc]) => ({
      description,
      successRate:
        acc.analyzed > 0
          ? clamp(Math.round((acc.rateTimesAnalyzed / acc.analyzed) * 100) / 100)
          : 0,
    })),
  };
}

/** Extract the enrichmentId → description map needed to parse items. */
export function enrichmentDescriptionsOf(rawWebset: unknown): ReadonlyMap<string, string> {
  const webset = RawWebsetSchema.parse(rawWebset);
  return new Map((webset.enrichments ?? []).map((e) => [e.id, e.description]));
}

const nullableString = z
  .string()
  .nullish()
  .transform((v) => v ?? null);

const RawReferenceSchema = z.object({
  url: z.string(),
  title: nullableString,
  snippet: nullableString,
});

const RawItemSchema = z.object({
  id: z.string(),
  properties: z
    .object({
      url: z.string().optional(),
      description: z.string().optional(),
      // Passthrough so location/position/company/workHistory/etc. survive the
      // parse — validation prompts and row detail read them from properties.
      person: z.object({ name: z.string() }).partial().passthrough().optional(),
    })
    .passthrough(),
  evaluations: z.array(
    z.object({
      criterion: z.string(),
      satisfied: z.enum(['yes', 'no', 'unclear']),
      reasoning: z.string(),
      references: z.array(RawReferenceSchema),
    }),
  ),
  enrichments: z
    .array(
      z.object({
        enrichmentId: z.string(),
        format: z.string(),
        result: z
          .array(z.string())
          .nullish()
          .transform((v) => v ?? null),
        reasoning: nullableString,
        references: z.array(RawReferenceSchema),
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
});

/**
 * Parse one raw Webset item into the shared CandidateItem shape. Fails loudly on
 * envelope drift or an enrichmentId missing from the webset's enrichment list —
 * both indicate upstream changes worth surfacing, not skipping.
 */
export function parseCandidateItem(
  raw: unknown,
  enrichmentDescriptions: ReadonlyMap<string, string>,
): CandidateItem {
  const item = RawItemSchema.parse(raw);
  const name = item.properties.person?.name ?? item.properties.description;
  if (!name) {
    throw new Error(`webset item ${item.id} has no person name or description to identify it by`);
  }
  if (!item.properties.url) {
    throw new Error(`webset item ${item.id} has no URL to identify its source`);
  }

  return CandidateItemSchema.parse({
    itemId: item.id,
    name,
    url: item.properties.url,
    properties: item.properties,
    criteria: item.evaluations,
    enrichments: item.enrichments.map((e) => {
      const description = enrichmentDescriptions.get(e.enrichmentId);
      if (description === undefined) {
        throw new Error(
          `enrichment ${e.enrichmentId} on item ${item.id} is missing from the webset's ` +
            `enrichment list (known: ${[...enrichmentDescriptions.keys()].join(', ') || 'none'})`,
        );
      }
      return {
        enrichmentId: e.enrichmentId,
        description,
        format: e.format,
        values: e.result,
        reasoning: e.reasoning,
        references: e.references,
      };
    }),
  });
}
