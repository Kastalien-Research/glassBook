#!/usr/bin/env node
// Probe 3: test whether Sonar can produce per-evidence stance in structured output.
// Decides Q1 (Search vs. Extract Evidence split). If Sonar reliably emits stance
// per cited source, "thick search" (one Sonar call, no extra OpenAI extraction) is viable.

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
const claim = 'The Eiffel Tower is taller than the Statue of Liberty.';

const jsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['supported', 'summary', 'evidence'],
  properties: {
    supported: {
      type: 'boolean',
      description: 'Whether the claim is supported by the retrieved evidence overall.',
    },
    summary: {
      type: 'string',
      description: '1-3 sentence summary of the fact-check verdict.',
    },
    evidence: {
      type: 'array',
      description:
        'Per-source evidence items. Each item references one of the cited sources by URL and classifies its stance toward the claim.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['url', 'stance', 'excerpt'],
        properties: {
          url: {
            type: 'string',
            description: 'URL of the source. Must match a URL from the citations.',
          },
          stance: {
            type: 'string',
            enum: ['supports', 'refutes'],
            description: 'Whether this specific source supports or refutes the claim.',
          },
          excerpt: {
            type: 'string',
            description:
              'A short paraphrase or quote from this source explaining how it bears on the claim.',
          },
        },
      },
    },
  },
};

const body = {
  model: 'sonar-pro',
  messages: [
    {
      role: 'system',
      content:
        'You are a fact-checking research assistant. Return a single JSON object that conforms to the provided schema. For each cited source, classify whether it supports or refutes the claim, and include a short excerpt that captures its bearing on the claim. Do not include any text outside the JSON.',
    },
    { role: 'user', content: `Claim: ${claim}` },
  ],
  web_search_options: { search_context_size: 'medium' },
  response_format: {
    type: 'json_schema',
    json_schema: {
      schema: jsonSchema,
      name: 'fact_check_with_evidence',
      strict: true,
    },
  },
};

const t0 = Date.now();
const res = await fetch('https://api.perplexity.ai/v1/sonar', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  },
  body: JSON.stringify(body),
});
const elapsedMs = Date.now() - t0;
const text = await res.text();
let json;
try {
  json = JSON.parse(text);
} catch {
  console.error(`HTTP ${res.status} non-JSON response:\n${text}`);
  process.exit(1);
}

if (!res.ok) {
  console.error(`HTTP ${res.status} ${res.statusText}`);
  console.error(JSON.stringify(json, null, 2));
  process.exit(1);
}

const outPath = path.join(__dirname, 'sonar-structured-evidence-sample.json');
fs.writeFileSync(outPath, JSON.stringify(json, null, 2));

const choice = json.choices?.[0];
const messageContent = choice?.message?.content ?? '';
const searchResults = json.search_results ?? [];
const citations = json.citations ?? [];

console.log(`status:         HTTP ${res.status} (${elapsedMs} ms)`);
console.log(`model:          ${json.model}`);
console.log(`finish_reason:  ${choice?.finish_reason}`);
console.log(`message len:    ${messageContent.length} chars`);
console.log(`search_results: ${searchResults.length}`);
console.log(`citations:      ${citations.length}`);
console.log(`total_cost:     $${json.usage?.cost?.total_cost}`);

console.log('\n--- parsed JSON ---');
let parsed;
try {
  parsed = JSON.parse(messageContent);
  console.log(JSON.stringify(parsed, null, 2));
} catch (e) {
  console.error(`PARSE FAILED: ${e.message}`);
  process.exit(1);
}

console.log(`\n--- analysis ---`);
console.log(`supported (top-level): ${parsed.supported}`);
console.log(`evidence count:        ${parsed.evidence?.length ?? 0}`);
const citationSet = new Set(citations);
const urlOverlap = (parsed.evidence ?? []).filter((e) => citationSet.has(e.url)).length;
const urlMisses = (parsed.evidence ?? []).filter((e) => !citationSet.has(e.url));
console.log(`evidence URLs that match citations[]: ${urlOverlap}/${parsed.evidence?.length ?? 0}`);
if (urlMisses.length > 0) {
  console.log(`evidence URLs NOT in citations[]:`);
  for (const m of urlMisses) console.log(`  - ${m.url}`);
}
const stanceCounts = (parsed.evidence ?? []).reduce((acc, e) => {
  acc[e.stance] = (acc[e.stance] ?? 0) + 1;
  return acc;
}, {});
console.log(`stance distribution:   ${JSON.stringify(stanceCounts)}`);

console.log(`\nfull response saved to: ${path.relative(repoRoot, outPath)}`);
