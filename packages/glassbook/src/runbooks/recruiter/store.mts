import z from 'zod';
import {
  CandidateItemSchema,
  ClaimVerdictSchema,
  WebsetsRejectedItemSchema,
  type CandidateItem,
  type ClaimVerdict,
  type WebsetsRejectedItem,
} from '@srcbook/shared';

/**
 * Local-store semantics (design.md §3.3): the sidecar copy of Webset data is the
 * working data structure. Collect is the last read from Exa's hosted object;
 * everything downstream operates on this store. Verdicts live in a separate
 * overlay keyed by claimId, so nothing here ever touches them — merging new
 * collections cannot disturb prior validation work.
 */

/**
 * Merge freshly collected items into the store by itemId. Incoming data wins
 * (it is the newer read of the same Webset); enrichment columns are unioned by
 * enrichmentId so re-collecting after adding enrichments appends columns without
 * losing older ones.
 */
export function mergeCandidates(
  existing: readonly CandidateItem[],
  incoming: readonly CandidateItem[],
): CandidateItem[] {
  const byId = new Map(existing.map((c) => [c.itemId, c]));
  for (const item of incoming) {
    const prev = byId.get(item.itemId);
    if (!prev) {
      byId.set(item.itemId, item);
      continue;
    }
    const enrichments = [...item.enrichments];
    const incomingIds = new Set(enrichments.map((e) => e.enrichmentId));
    for (const old of prev.enrichments) {
      if (!incomingIds.has(old.enrichmentId)) enrichments.push(old);
    }
    byId.set(item.itemId, { ...item, enrichments });
  }
  return [...byId.values()];
}

/**
 * Three-state criterion policy at collect: any 'no' evaluation makes the item
 * websets-rejected (recorded with Websets' own reasoning, never validated);
 * 'unclear' proceeds — resolving uncertainty is what validation is for.
 */
export function splitByWebsetsVerdict(items: readonly CandidateItem[]): {
  accepted: CandidateItem[];
  rejected: WebsetsRejectedItem[];
} {
  const accepted: CandidateItem[] = [];
  const rejected: WebsetsRejectedItem[] = [];
  for (const item of items) {
    const failed = item.criteria.filter((c) => c.satisfied === 'no');
    if (failed.length === 0) {
      accepted.push(item);
    } else {
      rejected.push({
        itemId: item.itemId,
        name: item.name,
        url: item.url,
        reasoning: failed.map((f) => `${f.criterion}: ${f.reasoning}`).join('\n'),
      });
    }
  }
  return { accepted, rejected };
}

/** Union websets-rejected records by itemId; incoming wins. */
export function mergeRejected(
  existing: readonly WebsetsRejectedItem[],
  incoming: readonly WebsetsRejectedItem[],
): WebsetsRejectedItem[] {
  const byId = new Map(existing.map((r) => [r.itemId, r]));
  for (const r of incoming) byId.set(r.itemId, r);
  return [...byId.values()];
}

/**
 * Reconcile a fresh collection into both stores at once. The latest collect is
 * authoritative for membership: an item Websets now rejects leaves the candidate
 * store, and an item it now accepts leaves the rejected store — no stale rows
 * survive a status transition across resumed runs.
 */
export function mergeCollect(
  existing: {
    candidates: readonly CandidateItem[];
    websetsRejected: readonly WebsetsRejectedItem[];
  },
  latest: { accepted: readonly CandidateItem[]; rejected: readonly WebsetsRejectedItem[] },
): { candidates: CandidateItem[]; websetsRejected: WebsetsRejectedItem[] } {
  const rejectedNow = new Set(latest.rejected.map((r) => r.itemId));
  const acceptedNow = new Set(latest.accepted.map((c) => c.itemId));
  return {
    candidates: mergeCandidates(existing.candidates, latest.accepted).filter(
      (c) => !rejectedNow.has(c.itemId),
    ),
    websetsRejected: mergeRejected(existing.websetsRejected, latest.rejected).filter(
      (r) => !acceptedNow.has(r.itemId),
    ),
  };
}

/**
 * Upsert verdicts into the overlay by claimId; incoming wins. This is what lets
 * a re-validated claim replace its prior 'skipped' placeholder instead of
 * duplicating the claimId in the overlay.
 */
export function mergeVerdicts(
  existing: readonly ClaimVerdict[],
  incoming: readonly ClaimVerdict[],
): ClaimVerdict[] {
  const byId = new Map(existing.map((v) => [v.claimId, v]));
  for (const v of incoming) byId.set(v.claimId, v);
  return [...byId.values()];
}

const ResumeStateSchema = z
  .object({
    websetId: z.string().optional(),
    candidates: z.array(CandidateItemSchema).default([]),
    websetsRejected: z.array(WebsetsRejectedItemSchema).default([]),
    verdicts: z.array(ClaimVerdictSchema).default([]),
  })
  .passthrough();

export type ResumeState = z.infer<typeof ResumeStateSchema>;

/**
 * Parse a prior run's recruiter-run.json sidecar into the resumable slice of
 * state (design.md §6: the verdict overlay survives resume so already-settled
 * claims are never re-purchased). Fails loudly on a malformed sidecar.
 */
export function parseResumeState(raw: unknown): ResumeState {
  return ResumeStateSchema.parse(raw);
}
