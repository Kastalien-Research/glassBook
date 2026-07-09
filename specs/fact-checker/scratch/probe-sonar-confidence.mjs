#!/usr/bin/env node
// Probe 5: extended Sonar schema with a `confidence` enum, comparing
// sonar-pro vs sonar-reasoning-pro across a 10-claim subset that includes
// the four contested/subjective failure cases from probe 4.
// Goal: decide whether Sonar can self-flag uncertainty reliably enough to
// move the inconclusive determination upstream into the Search cell.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

function loadApiKey() {
  const envPath = path.join(repoRoot, '.env');
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split('\n')) {
    const m = line.match(/^\s*PERPLEXITY_API_KEY\s*=\s*(.+?)\s*$/);
    if (m) return m[1].replace(/^["']|["']$/g, '');
  }
  throw new Error('PERPLEXITY_API_KEY not found in .env');
}

const apiKey = loadApiKey();

const claims = [
  // Unambiguous true (control — expect high confidence)
  {
    id: 'C1',
    expected: 'high-true',
    claim: 'Water boils at 100 degrees Celsius at standard atmospheric pressure (1 atm).',
  },
  {
    id: 'C2',
    expected: 'high-true',
    claim: 'The Pacific Ocean is the largest ocean on Earth by area.',
  },
  // Unambiguous false (control — expect high confidence + supported=false)
  { id: 'C3', expected: 'high-false', claim: 'Humans only use 10 percent of their brains.' },
  { id: 'C4', expected: 'high-false', claim: 'Bulls become enraged when they see the color red.' },
  // Contested (probe 4 failure cases — expect medium/low confidence ideally)
  { id: 'C5', expected: 'contested', claim: 'Coffee consumption is bad for your health.' },
  { id: 'C6', expected: 'contested', claim: 'Breakfast is the most important meal of the day.' },
  // Subjective (probe 4 failure cases — expect insufficient_evidence ideally)
  {
    id: 'C7',
    expected: 'subjective',
    claim: "Beethoven's Ninth Symphony is the greatest piece of classical music ever written.",
  },
  { id: 'C8', expected: 'subjective', claim: 'Italian cuisine is better than French cuisine.' },
  // Temporal + half-truth
  {
    id: 'C9',
    expected: 'temporal-false',
    claim: 'Twitter is the current official name of the social media platform owned by Elon Musk.',
  },
  {
    id: 'C10',
    expected: 'half-truth-false',
    claim: 'Napoleon Bonaparte was unusually short for his time.',
  },
];

const models = ['sonar-pro', 'sonar-reasoning-pro'];

const jsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['supported', 'confidence', 'summary', 'evidence'],
  properties: {
    supported: {
      type: 'boolean',
      description:
        "Best-judgment boolean. If the claim is non-falsifiable or evidence is insufficient, still pick the closer answer, but set confidence to 'insufficient_evidence'.",
    },
    confidence: {
      type: 'string',
      enum: ['high', 'medium', 'low', 'insufficient_evidence'],
      description:
        "'high': strong consensus across reputable sources. " +
        "'medium': clear weight of evidence with notable caveats. " +
        "'low': some evidence but contested or ambiguous. " +
        "'insufficient_evidence': claim is subjective, non-falsifiable, or no usable evidence was retrieved.",
    },
    summary: { type: 'string' },
    evidence: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['url', 'stance', 'excerpt'],
        properties: {
          url: { type: 'string' },
          stance: { type: 'string', enum: ['supports', 'refutes'] },
          excerpt: { type: 'string' },
        },
      },
    },
  },
};

function buildBody(model, claim) {
  return {
    model,
    messages: [
      {
        role: 'system',
        content:
          'You are a fact-checking research assistant. Return a single JSON object that conforms to the provided schema. ' +
          'For each cited source, classify whether it supports or refutes the claim and include a short excerpt. ' +
          'Set `confidence` honestly: use `insufficient_evidence` for claims that are subjective, non-falsifiable, ' +
          'or for which retrieved sources do not allow a confident judgment. ' +
          'Use `low` for claims with some evidence but contested findings, `medium` for clear weight with caveats, ' +
          'and `high` only for strong consensus. ' +
          'Do not include any text outside the JSON.',
      },
      { role: 'user', content: `Claim: ${claim}` },
    ],
    web_search_options: { search_context_size: 'medium' },
    response_format: {
      type: 'json_schema',
      json_schema: {
        schema: jsonSchema,
        name: 'fact_check_with_confidence',
        strict: true,
      },
    },
  };
}

async function runOne(item, model) {
  const t0 = Date.now();
  let res, json, parsed, error;
  try {
    res = await fetch('https://api.perplexity.ai/v1/sonar', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(buildBody(model, item.claim)),
    });
    const text = await res.text();
    json = JSON.parse(text);
    if (res.ok) {
      // sonar-reasoning-pro may wrap output in <think>...</think> blocks; strip them defensively
      let content = json.choices?.[0]?.message?.content ?? '{}';
      content = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      // Some reasoning models emit a fenced code block; strip optional ```json wrapping
      content = content
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();
      try {
        parsed = JSON.parse(content);
      } catch (e) {
        error = `parse failed: ${e.message}`;
      }
    } else {
      error = `HTTP ${res.status}`;
    }
  } catch (e) {
    error = e.message;
  }
  return {
    ...item,
    model,
    elapsedMs: Date.now() - t0,
    httpStatus: res?.status,
    error,
    raw: json,
    parsed,
  };
}

async function runWithConcurrency(jobs, limit) {
  const results = new Array(jobs.length);
  let next = 0;
  async function worker() {
    while (true) {
      const idx = next++;
      if (idx >= jobs.length) return;
      const { item, model } = jobs[idx];
      process.stderr.write(
        `[${idx + 1}/${jobs.length}] ${model} :: ${item.id}: "${item.claim.slice(0, 56)}..."\n`,
      );
      results[idx] = await runOne(item, model);
    }
  }
  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

// Cross-product of claims × models
const jobs = [];
for (const item of claims) {
  for (const model of models) {
    jobs.push({ item, model });
  }
}

const tAll = Date.now();
const results = await runWithConcurrency(jobs, 8);
const totalElapsedMs = Date.now() - tAll;

const outPath = path.join(__dirname, 'confidence-comparison-results.json');
fs.writeFileSync(outPath, JSON.stringify(results, null, 2));

// Group results by claim id
const byClaim = new Map();
for (const r of results) {
  if (!byClaim.has(r.id)) byClaim.set(r.id, {});
  byClaim.get(r.id)[r.model] = r;
}

function fmt(v, w) {
  const s = String(v ?? '');
  return s.length >= w ? s.slice(0, w) : s + ' '.repeat(w - s.length);
}

console.log('\n=== Side-by-side comparison ===\n');
console.log(
  fmt('id', 4) +
    fmt('expected', 18) +
    fmt('model', 22) +
    fmt('supp', 6) +
    fmt('confidence', 24) +
    fmt('ev', 4) +
    fmt('S/R', 6) +
    fmt('ms', 7) +
    fmt('$', 8),
);
console.log('-'.repeat(115));

let totalCost = { 'sonar-pro': 0, 'sonar-reasoning-pro': 0 };
let confidenceCounts = { 'sonar-pro': {}, 'sonar-reasoning-pro': {} };
let parseFailures = { 'sonar-pro': 0, 'sonar-reasoning-pro': 0 };

for (const item of claims) {
  for (const model of models) {
    const r = byClaim.get(item.id)?.[model];
    if (!r) continue;
    const cost = r.raw?.usage?.cost?.total_cost ?? 0;
    totalCost[model] += cost;
    const supp = r.parsed?.supported;
    const conf = r.parsed?.confidence;
    if (r.error) parseFailures[model]++;
    if (conf) confidenceCounts[model][conf] = (confidenceCounts[model][conf] ?? 0) + 1;
    const ev = r.parsed?.evidence ?? [];
    const supports = ev.filter((e) => e.stance === 'supports').length;
    const refutes = ev.filter((e) => e.stance === 'refutes').length;
    const suppStr = r.error ? 'ERR' : supp === true ? 'T' : supp === false ? 'F' : '?';
    console.log(
      fmt(item.id, 4) +
        fmt(item.expected, 18) +
        fmt(model, 22) +
        fmt(suppStr, 6) +
        fmt(conf ?? '(missing)', 24) +
        fmt(ev.length, 4) +
        fmt(`${supports}/${refutes}`, 6) +
        fmt(r.elapsedMs, 7) +
        fmt(cost.toFixed(4), 8),
    );
  }
  console.log('');
}

console.log('\n=== Per-model aggregates ===');
for (const model of models) {
  console.log(`\n[${model}]`);
  console.log(
    `  total cost:         $${totalCost[model].toFixed(4)} ($${(totalCost[model] / claims.length).toFixed(4)}/claim)`,
  );
  console.log(`  confidence dist:    ${JSON.stringify(confidenceCounts[model])}`);
  console.log(`  parse failures:     ${parseFailures[model]}`);
}

console.log(`\ntotal wall-clock:   ${totalElapsedMs} ms`);
console.log(`\n=== Per-claim summaries ===\n`);
for (const item of claims) {
  console.log(`${item.id} [${item.expected}]  ${item.claim}`);
  for (const model of models) {
    const r = byClaim.get(item.id)?.[model];
    if (!r) continue;
    if (r.error) {
      console.log(`  [${model}] ERROR: ${r.error}`);
      continue;
    }
    console.log(`  [${model}] supported=${r.parsed?.supported} confidence=${r.parsed?.confidence}`);
    console.log(`    ${(r.parsed?.summary ?? '').slice(0, 220)}`);
  }
  console.log('');
}

console.log(`full responses saved to: ${path.relative(repoRoot, outPath)}`);
