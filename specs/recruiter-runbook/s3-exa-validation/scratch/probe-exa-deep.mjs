// Mechanism A probe: Exa Deep Search as the claim validator.
// One synchronous POST /search per claim with type deep|deep-reasoning,
// outputSchema for the verdict shape, systemPrompt carrying the S2-frozen
// validation framing (disambiguation, numeric tolerance, date anchor).
// Evidence URLs come from output.grounding (automatic; docs say do NOT put
// citation fields in outputSchema).
//
//   node --env-file=../../../../glassBook/.env probe-exa-deep.mjs --type deep-reasoning --limit 2
//   node --env-file=../../../../glassBook/.env probe-exa-deep.mjs --type deep
//
// Writes fixtures/deep-<type>-results.json (raw output + normalized verdicts).
import fs from 'node:fs';

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? dflt : args[i + 1];
};
const TYPE = flag('type', 'deep-reasoning');
const LIMIT = Number(flag('limit', 'Infinity'));
const API_KEY = process.env.EXA_API_KEY;
if (!API_KEY) throw new Error('EXA_API_KEY not set (use --env-file)');

const replay = JSON.parse(
  fs.readFileSync(new URL('./fixtures/replay-set.json', import.meta.url), 'utf8'),
);
const entries = [
  ...replay.strata.refuted,
  ...replay.strata.unverifiable,
  ...replay.strata.confirmed,
].slice(0, LIMIT);

// Mirrors perplexity.mts buildValidationPrompt framing, split query/systemPrompt
// per Exa docs (outputSchema = shape, systemPrompt = behavior).
function queryOf(entry) {
  const { claim, person } = entry;
  return [
    `Fact-check this claim about a specific person.`,
    `Claim: ${claim.text}`,
    `Person identification (to disambiguate from namesakes): profile URL ${person.url}; ` +
      `current position: ${person.position ?? 'unknown'}; company: ${person.company ?? 'unknown'}; ` +
      `location: ${person.location ?? 'unknown'}.`,
  ].join('\n');
}

const SYSTEM_PROMPT =
  'You are validating a factual claim about one specific person. ' +
  'If you cannot confidently establish that the sources refer to this exact person (not a namesake), ' +
  'set confidence to "insufficient_evidence". Never judge the claim based on a different person with a similar name. ' +
  'For numeric claims phrased as "approximately N", treat values within ±1 year (for durations) or ±20% ' +
  '(for other quantities) as satisfying the claim. ' +
  `Today's date is ${new Date().toISOString().slice(0, 10)}. Evaluate durations, years of experience, ` +
  'ages, and recency by computing against this date.';

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    supported: { type: 'boolean' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low', 'insufficient_evidence'] },
    summary: { type: 'string' },
  },
  required: ['supported', 'confidence', 'summary'],
};

function normalize(entry, content, grounding) {
  const verdict =
    content.confidence === 'low' || content.confidence === 'insufficient_evidence'
      ? 'unverifiable'
      : content.supported
        ? 'confirmed'
        : 'refuted';
  const evidenceUrls = [
    ...new Set((grounding ?? []).flatMap((g) => (g.citations ?? []).map((c) => c.url))),
  ];
  const independent = evidenceUrls.some((url) => !entry.claim.websetsReferences.includes(url));
  return { verdict, summary: content.summary, evidenceUrls, independent };
}

const results = [];
let spentUsd = 0;
for (const [i, entry] of entries.entries()) {
  const t0 = Date.now();
  let record = {
    claimId: entry.claim.claimId,
    stratum: entry.sonar.verdict,
    kind: entry.claim.source.kind,
  };
  try {
    const res = await fetch('https://api.exa.ai/search', {
      method: 'POST',
      headers: { 'x-api-key': API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: queryOf(entry),
        type: TYPE,
        systemPrompt: SYSTEM_PROMPT,
        outputSchema: OUTPUT_SCHEMA,
      }),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) throw new Error(`exa ${res.status}: ${(await res.text()).slice(0, 500)}`);
    const body = await res.json();
    const content =
      typeof body.output?.content === 'string'
        ? JSON.parse(body.output.content)
        : body.output?.content;
    const norm = content ? normalize(entry, content, body.output?.grounding) : null;
    const cost = body.costDollars?.total ?? null;
    if (cost) spentUsd += cost;
    record = {
      ...record,
      ok: true,
      schemaValid: content !== null && typeof content?.supported === 'boolean',
      latencyMs,
      costUsd: cost,
      exa: norm,
      sonar: entry.sonar.verdict,
      agrees: norm ? norm.verdict === entry.sonar.verdict : null,
      raw: { output: body.output, costDollars: body.costDollars, requestId: body.requestId },
    };
  } catch (e) {
    record = { ...record, ok: false, error: String(e).slice(0, 300), latencyMs: Date.now() - t0 };
  }
  results.push(record);
  console.log(
    `[${i + 1}/${entries.length}]`,
    record.claimId,
    record.ok
      ? `${record.exa?.verdict} (sonar: ${record.sonar}) ${record.latencyMs}ms $${record.costUsd}`
      : `FAILED ${record.error}`,
  );
}

fs.writeFileSync(
  new URL(`./fixtures/deep-${TYPE}-results.json`, import.meta.url),
  JSON.stringify({ type: TYPE, ranAt: new Date().toISOString(), spentUsd, results }, null, 2),
);
console.log(
  `done: ${results.filter((r) => r.ok).length}/${results.length} ok, spent ~$${spentUsd.toFixed(3)}`,
);
