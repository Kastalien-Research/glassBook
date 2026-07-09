// Aggregate the probe fixtures into the spike metrics table (design.md §4).
// Pure local. Run after the probes:  node analyze-replay.mjs
import fs from 'node:fs';

const load = (name) => {
  try {
    return JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
  } catch {
    return null;
  }
};

const mechanisms = [
  { key: 'deep-reasoning', file: 'deep-deep-reasoning-results.json', costOf: (r) => r.costUsd },
  { key: 'deep', file: 'deep-deep-results.json', costOf: (r) => r.costUsd },
  { key: 'search+judge', file: 'search-judge-results.json', costOf: (r) => r.exaCostUsd },
  { key: 'contents-floor', file: 'contents-judge-results.json', costOf: () => null },
];

const pct = (n, d) => (d === 0 ? '—' : `${((100 * n) / d).toFixed(0)}%`);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

const rows = [];
const disagreements = [];
for (const mech of mechanisms) {
  const data = load(mech.file);
  if (!data) continue;
  const ok = data.results.filter((r) => r.ok);
  const byStratum = (s) => ok.filter((r) => r.stratum === s);

  const unv = byStratum('unverifiable');
  const settled = unv.filter((r) => r.exa.verdict !== 'unverifiable');
  const conf = byStratum('confirmed');
  const confAgree = conf.filter((r) => r.exa.verdict === 'confirmed');
  const ref = byStratum('refuted');
  const refAgree = ref.filter((r) => r.exa.verdict === 'refuted');

  const withEvidence = ok.filter((r) => r.exa.evidenceUrls !== undefined);
  const independent = withEvidence.filter((r) => r.exa.independent);

  rows.push({
    mechanism: mech.key,
    n: `${ok.length}/${data.results.length}`,
    'settle rate (unv)': `${pct(settled.length, unv.length)} (${settled.length}/${unv.length})`,
    'agree (confirmed)': `${pct(confAgree.length, conf.length)}`,
    'agree (refuted)': `${pct(refAgree.length, ref.length)} (${refAgree.length}/${ref.length})`,
    'independent evidence': withEvidence.length
      ? pct(independent.length, withEvidence.length)
      : 'n/a (own profile)',
    'median latency': `${median(ok.map((r) => r.latencyMs))}ms`,
    'cost/claim': (() => {
      const costs = ok.map(mech.costOf).filter((c) => c != null);
      return costs.length
        ? `$${(costs.reduce((a, b) => a + b, 0) / costs.length).toFixed(4)}`
        : 'see judge tokens';
    })(),
    'schema valid': pct(ok.filter((r) => r.schemaValid).length, ok.length),
  });

  for (const r of ok) {
    if (r.stratum !== 'unverifiable' && r.exa.verdict !== r.stratum) {
      disagreements.push({
        mechanism: mech.key,
        claimId: r.claimId,
        kind: r.kind,
        sonar: r.stratum,
        exa: r.exa.verdict,
        summary: (r.exa.summary ?? '').slice(0, 160),
      });
    }
  }
}

console.table(rows);
console.log('\nDisagreements on settled strata (adjudication queue):');
for (const d of disagreements) {
  console.log(
    `- [${d.mechanism}] ${d.claimId} (${d.kind}): sonar=${d.sonar} exa=${d.exa}\n    ${d.summary}`,
  );
}

// Settle-rate detail: which unverifiable claims each mechanism rescued, for
// cross-mechanism comparison in the findings doc.
const rescueMatrix = {};
for (const mech of mechanisms) {
  const data = load(mech.file);
  if (!data) continue;
  for (const r of data.results.filter((r) => r.ok && r.stratum === 'unverifiable')) {
    rescueMatrix[r.claimId] ??= { kind: r.kind };
    rescueMatrix[r.claimId][mech.key] = r.exa.verdict;
  }
}
console.log('\nUnverifiable-stratum rescue matrix:');
console.table(rescueMatrix);
