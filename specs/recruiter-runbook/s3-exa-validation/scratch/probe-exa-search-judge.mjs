// Mechanism B probe: Exa search + contents feeding a local LLM judge.
// One POST /search (with inline text contents) per claim, then one Anthropic
// call judging the claim against the retrieved pages. The judge output schema
// mirrors the Sonar response schema (stance-tagged evidence included, since
// unlike deep search there is no automatic grounding here).
//
//   node --env-file=../../../../glassBook/.env probe-exa-search-judge.mjs --limit 2
//   node --env-file=../../../../glassBook/.env probe-exa-search-judge.mjs
//
// Writes fixtures/search-judge-results.json.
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

async function exaSearch(entry) {
  const { claim, person } = entry;
  const res = await fetch('https://api.exa.ai/search', {
    method: 'POST',
    headers: { 'x-api-key': EXA_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      query: `${claim.text} (${person.name}${person.company ? `, ${person.company}` : ''})`,
      type: 'auto',
      numResults: 5,
      contents: { text: { maxCharacters: 2500 } },
    }),
  });
  if (!res.ok) throw new Error(`exa search ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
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
  },
};

async function judge(entry, searchResults) {
  const { claim, person } = entry;
  const docs = (searchResults.results ?? [])
    .map((r, i) => `[Source ${i + 1}] ${r.url}\nTitle: ${r.title ?? ''}\n${r.text ?? ''}`)
    .join('\n\n---\n\n');
  const prompt = [
    'Fact-check this claim about a specific person, using ONLY the retrieved sources below.',
    '',
    `Claim: ${claim.text}`,
    '',
    `Person identification (to disambiguate from namesakes): profile URL ${person.url}; ` +
      `current position: ${person.position ?? 'unknown'}; company: ${person.company ?? 'unknown'}; ` +
      `location: ${person.location ?? 'unknown'}.`,
    '',
    'If you cannot confidently establish that a source refers to this exact person (not a namesake), ' +
      'do not use it. If the sources are insufficient to judge, set confidence to "insufficient_evidence". ' +
      'For numeric claims phrased as "approximately N", treat values within ±1 year (durations) or ±20% ' +
      '(other quantities) as satisfying the claim. ' +
      `Today's date is ${new Date().toISOString().slice(0, 10)}.`,
    '',
    `Retrieved sources:\n\n${docs || '(no results)'}`,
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
      max_tokens: 1500,
      tools: [VERDICT_TOOL],
      tool_choice: { type: 'tool', name: 'verdict' },
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  const toolUse = body.content.find((b) => b.type === 'tool_use');
  return { parsed: toolUse?.input, usage: body.usage };
}

function normalize(entry, parsed) {
  const verdict =
    parsed.confidence === 'low' || parsed.confidence === 'insufficient_evidence'
      ? 'unverifiable'
      : parsed.supported
        ? 'confirmed'
        : 'refuted';
  const verdictStance = verdict === 'refuted' ? 'refutes' : 'supports';
  const independent = (parsed.evidence ?? []).some(
    (e) => e.stance === verdictStance && !entry.claim.websetsReferences.includes(e.url),
  );
  return {
    verdict,
    summary: parsed.summary,
    evidenceUrls: (parsed.evidence ?? []).map((e) => e.url),
    independent,
  };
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
    const search = await exaSearch(entry);
    const searchCost = search.costDollars?.total ?? null;
    if (searchCost) exaCostUsd += searchCost;
    const { parsed, usage } = await judge(entry, search);
    const latencyMs = Date.now() - t0;
    const norm = parsed ? normalize(entry, parsed) : null;
    record = {
      ...record,
      ok: true,
      schemaValid: typeof parsed?.supported === 'boolean',
      latencyMs,
      exaCostUsd: searchCost,
      judgeUsage: usage,
      exa: norm,
      sonar: entry.sonar.verdict,
      agrees: norm ? norm.verdict === entry.sonar.verdict : null,
      raw: { resultUrls: (search.results ?? []).map((r) => r.url), parsed },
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
  new URL('./fixtures/search-judge-results.json', import.meta.url),
  JSON.stringify(
    { judge: JUDGE_MODEL, ranAt: new Date().toISOString(), exaCostUsd, results },
    null,
    2,
  ),
);
console.log(
  `done: ${results.filter((r) => r.ok).length}/${results.length} ok, exa spend ~$${exaCostUsd.toFixed(3)}`,
);
