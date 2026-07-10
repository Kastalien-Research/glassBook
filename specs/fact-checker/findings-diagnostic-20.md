# Diagnostic findings — 20-claim Sonar probe

Empirical characterization of `sonar-pro` (Perplexity) on a structured-output fact-check schema, across 20 claims spanning easy true/false, numeric-off, temporal, contested, obscure, subjective, half-truth, reclassified, and negation categories.

Raw responses: `specs/fact-checker/scratch/diagnostic-claims-results.json`.
Probe script: `specs/fact-checker/scratch/probe-sonar-diagnostic.mjs`.
Schema used: `{ supported: boolean, summary: string, evidence: [{ url, stance: "supports" | "refutes", excerpt }] }`.

## Headline metrics

| Metric                            | Value                         |
| --------------------------------- | ----------------------------- |
| Accuracy on unambiguous claims    | **16/16 (100%)**              |
| Stance distribution               | 58 supports / 57 refutes      |
| Evidence per claim                | min 4, max 8, mean 5.8        |
| Mean cost / claim                 | $0.0176                       |
| Total cost (20 claims)            | $0.3529                       |
| Total wall-clock at concurrency 5 | 22.5 s (mean ~5.6 s per call) |
| HTTP errors / schema failures     | 0 / 20                        |

## What worked well

- **Misconceptions correctly refuted.** Great Wall from space, 10% brain, bulls/red — all flipped with summaries citing neuroscience or physics.
- **Numeric precision.** Both "Earth is 4.3 billion years old" (actual ~4.54) and "Everest is 30,000 ft" (actual 29,032) were correctly refuted.
- **Temporal awareness.** Twitter → X rebrand (2023) correctly identified as making the claim false in May 2026. Model dates its own knowledge.
- **Half-truths.** Napoleon's height and Viking horned helmets — both classic confounders — were correctly refuted with archaeological/historical context.
- **Reclassification.** Pluto's 2006 IAU demotion correctly handled.
- **Obscure facts.** Faroese alphabet (29 letters > 26 English) and Ulaanbaatar as coldest capital — both confirmed with cited evidence.
- **Stance fidelity.** When the verdict is `false`, evidence stances are predominantly `refutes` (e.g., 0/5, 0/6, 0/7). When `true`, predominantly `supports`. The model is internally consistent.

## What didn't work — the inconclusive gap

**All four contested/subjective claims returned `supported: false`** despite the model's own summary acknowledging the uncertainty:

| #   | Claim                                                           | supported | Summary signal                                                                                                |
| --- | --------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------- |
| 11  | "Coffee is bad for your health"                                 | false     | "not supported by the scientific evidence" — actually a _refutation_ dressed as ambiguity                     |
| 12  | "Breakfast is the most important meal"                          | false     | "not strongly supported by evidence" — Sonar treated weak support as refutation                               |
| 15  | "Beethoven's 9th is the greatest piece of classical music ever" | false     | "celebrated, influential, and greatest symphon[y]" but no source claimed "ever" — strict reading              |
| 16  | "Italian cuisine is better than French"                         | false     | "subjective and not objectively verifiable" — model explicitly named the problem and still committed to false |

Two distinct behaviors are mixed here:

- For #11 and #12, the model is _making a real call_ — interpreting "coffee is bad" as a strong claim that the moderate-consumption literature refutes. That's defensible.
- For #15 and #16, the model committed to false on claims it explicitly identified as subjective. **The schema gave it no way to express "this isn't the kind of claim that resolves to true or false."**

This is the load-bearing finding: **Sonar's structured-output schema needs an explicit channel for inconclusive / non-falsifiable / insufficient-evidence**, or that determination has to happen downstream in the Judge cell.

## Implications for Q1 (Search vs. Extract Evidence split)

This data strengthens the case for **Option B (thin search + Judge owns inconclusive call)**:

- Sonar's prose summaries reliably contain uncertainty cues ("subjective and not objectively verifiable", "not strongly supported", "mixed evidence"). A Judge cell (OpenAI, structured-output) can read the summary and evidence pattern and decide whether to flip to `inconclusive: true`.
- Sonar by itself, given a boolean schema, will always commit. We need a layer above it that can refuse to commit.

The alternative is to extend the Sonar schema itself with an `inconclusive`/`confidence` field. That's worth testing as a probe 5 if you want to see whether Sonar can self-flag its uncertainty.

## Implications for the Verdict schema (Section 4 of design.md)

The schema as written handles this correctly — `inconclusive: true` with `verdict: "inconclusive"` and `score: -1` is exactly the bucket #15 and #16 belong in. What needs to be designed is the _transition_ from Sonar's two-state output to our three-state verdict. That work lives in the Judge cell.

## Cost & latency notes

- ~$0.018 per claim with `search_context_size: "medium"`. ~$18 per 1000 claims for the search step alone. Adding an OpenAI Judge call will add a few cents per claim.
- ~5 s mean latency, with concurrency-of-5 fan-out staying comfortable. Sync mode is fine for this workload.
- `search_context_size: "low"` is worth testing as a cost-reducer once we have a stable pipeline.

## Open questions raised by this diagnostic

1. ~~**Should Sonar's schema expose uncertainty directly?**~~ **Answered by probe 5 (below)** — yes, and reliably.
2. **What heuristics should Judge use to flip to inconclusive?** Resolved by probe 5: trust Sonar's `confidence === "insufficient_evidence"` as the inconclusive signal.
3. **The Burj Khalifa case (#10) is a temporal near-miss.** The model committed to `supported: true` because no search result indicated a successor exists. For high-stakes temporal claims, should the pipeline force a freshness filter (`search_recency_filter: "year"`) or require multiple corroborating recent sources?

---

# Probe 5 — confidence field + model comparison

Same 10-claim subset run against both `sonar-pro` and `sonar-reasoning-pro` with an extended schema that adds a `confidence: "high" | "medium" | "low" | "insufficient_evidence"` enum.

Raw responses: `specs/fact-checker/scratch/confidence-comparison-results.json`.
Probe script: `specs/fact-checker/scratch/probe-sonar-confidence.mjs`.

## Headline findings

- **The `confidence` enum works.** Both models honored the schema with zero parse failures across 20 calls.
- **Both models produced identical confidence distributions:** `{ high: 7, medium: 1, insufficient_evidence: 2 }`.
- **Subjective claims correctly received `insufficient_evidence`** from both models (C7 Beethoven, C8 Italian-vs-French).
- **`supported` is unreliable when `confidence === "insufficient_evidence"`.** sonar-pro defaulted to `false` on both subjective claims; sonar-reasoning-pro defaulted to `true`. Both models disagreed in opposite directions on the same claims.

## Model comparison

| Metric                                     | sonar-pro             | sonar-reasoning-pro                         |
| ------------------------------------------ | --------------------- | ------------------------------------------- |
| Mean cost / claim                          | **$0.0169**           | $0.0186 (+10%)                              |
| Latency range                              | 4–8 s                 | 11–26 s (~2–3× slower)                      |
| Schema compliance                          | 100%                  | 100% (needs `<think>` stripping)            |
| Confidence distribution                    | high:7 / med:1 / IE:2 | high:7 / med:1 / IE:2 (identical)           |
| `supported` agreement on unambiguous       | 100%                  | 100%                                        |
| `supported` on insufficient_evidence cases | `false` (consistent)  | `true` (consistent)                         |
| Quality of summaries                       | strong                | slightly more verbose, comparable substance |

**Verdict: use `sonar-pro` by default.** The reasoning variant pays 10% more and 2-3× latency for no observable quality gain on this task. The schema-compliance overhead of stripping `<think>` blocks is annoying. Keep `sonar-reasoning-pro` as a fallback if specific high-difficulty claim classes show poor accuracy.

## The load-bearing insight

> **`confidence === "insufficient_evidence"` is the inconclusive signal we needed; `supported` carries no useful signal in that case.**

Translation rule for the downstream consumer:

```ts
if (sonar.confidence === "insufficient_evidence") {
  return { inconclusive: true, verdict: "inconclusive", score: -1, ... };
} else {
  return { inconclusive: false, verdict: sonar.supported, score: bucket(sonar), ... };
}
```

That's mostly mechanical. The implication for Q1 is significant — see below.

## What this means for Q1 (Search vs. Extract Evidence split)

Both options shrink:

**Option A (thick search) now looks much more attractive.** Sonar with the extended schema gives us:

- `supported` boolean (reliable when confidence != insufficient_evidence)
- `confidence` enum (reliable across the board)
- `evidence[]` with `url`, `stance`, `excerpt` (validated 100% URL overlap with citations in probe 3)
- Plus side-channel `search_results[]` for additional context if needed

What's left for downstream cells is:

- Mechanical translation of `(supported, confidence)` → `(verdict, score, inconclusive)`
- Per-evidence weight assignment (Sonar doesn't produce weights)
- Joining Sonar's evidence excerpts to `search_results[]` to populate full `title` and `snippet` fields

Most of this is pure code. The only place where a `gpt-5.4-mini` Judge call adds value is **(a) per-evidence weight assignment if we want learned weights** or **(b) a sanity-check pass that catches Sonar hallucinations** — but the latter is fundamentally redundant if we trust Sonar's structured output, and probe 5 showed no hallucinations across 20 calls.

**Option B (thin search + LLM judge)** still has a defensible audit story but requires us to throw away the `confidence` signal Sonar produces natively. That seems wasteful given how well it worked.

## Disagreements between probe 4 taxonomy and probe 5 confidence

The probe 4 taxonomy labeled C5 (Coffee) and C6 (Breakfast) as "contested." Sonar in probe 5 said:

- C5 Coffee: `confidence: "high"`, `supported: false` — i.e., not contested, the science actually refutes the claim
- C6 Breakfast: `confidence: "medium"`, `supported: false` — partially contested

These are reasonable distinctions Sonar is making and our taxonomy missed. The diagnostic taxonomy is _our_ projection; Sonar's confidence field is _its_ assessment. When they disagree, Sonar's judgment is sometimes more accurate. Worth noting that the `confidence` field doesn't track a fixed external standard — it tracks the retrieved evidence as Sonar reads it.

## Cost & latency at glassBook scale

- sonar-pro at `medium` context: ~$0.017/claim, ~5s.
- 1000 claims = ~$17 of search cost.
- If thick search is adopted with no OpenAI Judge, that's the total cost. With an OpenAI Judge call, add a few cents per claim depending on prompt size.
