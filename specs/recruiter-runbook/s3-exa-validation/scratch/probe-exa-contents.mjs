// Mechanism C probe (the floor): fetch ONLY the candidate's own profile URL via
// POST /contents (livecrawl preferred) and judge the claim against that text.
// By construction the evidence is the item's own Websets reference, so this can
// never produce an independent refutation — it measures (a) how much of the
// unverifiable mass is "the profile itself was enough" and (b) the Q1 evidence
// (enrichment corrections from profile-shaped sources).
//
//   node --env-file=../../../../glassBook/.env probe-exa-contents.mjs --limit 2
//
// Writes fixtures/contents-judge-results.json.
import fs from 'node:fs';

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? dflt : args[i + 1];
};
const LIMIT = Number(flag('limit', 'Infinity'));
const JUDGE_MODEL = flag('judge', 'claude-sonnet-5');
const EXA_KEY = process.env.EXA_API_KEY;
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
if (!EXA_KEY || !ANTHROPIC_KEY)
  throw new Error('EXA_API_KEY and ANTHROPIC_API_KEY required (use --env-file)');

const replay = JSON.parse(
  fs.readFileSync(new URL('./fixtures/replay-set.json', import.meta.url), 'utf8'),
);
const entries = [
  ...replay.strata.refuted,
  ...replay.strata.unverifiable,
  ...replay.strata.confirmed,
].slice(0, LIMIT);

// One contents fetch per unique profile URL (many claims share a candidate).
const profileCache = new Map();
async function profileText(url) {
  if (profileCache.has(url)) return profileCache.get(url);
  const res = await fetch('https://api.exa.ai/contents', {
    method: 'POST',
    headers: { 'x-api-key': EXA_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ urls: [url], text: { maxCharacters: 8000 }, livecrawl: 'preferred' }),
  });
  if (!res.ok) throw new Error(`exa contents ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  const entry = {
    text: body.results?.[0]?.text ?? '',
    costUsd: body.costDollars?.total ?? null,
    statuses: body.statuses ?? null,
  };
  profileCache.set(url, entry);
  return entry;
}

const VERDICT_TOOL = {
  name: 'verdict',
  description: 'Report the fact-check verdict for the claim.',
  input_schema: {
    type: 'object',
    properties: {
      supported: { type: 'boolean' },
      confidence: { type: 'string', enum: ['high', 'medium', 'low', 'insufficient_evidence'] },
      summary: { type: 'string' },
    },
    required: ['supported', 'confidence', 'summary'],
  },
};

async function judge(entry, profile) {
  const { claim, person } = entry;
  const prompt = [
    "Fact-check this claim using ONLY the person's profile text below.",
    '',
    `Claim: ${claim.text}`,
    '',
    `Profile URL: ${person.url}`,
    '',
    'If the profile text is insufficient to judge the claim, set confidence to "insufficient_evidence". ' +
      'For numeric claims phrased as "approximately N", treat values within ±1 year (durations) or ±20% ' +
      '(other quantities) as satisfying the claim. ' +
      `Today's date is ${new Date().toISOString().slice(0, 10)}.`,
    '',
    `Profile text:\n\n${profile.text || '(fetch returned no text)'}`,
  ].join('\n');

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': ANTHROPIC_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: JUDGE_MODEL,
      max_tokens: 1000,
      tools: [VERDICT_TOOL],
      tool_choice: { type: 'tool', name: 'verdict' },
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  return body.content.find((b) => b.type === 'tool_use')?.input;
}

const results = [];
let exaCostUsd = 0;
for (const [i, entry] of entries.entries()) {
  const t0 = Date.now();
  let record = {
    claimId: entry.claim.claimId,
    stratum: entry.sonar.verdict,
    kind: entry.claim.source.kind,
  };
  try {
    const profile = await profileText(entry.person.url);
    if (profile.costUsd && !profile.counted) {
      exaCostUsd += profile.costUsd;
      profile.counted = true;
    }
    const parsed = await judge(entry, profile);
    const latencyMs = Date.now() - t0;
    const verdict =
      parsed.confidence === 'low' || parsed.confidence === 'insufficient_evidence'
        ? 'unverifiable'
        : parsed.supported
          ? 'confirmed'
          : 'refuted';
    record = {
      ...record,
      ok: true,
      schemaValid: typeof parsed?.supported === 'boolean',
      latencyMs,
      profileFetched: profile.text.length > 0,
      exa: { verdict, summary: parsed.summary },
      sonar: entry.sonar.verdict,
      agrees: verdict === entry.sonar.verdict,
    };
  } catch (e) {
    record = { ...record, ok: false, error: String(e).slice(0, 300), latencyMs: Date.now() - t0 };
  }
  results.push(record);
  console.log(
    `[${i + 1}/${entries.length}]`,
    record.claimId,
    record.ok
      ? `${record.exa?.verdict} (sonar: ${record.sonar}) ${record.latencyMs}ms`
      : `FAILED ${record.error}`,
  );
}

fs.writeFileSync(
  new URL('./fixtures/contents-judge-results.json', import.meta.url),
  JSON.stringify(
    { judge: JUDGE_MODEL, ranAt: new Date().toISOString(), exaCostUsd, results },
    null,
    2,
  ),
);
console.log(
  `done: ${results.filter((r) => r.ok).length}/${results.length} ok, exa spend ~$${exaCostUsd.toFixed(3)}`,
);
