// Spike S1 — Websets item envelope fixture capture.
// Creates a small person-entity webset (3 criteria, 3 enrichments), polls to idle,
// and dumps raw JSON fixtures for the parsing unit tests. No production dependencies;
// the only side effects are the Websets API calls and fixture files.
//
// Run: node --env-file=<path-to>/.env probe-websets-envelope.mjs
// Requires: EXA_API_KEY

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://api.exa.ai/websets/v0';
const KEY = process.env.EXA_API_KEY;
if (!KEY) {
  console.error('EXA_API_KEY is not set. Run with --env-file pointing at the monorepo .env');
  process.exit(1);
}

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const POLL_INTERVAL_MS = 15_000;
const TIMEOUT_MS = 45 * 60_000;

const log = (msg) => console.log(`[${new Date().toISOString()}] ${msg}`);

async function api(method, route, body) {
  const res = await fetch(`${API}${route}`, {
    method,
    headers: { 'x-api-key': KEY, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    throw new Error(`${method} ${route} -> ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- 1. Create ---

const createParams = {
  search: {
    query:
      'Mid-level power systems engineers based in Texas currently working in the electric utility industry',
    count: 10,
    entity: { type: 'person' },
    criteria: [
      {
        description:
          'Currently works as a power systems engineer or similar electrical engineering role at a utility, ISO/RTO, or energy consultancy',
      },
      { description: 'Has between 4 and 8 years of professional engineering experience' },
      { description: 'Is based in Texas' },
    ],
  },
  enrichments: [
    { description: 'Current job title and employer', format: 'text' },
    { description: 'Years of professional engineering experience', format: 'number' },
    {
      description: 'Professional licenses or certifications held (e.g. PE, EIT, NERC)',
      format: 'text',
    },
  ],
  externalId: `spike-s1-recruiter-runbook-${Date.now()}`,
};

const t0 = Date.now();
const created = await api('POST', '/websets', createParams);
log(`created webset ${created.id} (status: ${created.status})`);

// --- 2. Poll to idle, watching progress ---

let webset = created;
let firstItemsSeenAtMs = null;
while (webset.status !== 'idle') {
  if (webset.status === 'paused') {
    log('webset PAUSED unexpectedly — aborting');
    process.exit(1);
  }
  if (Date.now() - t0 > TIMEOUT_MS) {
    log('TIMEOUT before idle — capturing whatever exists');
    break;
  }
  await sleep(POLL_INTERVAL_MS);
  webset = await api('GET', `/websets/${created.id}`);
  const search = webset.searches?.[webset.searches.length - 1];
  const prog = search?.progress;
  if (prog) {
    if (prog.found > 0 && firstItemsSeenAtMs === null) firstItemsSeenAtMs = Date.now() - t0;
    log(
      `status=${webset.status} found=${prog.found} analyzed=${prog.analyzed} completion=${prog.completion} timeLeft=${prog.timeLeft}`,
    );
  } else {
    log(`status=${webset.status}`);
  }
}
const idleAtMs = Date.now() - t0;
log(`reached status=${webset.status} after ${(idleAtMs / 1000).toFixed(0)}s`);

// --- 3. Collect all items (cursor pagination) ---

const items = [];
let cursor;
do {
  const q = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : '?limit=100';
  const page = await api('GET', `/websets/${created.id}/items${q}`);
  items.push(...(page.data ?? []));
  cursor = page.hasMore ? page.nextCursor : undefined;
} while (cursor);
log(`collected ${items.length} items`);

// --- 4. Write fixtures ---

fs.mkdirSync(FIXTURE_DIR, { recursive: true });
fs.writeFileSync(path.join(FIXTURE_DIR, 'webset-raw.json'), JSON.stringify(webset, null, 2));
fs.writeFileSync(path.join(FIXTURE_DIR, 'items-raw.json'), JSON.stringify(items, null, 2));
log(`fixtures written to ${FIXTURE_DIR}`);

// --- 5. Envelope summary (the findings skeleton) ---

const satisfiedCounts = {};
const urlDomains = {};
let enrichmentResults = 0;
let enrichmentNulls = 0;
for (const item of items) {
  for (const ev of item.evaluations ?? []) {
    satisfiedCounts[ev.satisfied] = (satisfiedCounts[ev.satisfied] ?? 0) + 1;
  }
  const url = item.properties?.url;
  if (url) {
    const domain = new URL(url).hostname.replace(/^www\./, '');
    urlDomains[domain] = (urlDomains[domain] ?? 0) + 1;
  }
  for (const en of item.enrichments ?? []) {
    if (en.result === null || en.result === undefined) enrichmentNulls += 1;
    else enrichmentResults += 1;
  }
}
const fullMatches = items.filter((i) =>
  (i.evaluations ?? []).every((e) => e.satisfied === 'yes'),
).length;
const anyNo = items.filter((i) => (i.evaluations ?? []).some((e) => e.satisfied === 'no')).length;

const summary = {
  websetId: created.id,
  finalStatus: webset.status,
  itemCount: items.length,
  fullMatches,
  itemsWithAnyNo: anyNo,
  satisfiedDistribution: satisfiedCounts,
  urlDomains,
  enrichmentResults,
  enrichmentNulls,
  timings: {
    firstItemsSeenSec: firstItemsSeenAtMs ? Math.round(firstItemsSeenAtMs / 1000) : null,
    idleAfterSec: Math.round(idleAtMs / 1000),
  },
  topLevelItemKeys: [...new Set(items.flatMap((i) => Object.keys(i)))],
  evaluationKeys: [...new Set(items.flatMap((i) => (i.evaluations ?? []).flatMap(Object.keys)))],
  enrichmentKeys: [...new Set(items.flatMap((i) => (i.enrichments ?? []).flatMap(Object.keys)))],
};
fs.writeFileSync(path.join(FIXTURE_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
log(`SUMMARY:\n${JSON.stringify(summary, null, 2)}`);
log(`NOTE: webset ${created.id} is kept (no cleanup) for --webset reuse in later steps.`);
