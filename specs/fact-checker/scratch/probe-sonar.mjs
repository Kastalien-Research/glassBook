#!/usr/bin/env node
// One-off probe of the Perplexity Sonar API.
// Verifies the docs match reality and captures a real response as a fixture.
// Not part of the production pipeline — lives under specs/.../scratch/ deliberately.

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

const body = {
  model: 'sonar-pro',
  messages: [
    {
      role: 'system',
      content:
        'You are a fact-checking research assistant. The user will submit a single factual claim. Search the web for sources that either support or refute the claim and explain what they say.',
    },
    { role: 'user', content: `Claim: ${claim}` },
  ],
  web_search_options: { search_context_size: 'medium' },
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

const outPath = path.join(__dirname, 'sonar-response-sample.json');
fs.writeFileSync(outPath, JSON.stringify(json, null, 2));

const choice = json.choices?.[0];
const messageContent = choice?.message?.content ?? '';
const searchResults = json.search_results ?? [];
const citations = json.citations ?? [];

console.log(`status:        HTTP ${res.status} (${elapsedMs} ms)`);
console.log(`model:         ${json.model}`);
console.log(`finish_reason: ${choice?.finish_reason}`);
console.log(`message len:   ${messageContent.length} chars`);
console.log(`search_results: ${searchResults.length}`);
console.log(`citations:      ${citations.length}`);
console.log(`usage:`);
console.log(JSON.stringify(json.usage, null, 2));

if (searchResults.length > 0) {
  console.log('--- first search_result ---');
  const first = searchResults[0];
  console.log(`title:   ${first.title}`);
  console.log(`url:     ${first.url}`);
  console.log(`source:  ${first.source}`);
  console.log(`date:    ${first.date ?? '(none)'}`);
  console.log(`snippet: ${(first.snippet ?? '').length} chars`);
  console.log(`preview: ${(first.snippet ?? '').slice(0, 240)}`);
}

console.log(`\nfull response saved to: ${path.relative(repoRoot, outPath)}`);
