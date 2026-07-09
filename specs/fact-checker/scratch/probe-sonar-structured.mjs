#!/usr/bin/env node
// Probe 2: validate Sonar's structured-output mode with a minimal JSON schema.
// Goals:
//   1. Confirm `response_format` JSON-schema mode is honored.
//   2. Verify message.content parses as JSON matching the schema.
//   3. Confirm search_results[] and citations[] still come back alongside structured content.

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
  required: ['supported', 'summary'],
  properties: {
    supported: {
      type: 'boolean',
      description: 'Whether the claim is supported by the retrieved evidence.',
    },
    summary: {
      type: 'string',
      description: 'A 1-3 sentence summary of the fact-check verdict.',
    },
  },
};

const body = {
  model: 'sonar-pro',
  messages: [
    {
      role: 'system',
      content:
        'You are a fact-checking research assistant. Return a single JSON object that conforms to the provided schema. Do not include any text outside the JSON.',
    },
    { role: 'user', content: `Claim: ${claim}` },
  ],
  web_search_options: { search_context_size: 'medium' },
  response_format: {
    type: 'json_schema',
    json_schema: {
      schema: jsonSchema,
      name: 'fact_check_minimal',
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

const outPath = path.join(__dirname, 'sonar-structured-minimal-sample.json');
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

console.log('\n--- message.content (raw) ---');
console.log(messageContent);

console.log('\n--- parsed JSON ---');
let parsed;
try {
  parsed = JSON.parse(messageContent);
  console.log(JSON.stringify(parsed, null, 2));
} catch (e) {
  console.error(`PARSE FAILED: ${e.message}`);
  process.exit(1);
}

const hasSupported = typeof parsed.supported === 'boolean';
const hasSummary = typeof parsed.summary === 'string';
console.log(`\nschema validation:`);
console.log(`  supported (boolean): ${hasSupported ? 'OK' : 'FAIL'}`);
console.log(`  summary (string):    ${hasSummary ? 'OK' : 'FAIL'}`);

console.log(`\nfull response saved to: ${path.relative(repoRoot, outPath)}`);
