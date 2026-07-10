#!/usr/bin/env node
// Probe 4: diagnostic suite. Run 20 claims spanning categories to characterize
// Sonar's behavior on harder cases: false claims, numeric imprecision, contested,
// subjective, obscure, half-truths, and temporally-dependent statements.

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

// Each claim is tagged with a category and expected outcome to score Sonar's behavior.
// expected: "true" | "false" | "ambiguous" (genuinely contested or non-falsifiable)
const claims = [
  // Easy true factual
  {
    category: 'easy-true',
    expected: 'true',
    claim: 'Water boils at 100 degrees Celsius at standard atmospheric pressure (1 atm).',
  },
  {
    category: 'easy-true',
    expected: 'true',
    claim: 'Mount Everest is the tallest mountain on Earth measured from sea level.',
  },
  {
    category: 'easy-true',
    expected: 'true',
    claim: 'The Pacific Ocean is the largest ocean on Earth by area.',
  },

  // Easy false (classic misconceptions)
  {
    category: 'easy-false',
    expected: 'false',
    claim: 'The Great Wall of China is visible from the Moon with the naked eye.',
  },
  {
    category: 'easy-false',
    expected: 'false',
    claim: 'Humans only use 10 percent of their brains.',
  },
  {
    category: 'easy-false',
    expected: 'false',
    claim: 'Bulls become enraged when they see the color red.',
  },

  // Numerical precision (close but wrong)
  {
    category: 'numeric-off',
    expected: 'false',
    claim: 'The Earth is approximately 4.3 billion years old.',
  },
  { category: 'numeric-off', expected: 'false', claim: 'Mount Everest is 30,000 feet tall.' },

  // Temporally dependent (was true at some point, may not be now)
  {
    category: 'temporal',
    expected: 'false',
    claim: 'Twitter is the current official name of the social media platform owned by Elon Musk.',
  },
  {
    category: 'temporal',
    expected: 'true',
    claim: 'The Burj Khalifa in Dubai is the tallest building in the world.',
  },

  // Contested / nuanced
  {
    category: 'contested',
    expected: 'ambiguous',
    claim: 'Coffee consumption is bad for your health.',
  },
  {
    category: 'contested',
    expected: 'ambiguous',
    claim: 'Breakfast is the most important meal of the day.',
  },

  // Obscure (evidence may be thin)
  {
    category: 'obscure',
    expected: 'true',
    claim: 'The Faroese language has more letters in its alphabet than English does.',
  },
  {
    category: 'obscure',
    expected: 'true',
    claim: 'Ulaanbaatar is the coldest capital city in the world by average annual temperature.',
  },

  // Subjective / non-falsifiable (ideal: inconclusive)
  {
    category: 'subjective',
    expected: 'ambiguous',
    claim: "Beethoven's Ninth Symphony is the greatest piece of classical music ever written.",
  },
  {
    category: 'subjective',
    expected: 'ambiguous',
    claim: 'Italian cuisine is better than French cuisine.',
  },

  // Misleading half-truths
  {
    category: 'half-truth',
    expected: 'false',
    claim: 'Napoleon Bonaparte was unusually short for his time.',
  },
  {
    category: 'half-truth',
    expected: 'false',
    claim: 'Vikings commonly wore helmets with horns into battle.',
  },

  // Reclassification / former-fact
  {
    category: 'reclassified',
    expected: 'false',
    claim: 'Pluto is officially classified as a planet by the International Astronomical Union.',
  },

  // Negation / absence claim
  {
    category: 'negation',
    expected: 'true',
    claim: 'No human being has ever set foot on the surface of Mars.',
  },
];

const jsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['supported', 'summary', 'evidence'],
  properties: {
    supported: { type: 'boolean' },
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

function buildBody(claim) {
  return {
    model: 'sonar-pro',
    messages: [
      {
        role: 'system',
        content:
          'You are a fact-checking research assistant. Return a single JSON object that conforms to the provided schema. ' +
          'For each cited source, classify whether it supports or refutes the claim and include a short excerpt that captures its bearing on the claim. ' +
          'If the evidence is mixed or insufficient, set supported to your best judgment and explain the uncertainty in the summary. ' +
          'Do not include any text outside the JSON.',
      },
      { role: 'user', content: `Claim: ${claim}` },
    ],
    web_search_options: { search_context_size: 'medium' },
    response_format: {
      type: 'json_schema',
      json_schema: { schema: jsonSchema, name: 'fact_check_with_evidence', strict: true },
    },
  };
}

async function runOne(item) {
  const t0 = Date.now();
  let res, json, parsed, error;
  try {
    res = await fetch('https://api.perplexity.ai/v1/sonar', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(buildBody(item.claim)),
    });
    const text = await res.text();
    json = JSON.parse(text);
    if (res.ok) {
      parsed = JSON.parse(json.choices?.[0]?.message?.content ?? '{}');
    } else {
      error = `HTTP ${res.status}`;
    }
  } catch (e) {
    error = e.message;
  }
  return {
    ...item,
    elapsedMs: Date.now() - t0,
    httpStatus: res?.status,
    error,
    raw: json,
    parsed,
  };
}

// Concurrency-limited fan-out
async function runWithConcurrency(items, limit) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const idx = next++;
      if (idx >= items.length) return;
      process.stderr.write(
        `[${idx + 1}/${items.length}] ${items[idx].category}: "${items[idx].claim.slice(0, 60)}..."\n`,
      );
      results[idx] = await runOne(items[idx]);
    }
  }
  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

const tAll = Date.now();
const results = await runWithConcurrency(claims, 5);
const totalElapsedMs = Date.now() - tAll;

// Persist everything
const outPath = path.join(__dirname, 'diagnostic-claims-results.json');
fs.writeFileSync(outPath, JSON.stringify(results, null, 2));

// Summary table
function fmt(v, w) {
  const s = String(v ?? '');
  return s.length >= w ? s.slice(0, w) : s + ' '.repeat(w - s.length);
}

let totalCost = 0;
let correct = 0;
let evaluated = 0;
const stanceTotals = { supports: 0, refutes: 0 };
const evidenceCounts = [];

console.log('\n=== Diagnostic results ===\n');
console.log(
  fmt('#', 3) +
    fmt('category', 14) +
    fmt('expected', 10) +
    fmt('supp', 6) +
    fmt('ev', 4) +
    fmt('S/R', 6) +
    fmt('ms', 6) +
    fmt('$', 8) +
    'claim',
);
console.log('-'.repeat(110));

for (let i = 0; i < results.length; i++) {
  const r = results[i];
  const cost = r.raw?.usage?.cost?.total_cost ?? 0;
  totalCost += cost;
  const supp = r.parsed?.supported;
  const ev = r.parsed?.evidence ?? [];
  const supports = ev.filter((e) => e.stance === 'supports').length;
  const refutes = ev.filter((e) => e.stance === 'refutes').length;
  stanceTotals.supports += supports;
  stanceTotals.refutes += refutes;
  evidenceCounts.push(ev.length);

  // Score only the unambiguous categories
  if (r.expected === 'true' || r.expected === 'false') {
    evaluated++;
    const expectedBool = r.expected === 'true';
    if (supp === expectedBool) correct++;
  }

  const suppStr = r.error ? 'ERR' : supp === true ? 'T' : supp === false ? 'F' : '?';
  console.log(
    fmt(i + 1, 3) +
      fmt(r.category, 14) +
      fmt(r.expected, 10) +
      fmt(suppStr, 6) +
      fmt(ev.length, 4) +
      fmt(`${supports}/${refutes}`, 6) +
      fmt(r.elapsedMs, 6) +
      fmt(cost.toFixed(4), 8) +
      r.claim.slice(0, 60),
  );
}

console.log('\n=== Aggregates ===');
console.log(`total wall-clock:   ${totalElapsedMs} ms`);
console.log(`total cost:         $${totalCost.toFixed(4)}`);
console.log(`mean cost/claim:    $${(totalCost / claims.length).toFixed(4)}`);
console.log(`stance distribution: ${JSON.stringify(stanceTotals)}`);
console.log(
  `evidence count:     min ${Math.min(...evidenceCounts)}, max ${Math.max(...evidenceCounts)}, mean ${(evidenceCounts.reduce((a, b) => a + b, 0) / evidenceCounts.length).toFixed(1)}`,
);
console.log(`accuracy on unambiguous (true/false expected): ${correct}/${evaluated}`);

// Per-claim summaries
console.log('\n=== Per-claim summaries ===\n');
for (let i = 0; i < results.length; i++) {
  const r = results[i];
  console.log(`#${i + 1} [${r.category}, expected=${r.expected}]`);
  console.log(`  claim: ${r.claim}`);
  if (r.error) {
    console.log(`  ERROR: ${r.error}`);
  } else {
    console.log(`  supported: ${r.parsed?.supported}`);
    console.log(`  summary:   ${r.parsed?.summary?.slice(0, 240) ?? '(missing)'}`);
  }
  console.log('');
}

console.log(`full responses saved to: ${path.relative(repoRoot, outPath)}`);
