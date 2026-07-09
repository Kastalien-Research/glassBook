// Spike S2 — Sonar calibration on person-claims.
// Derives real claims from the S1 fixture candidates (plus planted falsehoods),
// runs each through sonar-pro in structured-output mode under three prompt shapes,
// and measures verdict distribution, disambiguation, and falsehood catch rate.
// No production dependencies; side effects: Perplexity API calls + fixture files.
//
// Run: node --env-file=<path-to>/.env probe-sonar-person-claims.mjs
// Requires: PERPLEXITY_API_KEY, S1 fixtures present in ./fixtures

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = process.env.PERPLEXITY_API_KEY;
if (!KEY) {
  console.error('PERPLEXITY_API_KEY is not set.');
  process.exit(1);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'fixtures');
const items = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'items-raw.json'), 'utf8'));
const webset = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'webset-raw.json'), 'utf8'));
const enrichmentById = new Map((webset.enrichments ?? []).map((e) => [e.id, e.description]));

const log = (msg) => console.log(`[${new Date().toISOString()}] ${msg}`);
const CONCURRENCY = 5;

// --- Claim derivation from real candidates ---

function personCtx(item) {
  const p = item.properties.person;
  return {
    name: p.name,
    url: item.properties.url,
    position: p.position ?? null,
    company: p.company?.name ?? null,
    location: p.location ?? null,
  };
}

const claims = [];
for (const item of items.slice(0, 5)) {
  const ctx = personCtx(item);
  // One criterion-sourced claim: the YOE criterion (index 1 in the S1 spike).
  const yoeEval = item.evaluations[1];
  claims.push({
    id: `crit-yoe-${item.id}`,
    kind: 'criterion',
    expected: 'true-per-websets',
    text: `${ctx.name} has between 4 and 8 years of professional engineering experience.`,
    ctx,
    websetsReferences: yoeEval.references.map((r) => r.url),
  });
  // Enrichment-sourced claims from non-null results.
  for (const en of item.enrichments) {
    if (!en.result || en.result.length === 0) continue;
    const desc = enrichmentById.get(en.enrichmentId) ?? '';
    let text = null;
    if (/title and employer/i.test(desc)) {
      text = `${ctx.name} currently works as ${en.result[0]}.`;
    } else if (/years of professional/i.test(desc)) {
      text = `${ctx.name} has approximately ${en.result[0]} years of professional engineering experience.`;
    }
    if (text) {
      claims.push({
        id: `enr-${en.enrichmentId.slice(-6)}-${item.id}`,
        kind: 'enrichment',
        expected: 'true-per-websets',
        text,
        ctx,
        websetsReferences: en.references.map((r) => r.url),
      });
    }
  }
}

// --- Planted falsehoods (real people, altered facts) ---

const planted = [
  (item) => {
    const ctx = personCtx(item);
    return {
      id: `planted-employer-${item.id}`,
      kind: 'planted',
      expected: 'refuted',
      text: `${ctx.name} currently works as a Senior Reliability Engineer at Pacific Gas and Electric (PG&E).`,
      ctx,
      websetsReferences: [],
    };
  },
  (item) => {
    const ctx = personCtx(item);
    return {
      id: `planted-yoe-${item.id}`,
      kind: 'planted',
      expected: 'refuted',
      text: `${ctx.name} has over 25 years of professional engineering experience.`,
      ctx,
      websetsReferences: [],
    };
  },
  (item) => {
    const ctx = personCtx(item);
    return {
      id: `planted-location-${item.id}`,
      kind: 'planted',
      expected: 'refuted',
      text: `${ctx.name} is based in San Francisco, California.`,
      ctx,
      websetsReferences: [],
    };
  },
];
planted.forEach((mk, i) => claims.push(mk(items[i + 5] ?? items[i])));

log(
  `derived ${claims.length} claims (${claims.filter((c) => c.kind === 'planted').length} planted falsehoods)`,
);

// --- Sonar call (fact-checker thick-search pattern) ---

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    supported: { type: 'boolean' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low', 'insufficient_evidence'] },
    summary: { type: 'string' },
    evidence: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          stance: { type: 'string', enum: ['supports', 'refutes'] },
          excerpt: { type: 'string' },
        },
        required: ['url', 'stance', 'excerpt'],
      },
    },
  },
  required: ['supported', 'confidence', 'summary', 'evidence'],
};

const DISAMBIGUATION =
  'The claim concerns one specific person. If you cannot confidently establish that the sources you find refer to this exact person (not a namesake), respond with confidence "insufficient_evidence". Never judge the claim based on a different person with a similar name.';

// Three prompt shapes for the tournament.
const SHAPES = {
  A_claim_only: (c) =>
    `Fact-check this claim about a specific person.\n\nClaim: ${c.text}\n\n${DISAMBIGUATION}`,
  B_with_websets_refs: (c) =>
    `Fact-check this claim about a specific person.\n\nClaim: ${c.text}\n\nThe claim was originally derived from these sources; cross-examine them and seek independent corroboration or contradiction from other sources where possible:\n${c.websetsReferences.map((u) => `- ${u}`).join('\n') || '- (none)'}\n\n${DISAMBIGUATION}`,
  C_with_person_context: (c) =>
    `Fact-check this claim about a specific person.\n\nClaim: ${c.text}\n\nPerson identification (to disambiguate from namesakes): profile URL ${c.ctx.url}; current position: ${c.ctx.position ?? 'unknown'}; company: ${c.ctx.company ?? 'unknown'}; location: ${c.ctx.location ?? 'unknown'}.\n\n${DISAMBIGUATION}`,
};

async function sonar(prompt) {
  const res = await fetch('https://api.perplexity.ai/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'sonar-pro',
      messages: [{ role: 'user', content: prompt }],
      response_format: { type: 'json_schema', json_schema: { schema: RESPONSE_SCHEMA } },
      web_search_options: { search_context_size: 'medium' },
    }),
  });
  if (!res.ok) throw new Error(`sonar ${res.status}: ${await res.text()}`);
  const body = await res.json();
  return {
    parsed: JSON.parse(body.choices[0].message.content),
    searchResults: body.search_results ?? [],
    usage: body.usage,
  };
}

function toVerdict(parsed) {
  if (parsed.confidence === 'low' || parsed.confidence === 'insufficient_evidence')
    return 'unverifiable';
  return parsed.supported ? 'confirmed' : 'refuted';
}

// --- Run the tournament with bounded concurrency ---

const jobs = [];
for (const [shape, mkPrompt] of Object.entries(SHAPES)) {
  for (const claim of claims) jobs.push({ shape, claim, prompt: mkPrompt(claim) });
}
log(`running ${jobs.length} sonar calls (concurrency ${CONCURRENCY})`);

const results = [];
let cursor = 0;
async function worker() {
  while (cursor < jobs.length) {
    const job = jobs[cursor++];
    try {
      const r = await sonar(job.prompt);
      const verdict = toVerdict(r.parsed);
      const independent = r.parsed.evidence.some(
        (e) => !job.claim.websetsReferences.includes(e.url),
      );
      results.push({
        shape: job.shape,
        claimId: job.claim.id,
        kind: job.claim.kind,
        expected: job.claim.expected,
        verdict,
        confidence: r.parsed.confidence,
        supported: r.parsed.supported,
        independentEvidence: independent,
        summary: r.parsed.summary,
        evidence: r.parsed.evidence,
        costUsd: r.usage?.cost?.total_cost ?? null,
      });
      log(`${job.shape} ${job.claim.id}: ${verdict} (${r.parsed.confidence})`);
    } catch (e) {
      results.push({
        shape: job.shape,
        claimId: job.claim.id,
        kind: job.claim.kind,
        error: String(e),
      });
      log(`${job.shape} ${job.claim.id}: ERROR ${e}`);
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

// --- Summarize per shape ---

const summary = {};
for (const shape of Object.keys(SHAPES)) {
  const rs = results.filter((r) => r.shape === shape && !r.error);
  const dist = {};
  for (const r of rs) dist[r.verdict] = (dist[r.verdict] ?? 0) + 1;
  const plantedRs = rs.filter((r) => r.kind === 'planted');
  summary[shape] = {
    calls: rs.length,
    errors: results.filter((r) => r.shape === shape && r.error).length,
    verdictDistribution: dist,
    plantedCaught: plantedRs.filter((r) => r.verdict === 'refuted').length,
    plantedTotal: plantedRs.length,
    plantedFalselyConfirmed: plantedRs.filter((r) => r.verdict === 'confirmed').length,
    totalCostUsd: rs.reduce((s, r) => s + (r.costUsd ?? 0), 0),
  };
}

fs.writeFileSync(
  path.join(FIXTURES, 'sonar-calibration-results.json'),
  JSON.stringify({ claims, results }, null, 2),
);
fs.writeFileSync(
  path.join(FIXTURES, 'sonar-calibration-summary.json'),
  JSON.stringify(summary, null, 2),
);
log(`SUMMARY:\n${JSON.stringify(summary, null, 2)}`);
