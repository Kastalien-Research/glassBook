// Build the stratified replay set for the S3 Exa spike from the three audited
// runs' report.json files. Pure local — no network, no production imports.
// Claim derivation mirrors validate.mts deriveClaims (claimId format included)
// so replayed verdicts join back to the originals by claimId.
//
//   node build-replay-set.mjs   # writes fixtures/replay-set.json
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const RUNS = [
  '7bpavoa9bq6jvv2buob2n8mgtk',
  'vq4pe5vsr5bsgkg3s0q1lct7to',
  '6ce0kokjqfg2oe0ekj0efjal98',
];
const RUNS_DIR = path.join(os.homedir(), '.srcbook', 'recruiter-runs');

function personContextOf(candidate) {
  const person = candidate.properties.person ?? {};
  return {
    name: candidate.name,
    url: candidate.url,
    position: person.position ?? null,
    company: person.company?.name ?? null,
    location: person.location ?? null,
  };
}

// Mirrors packages/glassbook/src/runbooks/recruiter/sections/validate.mts
function deriveClaims(candidate) {
  const claims = [];
  candidate.criteria.forEach((c, i) => {
    claims.push({
      candidateId: candidate.itemId,
      claimId: `crit-${i}-${candidate.itemId}`,
      text: `About ${candidate.name}: ${c.criterion}`,
      source: { kind: 'criterion', ref: c.criterion },
      websetsReferences: c.references.map((r) => r.url),
    });
  });
  for (const e of candidate.enrichments) {
    if (!e.values || e.values.length === 0) continue;
    claims.push({
      candidateId: candidate.itemId,
      claimId: `enr-${e.enrichmentId}-${candidate.itemId}`,
      text: `For ${candidate.name}, "${e.description}" is: ${e.values.join('; ')}.`,
      source: { kind: 'enrichment', ref: e.enrichmentId },
      websetsReferences: e.references.map((r) => r.url),
    });
  }
  return claims;
}

const entries = [];
for (const runId of RUNS) {
  const report = JSON.parse(fs.readFileSync(path.join(RUNS_DIR, runId, 'report.json'), 'utf8'));
  const sonarModel = runId.startsWith('7bp') ? 'sonar-pro' : 'sonar-reasoning-pro';
  for (const cr of [...report.candidates, ...report.dropped]) {
    const person = personContextOf(cr.candidate);
    const verdictById = new Map(cr.verdicts.map((v) => [v.claimId, v]));
    for (const claim of deriveClaims(cr.candidate)) {
      const v = verdictById.get(claim.claimId);
      if (!v || v.verdict === 'skipped') continue;
      entries.push({
        runId,
        sonarModel,
        claim,
        person,
        sonar: {
          verdict: v.verdict,
          summary: v.summary,
          evidenceUrls: v.evidence.map((e) => e.url),
        },
      });
    }
  }
}

// Stratify: ALL refuted; deterministic round-robin spread for the other strata
// across (run, source-kind) groups so no single run/kind dominates.
function roundRobin(pool, want) {
  const groups = new Map();
  for (const e of pool) {
    const key = `${e.runId}:${e.claim.source.kind}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  for (const g of groups.values()) g.sort((a, b) => a.claim.claimId.localeCompare(b.claim.claimId));
  const keys = [...groups.keys()].sort();
  const out = [];
  for (let round = 0; out.length < want; round++) {
    let took = false;
    for (const key of keys) {
      const g = groups.get(key);
      if (round < g.length && out.length < want) {
        out.push(g[round]);
        took = true;
      }
    }
    if (!took) break;
  }
  return out;
}

const refuted = entries.filter((e) => e.sonar.verdict === 'refuted');
const unverifiable = roundRobin(
  entries.filter((e) => e.sonar.verdict === 'unverifiable'),
  20,
);
const confirmed = roundRobin(
  entries.filter((e) => e.sonar.verdict === 'confirmed'),
  15,
);

const replaySet = {
  builtAt: new Date().toISOString(),
  strata: { refuted, unverifiable, confirmed },
};
fs.mkdirSync(new URL('./fixtures/', import.meta.url), { recursive: true });
fs.writeFileSync(
  new URL('./fixtures/replay-set.json', import.meta.url),
  JSON.stringify(replaySet, null, 2),
);

const count = (s) =>
  `${s.length} (${s.filter((e) => e.claim.source.kind === 'criterion').length} criterion)`;
console.log('total settled verdicts available:', entries.length);
console.log(
  'refuted:',
  count(refuted),
  '| unverifiable:',
  count(unverifiable),
  '| confirmed:',
  count(confirmed),
);
