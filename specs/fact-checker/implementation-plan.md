# Fact Checker — Implementation Plan

Companion document to `design.md`. The spec says **what** we're building; this document says **how** we build it without hallucinating Srcbook APIs or quietly expanding scope.

References:

- `design.md` — the contract
- `findings-diagnostic-20.md` — empirical basis (probes 1–5)
- `scratch/schemas-draft.ts` — Zod source of truth, to be promoted into `src/00-schemas.ts`
- `ai_docs/apis/perplexity-api-spec.json` — Sonar's authoritative surface
- Ruflo memory namespace `patterns` (keys: `glassbook-fact-checker-spec`, `perplexity-sonar-thick-search-pattern`, et al.)

---

## 1. Operating discipline

Two risks we're attacking with different tools:

### Hallucination — countermeasures

- **Re-read the source-of-truth file before each integration point.** Before calling `decodeDir`, Read `packages/api/srcmd.mts`. Before invoking `tsx()`, Read `packages/api/exec.mts`. Cheap, blocks the largest failure mode.
- **File:line citations on every existing-code claim.** If I can't cite the line, I'm hallucinating.
- **OpenAPI spec is the truth for Sonar fields.** Any field added to the Sonar request or expected on its response must be cross-referenceable to `ai_docs/apis/perplexity-api-spec.json`.
- **No renames or aliases.** Srcbook's `pathToCodeFile` stays `pathToCodeFile` in our code.

### Scope drift — countermeasures

- **The spec is the contract.** Anything implemented must map to an explicit decision in `design.md`. Adding capability requires a spec edit first, with the user's agreement.
- **Section 9 of `design.md` is a wall, not a suggestion.** Claim extraction, OpenAI Judge reintroduction, scorecard aggregation, weight heuristics, override-field expansion, abstraction layer over `SonarOverrides` — touching any of these requires explicit go-ahead.
- **No "while I'm here" refactors.** Adjacent issues get filed as observations, not fixed inline.
- **No speculative abstraction.** Hardwire the iteration-1 design. Refactor in iteration 2 with real signal.

---

## 2. Deterministic-check discipline (broader than TDD)

TDD is one tool in this category but not the whole category. The broader discipline:

> **Every claim about how the system should behave should be expressible as a check that either passes or fails — at design time, at build time, or at runtime.**

Categories of checks we'll use, by where they live:

| Category                        | Lives at                        | Example                                                                              |
| ------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------ |
| **Type / schema contract**      | Compile-time + parse-time (Zod) | `Verdict.score ∈ {-1, 0, 1, 2, 3}` enforced by `VerdictSchema`                       |
| **Invariant / assertion**       | Runtime, inside cells           | `inconclusive ⟺ verdict === "inconclusive" ⟺ score === -1` (Compose Verdict)         |
| **Cross-record join check**     | Runtime, inside cells           | Every `SonarEvidenceItem.url` exists in `SonarSearchResult.url`                      |
| **Structural filesystem check** | Post-run                        | Run dir contains exactly `input.json` + one `.out.json` per cell                     |
| **Unit test**                   | CI / local                      | Compose Verdict translation table maps `(high, true)` to `(score: 3, verdict: true)` |
| **Property-based test**         | CI / local                      | ∀ Sonar responses, Compose Verdict output satisfies the verdict invariant            |
| **Pipeline smoke test**         | CI / local                      | A known true claim produces `inconclusive: false`, `verdict: true`                   |
| **Static lint / type check**    | Pre-commit + CI                 | `tsc --noEmit` + `oxlint` pass                                                       |

The first column is _what kind of contract_; the second is _where it executes_. A given expectation may have checks at multiple layers — that's fine and additive, not redundant. A schema-level enforcement plus a unit-test enforcement plus a runtime assertion is _defence in depth_, not duplication.

This is broader than TDD in three ways:

1. **Not all checks are tests.** Some are runtime assertions, some are schema validators, some are filesystem invariants.
2. **Not all checks are written before code.** A Zod schema _is_ a check, written alongside the type definition, not before a "production" implementation.
3. **The unit is the contract, not the function.** TDD's natural unit is the function under test; ours is "any claim the spec makes about behavior."

When TDD-classical _does_ fit cleanly: the Compose Verdict translation table. Pure function, deterministic, table-driven. Write the test cases for each row of the table before writing the function; the function is done when the tests pass.

---

## 3. The nine-step ladder

Each step has the same shape:

- **Scope** — what this step produces.
- **Not in this step** — what it does NOT produce.
- **Source-of-truth reads** — which existing files to Read before writing.
- **"Did it work" check** — how we verify completion.
- **Deterministic checks** — placeholder to be co-authored after independent review. Specific schema-level / invariant / unit / smoke checks per step.

### Step 1 — Workspace fixture and environment baseline

**Scope:** Verify the existing Srcbook can already build, run a trivial single-cell notebook through its current browser-driven WS path, and that our Node 22 + tsx environment is intact.

**Not in this step:** Any new code. This is a "does the unmodified system work" check.

**Source-of-truth reads:** `srcbook/package.json`, `packages/api/package.json`, the project root `package.json`, an existing example like `packages/api/srcbook/examples/getting-started.src.md`.

**"Did it work" check:** `srcbook start` boots, the browser opens, the example notebook imports and executes one cell.

**Deterministic checks:** TBD.

---

### Step 2 — Smallest possible `srcbook run` subcommand

**Scope:** Add `srcbook run <path>` that resolves an exploded srcbook dir, walks `src/` cell files in document order, spawns each via the existing `tsx()` / `node()` helpers from `packages/api/exec.mts`, and forwards stdout/stderr to the parent process. Exits with the final cell's exit code.

**Not in this step:** `SRCBOOK_RUN_DIR`, sidecars, input.json handling, env-var passthrough beyond what already happens, error handling beyond non-zero exit propagation. Just the orchestration spine.

**Source-of-truth reads:** `srcbook/src/cli.mts`, `packages/api/exec.mts`, `packages/api/srcmd.mts`, `packages/api/server/ws.mts:120–220` (existing cellExec for reference shape).

**"Did it work" check:** A trivial two-cell notebook (cell 1 `console.log('hi')`, cell 2 `console.log('bye')`) executed via `srcbook run` prints `hi\nbye\n` to stdout in order, exit code 0.

**Deterministic checks:** TBD.

---

### Step 3 — `SRCBOOK_RUN_DIR` convention and sidecar plumbing

**Scope:** On invocation, create a per-run dir at `~/.srcbook/runs/<id>/<ISO-compact>-<8hex>/`, set `SRCBOOK_RUN_DIR=<that path>` on each spawned cell process. Document the convention that cells write their output as `${SRCBOOK_RUN_DIR}/<cell-stem>.out.json`. Provide a tiny shared helper module that a cell can import to do this Zod-validated.

**Not in this step:** Audit retention policy (the 90-day prune sweep). Validating sidecars against schemas that don't exist yet. CLI flag parsing for invoker overrides.

**Source-of-truth reads:** Same as step 2, plus `packages/api/constants.mts` for `SRCBOOK_DIR`-style conventions.

**"Did it work" check:** A test cell that writes a fixture object via the helper produces a Zod-validated JSON file at the expected path with the expected contents. Run dir name matches the documented format.

**Deterministic checks:** TBD.

---

### Step 4 — `00-schemas.ts` (the shared schemas cell)

**Scope:** Promote `scratch/schemas-draft.ts` into a real notebook cell at `src/00-schemas.ts`. Verify downstream cells can `import { VerdictSchema, ClaimSchema, ... } from './00-schemas.js'`.

**Not in this step:** Any cell logic beyond schemas. Any schema changes beyond what's already in the draft (the draft IS the locked iteration-1 surface).

**Source-of-truth reads:** `scratch/schemas-draft.ts` — confirm it still reflects design.md after our recent edits (notably the optional `weight` field).

**"Did it work" check:** A throwaway TS file in the same notebook can import every exported symbol from `00-schemas.ts` and `tsc --noEmit` passes. A Zod parse against a known-good sample input.json succeeds; against a malformed one fails as expected.

**Deterministic checks:** TBD.

---

### Step 5 — Ingest cell (`01-ingest.ts`)

**Scope:** Read `${SRCBOOK_RUN_DIR}/input.json`, Zod-parse as `Claim`, write the audit sidecar, export the typed `Claim`.

**Not in this step:** CLI argv-to-input.json plumbing in the `srcbook run` runner — that gets bolted on later or here, whichever is cleanest. Decide as a single discrete add. For now, the test path is to hand-write `input.json` to the run dir.

**Source-of-truth reads:** `scratch/sonar-response-sample.json` for inspiration on file shape only; `00-schemas.ts` for the actual contract.

**"Did it work" check:** Hand-written `input.json` containing `{ "text": "test claim" }` is read, parsed, sidecar written, exported. Tested in isolation by spawning the cell with `SRCBOOK_RUN_DIR` set and verifying the sidecar.

**Deterministic checks:** TBD.

---

### Step 6 — Search cell (`02-search.ts`)

**Highest-risk step.** Touches the live Sonar API. Strict discipline on field references against the OpenAPI spec.

**Scope:** Build the Sonar request body from the imported `Claim` (with `searchMode` override if present, defaults otherwise: `sonar-pro`, `web_search_options.search_context_size: "medium"`, `search_recency_filter: "year"`). POST to `https://api.perplexity.ai/v1/sonar`. Use `response_format.json_schema` derived from `SonarFactCheckResponseSchema` via `zod-to-json-schema`. Parse the response: validate the envelope with `SonarCompletionResponseSchema`, then `JSON.parse` `choices[0].message.content` and validate with `SonarFactCheckResponseSchema`. Write a sidecar containing the full Sonar request and response. Export the parsed `SonarFactCheckResponse` and `SonarSearchResult[]` for the next cell.

**Not in this step:** Retry logic beyond a single attempt. Rate-limit backoff (we have 500 req/min headroom, no concern at single-claim scale). Streaming. Async (`/v1/async/sonar`). Domain allowlists, recency overrides, model overrides — only `searchMode` is wired up.

**Source-of-truth reads:** `ai_docs/apis/perplexity-api-spec.json` (every field used must cross-reference), `00-schemas.ts`, our existing probe scripts (`scratch/probe-sonar-*.mjs`) as working examples of how the API behaves.

**"Did it work" check:** Run with the Eiffel Tower claim. Cell exits 0. Sidecar contains the full request/response. Exported `SonarFactCheckResponse` validates against the schema. Result matches the shape probe 3 produced.

**Deterministic checks:** TBD.

---

### Step 7 — Compose Verdict cell (`03-compose-verdict.ts`)

**Scope:** Pure-code transformation from `(claim, SonarFactCheckResponse, SonarSearchResult[], SonarCompletionResponse)` to `Verdict`. Apply the translation table from `design.md` Section 4. Apply the invariant. Join evidence URLs against search results for `title` and `snippet`. Assemble `Provenance` from the Sonar envelope. Preserve Sonar's evidence order. Write the sidecar. Export the `Verdict`.

**Not in this step:** Weight assignment (field stays omitted per iteration 1). Sorting evidence. Anything LLM-mediated.

**Source-of-truth reads:** `design.md` Section 4 (translation table + invariants), `00-schemas.ts`.

**"Did it work" check:** Given the probe 3 sample response as input fixture, produces a `Verdict` with the expected `(score: 3, verdict: true, inconclusive: false)` shape and 9 evidence items in the original order. Given a synthetic `confidence: "insufficient_evidence"` input, produces `(score: -1, verdict: "inconclusive", inconclusive: true)`. Given a synthetic `confidence: "low"` input, same.

**Deterministic checks:** TBD.

---

### Step 8 — Emit cell (`04-emit.ts`)

**Scope:** Serialize the imported `Verdict` to stdout as JSON. That's the whole job.

**Not in this step:** Pretty-printing variants. Stream output. Stderr formatting. Exit codes other than 0/non-0 from upstream cells.

**Source-of-truth reads:** `00-schemas.ts` (re-validate before emit — defence in depth).

**"Did it work" check:** Stdout contains a valid JSON object that parses and matches `VerdictSchema`. Nothing extraneous on stdout. Diagnostics (if any) on stderr.

**Deterministic checks:** TBD.

---

### Step 9 — End-to-end pipeline test

**Scope:** Glue everything together. Invoke `srcbook run` against the assembled notebook with a known claim. Compare the final stdout JSON to the verdict shape we observed in probe 3.

**Not in this step:** Test harness automation beyond the smallest viable script. Mutation testing. Coverage measurement. Any iteration-2 work.

**Source-of-truth reads:** All four cells, the runner CLI, the schemas.

**"Did it work" check:** End-to-end run on a known claim returns a `Verdict` with `(score: 3, verdict: true, inconclusive: false)` and the expected provenance metadata. Run on a subjective claim returns `inconclusive: true`. Pipeline cost matches probe baseline ($0.017 ± noise).

**Deterministic checks:** TBD.

---

## 4. Open questions surfaced during planning

Things we'll discover while building that don't fit the spec yet. Edit this list rather than leave them in chat scrollback.

### Surfaced during the deterministic-check independent review (2026-05-12)

1. **Schema gap: `search_recency_filter` is referenced by the plan but absent from `schemas-draft.ts`.** §3 Step 6 mandates `search_recency_filter: "year"` as the default, but `SonarRequestBodySchema` (lines 70–77 of `scratch/schemas-draft.ts`) does not include the field. Either the schema is incomplete or the plan intends to send the field outside the typed body. Must resolve before Step 4 promotes the draft into `src/00-schemas.ts`, otherwise Step 6's "request validates against the schema before POST" check will fail when the plan-mandated default is added. Likely resolution: extend `SonarRequestBodySchema` and `SonarWebSearchOptionsSchema` to admit the field.

2. **Endpoint path: `https://api.perplexity.ai/v1/sonar` vs. authoritative OpenAPI surface.** §3 Step 6 quotes that URL; needs cross-referencing against `ai_docs/apis/perplexity-api-spec.json` (the explicit truth-source per §1). Resolving in the plan is cheaper than discovering during Step 6 implementation.

3. **Step 2: behavior when a non-final cell exits non-zero.** The plan says the runner "exits with the final cell's exit code," but doesn't specify whether intermediate-cell failures (a) abort the run and propagate the failed cell's code, or (b) continue and let the final cell's code dominate. Option (a) is the natural pipeline semantics but is not currently stated. Pick one, then add the check.

4. **Step 3: sidecar collision behavior.** The shared helper writes `${SRCBOOK_RUN_DIR}/<cell-stem>.out.json`. Behavior when the target file already exists (overwrite, fail, suffix) is unspecified. Since run dirs are per-invocation and unique by Q14, intra-run collisions can only happen if a cell is re-spawned within the same run — currently not a designed flow, but worth pinning before it becomes a quiet bug.

5. **Step 7: `Evidence[i].weight` serialization.** Per Q8, the field is optional and unpopulated in iteration 1. `JSON.stringify` drops `undefined`, which gives the desired "field absent from output" behavior — but this depends on Compose Verdict not setting `weight: null`. Pin at implementation: omit the key entirely rather than emit `null`.

6. **Step 9: `total_cost` tolerance band.** The plan says cost should match the probe baseline "$0.017 ± noise" without quantifying noise. The Step-9 check needs a concrete `[low, high]` window. Suggested starting band: `[0.012, 0.025]`, refined after live runs. Decision needed before Step 9 lands.

7. **Step 9: live-API vs. recorded-fixture for the CI smoke test.** The "Did it work" check assumes a live Sonar call. CI cost and determinism argue for a recorded-fixture variant alongside a manually-triggered live path. Recommendation: keep live-API as a local/manual smoke; record a fixture (probe-3 response) for the CI path. Decide at Step 9.

8. **Step 5: argv-to-`input.json` plumbing landing point.** Explicitly deferred in §3 Step 5 ("decide as a single discrete add"). Until decided, every smoke test of the Ingest cell is hand-written input.json. Worth resolving before Step 9, because the end-to-end test will need a real invocation surface.

---

## 5. Boundary contract

The author of changes to this document (Claude in implementation mode) **does not modify scope without surfacing the change to the user first.** If a step grows, the growth gets documented and approved before code lands. If a step needs to split, the split gets documented and approved.

The "Deterministic checks" subsections per step are intentionally empty pending the independent-review round we agreed to. After review, those become the binding post-conditions for each step.

---

## 6. Hooks (Proposal)

This section proposes that the operating discipline of Section 1 — currently expressed as prose "when I do X, I will do Y" rules — be **enforced mechanically against sub-agents** via Claude Code hooks. The orchestrator (Claude in lead mode) is intentionally exempt from enforcement hooks; the orchestrator's only hook is a progression gate for spawning the next step's sub-agent.

This is a proposal. It does not modify any code, agent, or settings file. Per Section 5, nothing in this section is binding until reviewed and accepted.

References used throughout:

- Hooks guide: <https://code.claude.com/docs/en/hooks-guide>
- Hooks reference: <https://code.claude.com/docs/en/hooks>

### 6.1 Verifiable claims about Claude Code hooks

Each claim below is asserted as load-bearing for this proposal. If any turns out to be wrong, the design collapses on that point.

| #   | Claim                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Citation                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| C1  | Hooks are deterministic shell/HTTP/MCP/prompt/agent handlers that fire at specific lifecycle events and can block, modify, or annotate the action that triggered them.                                                                                                                                                                                                                                                                                             | hooks-guide §"Overview"                                                              |
| C2  | The `PreToolUse` event fires before any tool call, receives `tool_name`, `tool_input`, `tool_use_id`, and the session `transcript_path`, and can return a `permissionDecision` of `allow`, `deny`, `ask`, or `defer`.                                                                                                                                                                                                                                              | hooks ref §"PreToolUse"                                                              |
| C3  | The `Agent` tool — used to spawn sub-agents — is itself subject to `PreToolUse` matching; its `tool_input` includes `subagent_type` and `prompt`.                                                                                                                                                                                                                                                                                                                  | hooks ref §"Tool Input Schemas by Tool Type" → Agent                                 |
| C4  | Skill and agent frontmatter accept a `hooks:` block. Hooks declared there "run only while component is active; cleaned up when component finishes," and a frontmatter `Stop` hook is automatically rewritten to `SubagentStop` for sub-agents.                                                                                                                                                                                                                     | hooks ref §"Skill & Agent Frontmatter Hooks"                                         |
| C5  | `SubagentStart` and `SubagentStop` events exist, are matched by agent type name, and receive `subagent_type`, `agent_id`, and (for stop) `response`.                                                                                                                                                                                                                                                                                                               | hooks ref §"Hook Events Summary"                                                     |
| C6  | The hook receives the session `transcript_path` on stdin as part of the universal input fields. The transcript is a JSONL file containing the session's tool calls and their inputs.                                                                                                                                                                                                                                                                               | hooks ref §"Common Input Fields"                                                     |
| C7  | A `PreToolUse` hook that exits 0 with a JSON body containing `hookSpecificOutput.permissionDecision: "deny"` and `permissionDecisionReason: "..."` blocks the tool call and surfaces the reason to the calling agent. Exit code 2 also blocks, via stderr, but ignores any JSON output.                                                                                                                                                                            | hooks ref §"Exit Code Semantics" and §"PreToolUse Decision Control"                  |
| C8  | Hooks may also return `updatedInput` to silently rewrite the tool call before execution. This proposal recommends **against** using `updatedInput` for enforcement, on the grounds that silent rewrites violate the "no renames or aliases" and citation-traceability spirit of Section 1.                                                                                                                                                                         | hooks ref §"PreToolUse Decision Control"                                             |
| C9  | `additionalContext` returned by a hook (capped at 10,000 characters) is injected into the relevant context — alongside the tool result for tool-level hooks, or at the start of the conversation for `SubagentStart`.                                                                                                                                                                                                                                              | hooks ref §"Context Injection"                                                       |
| C10 | Settings-level hook configuration lives in `.claude/settings.json` (shareable, checked in) or `.claude/settings.local.json` (per-developer). Frontmatter hooks live in the agent's YAML. Resolution order is documented in the reference.                                                                                                                                                                                                                          | hooks ref §"Hook Locations & Scope" and §"Settings JSON Structure"                   |
| C11 | The Read tool exposes `offset` and `limit` parameters. **Empirical correction (2026-05-12):** the documented "2000 line" default is wrong. The real cap is a ~256 KB byte ceiling. Files at or below that size return their full content on a single default Read; files above it error with `File content (XKB) exceeds maximum allowed size (256KB). Use offset and limit parameters …` and force the caller to chunk explicitly. There is no silent truncation. | Read tool description (system surface) **contradicted by** Q4 experiment, 2026-05-12 |
| C12 | Settings-level hook configuration **hot-loads mid-session**. Adding `.claude/settings.local.json` while a session is running causes its hooks to fire on the very next matching tool call; no session restart needed.                                                                                                                                                                                                                                              | Q1/Q2/Q3 probe, 2026-05-12                                                           |
| C13 | Custom sub-agent definitions (markdown files in `.claude/agents/<dir>/<name>.md`) **do NOT hot-load mid-session.** A `subagent_type` introduced after session start is rejected with "Agent type 'X' not found." Every step's sub-agent definition must therefore exist at the moment the orchestrating session begins.                                                                                                                                            | Q1/Q2/Q3 probe, 2026-05-12                                                           |
| C14 | The hook input distinguishes orchestrator from sub-agent tool calls cleanly: for orchestrator calls, `agent_id` and `agent_type` are `null`; for sub-agent calls, both are populated (e.g. `agent_id: "a51a0f289b64e298e"`, `agent_type: "general-purpose"`). A hook can cheaply gate on `agent_type != null` to filter out orchestrator activity.                                                                                                                 | Q1/Q2/Q3 probe, 2026-05-12                                                           |
| C15 | The hook input's `transcript_path` always points to the **main session transcript**, even when the hook fires from inside a sub-agent's tool call. Sub-agents have their own per-agent transcript at `${transcript_path%.jsonl}/subagents/agent-${agent_id}.jsonl`. The sub-agent's tool calls appear only in its per-agent file, not in the main transcript. The main transcript only records that an `Agent` tool call was made.                                 | Q1/Q2/Q3 probe, 2026-05-12                                                           |
| C16 | The transcript JSONL schema (relevant subset): one event per line. Tool calls live in `assistant` events at `.message.content[]`, where entries with `type: "tool_use"` carry `.name` and `.input`. Each event has `.uuid`, `.parentUuid`, `.timestamp`, `.sessionId`, `.isSidechain`, and (for sub-agent events) `.agentId`. Sub-agent events have `isSidechain: true`. The Read tool's input is shaped `{file_path: <abs>, offset?: number, limit?: number}`.    | Q1/Q2/Q3 probe, 2026-05-12                                                           |

### 6.2 Proposed architecture

**Asymmetric enforcement.** The orchestrator is not constrained by content-inspection hooks. Each step has one named sub-agent (`step-2-cli-runner`, `step-6-search-cell`, …) whose YAML frontmatter declares the hooks that bind that role. Hooks in frontmatter are auto-scoped to the sub-agent's session (C4), so the orchestrator inherits none of them.

**Settings.json hooks are limited to two responsibilities:**

1. `PreToolUse` matched to `Agent` — the **ladder-progression gate**. Verifies that the step's predecessor has emitted its completion artifact (e.g. `state/step-<n-1>.done`) before allowing `Agent({ subagent_type: "step-<n>-..." })` to spawn.
2. `SubagentStop` matched to any of the step sub-agents — **observability**. Appends a structured record (step ID, agent ID, exit reason, hook-denial count, timestamps) to a run-local log file. No blocking.

**Per-step manifest** at `specs/fact-checker/step-manifests.json` declares, for each step ID:

- `allowedPaths`: paths the sub-agent may `Write` or `Edit`. Anything else is denied.
- `mustFullyRead`: paths the sub-agent must have **fully read** before any `Edit`, `Write`, or `Bash` call. (Definition in §6.4.)
- `forbiddenTokens`: regex patterns that, if present in proposed file content, deny the write. Encodes Section 1's "Section 9 is a wall" and "no renames or aliases" rules.
- `canonicalSymbols`: an explicit list of upstream Srcbook identifiers (`pathToCodeFile`, `decodeDir`, `tsx`, `node`, …) that must appear verbatim if used.
- `openApiContract` (search-cell step only): path to the OpenAPI spec whose field names define the allowable Sonar request/response surface.

The Section 1 rules map to manifest entries and a small set of generic hook scripts parameterized by step ID. One script per rule, not one script per (rule × step).

### 6.3 Mapping Section 1 rules to enforcement

| Rule from §1                                               | Mechanism                                                                                                  | Hook                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Re-read source-of-truth file before each integration point | Transcript-scan against `mustFullyRead` (§6.4)                                                             | `PreToolUse(Edit\|Write\|Bash)` in agent frontmatter          |
| File:line citations on every existing-code claim           | Not deterministically enforceable. Remains prompt-level.                                                   | —                                                             |
| OpenAPI spec is truth for Sonar fields                     | Diff scan; cross-reference identifiers against `openApiContract` field set                                 | `PreToolUse(Edit\|Write)` in `step-6-search-cell` frontmatter |
| No renames or aliases                                      | Forbidden-token regex against `canonicalSymbols` aliases                                                   | Same hook as above                                            |
| Spec is the contract / no "while I'm here" refactors       | `tool_input.file_path` ∉ `allowedPaths` ⇒ deny                                                             | `PreToolUse(Edit\|Write)` in agent frontmatter                |
| Section 9 is a wall                                        | `forbiddenTokens` regex against proposed content                                                           | Same hook as above                                            |
| No speculative abstraction                                 | Not deterministically enforceable. Could become a `prompt`-type `SubagentStop` judge in a later iteration. | —                                                             |

### 6.4 Enforcing "fully read"

This is the rule the previous review flagged as unenforceable. With the user's acceptance of the context cost — and the empirical results below — the enforcement is straightforward.

**Key correction (post-experiment).** Two findings reshape the original algorithm:

1. By C15, the hook input's `transcript_path` is the main session transcript — _not_ the sub-agent's own transcript. A naive "scan `transcript_path` for Reads of F" would see the orchestrator's prior Reads and let the sub-agent through without ever opening F. The hook must derive the effective transcript path from `agent_id`.
2. By C11, the Read cap is byte-based (~256 KB), not line-based. For source-of-truth files under 256 KB — which is almost all of them — "fully read" collapses to "one successful default Read appears in the sub-agent's transcript." The interval-union math is only needed for files above the byte cap.

**Definitions.**

- A required file `F` is **fully read in the sub-agent's session** iff every byte of `F` is covered by the union of successful `Read` calls of `F` recorded in the sub-agent's own transcript.
- The sub-agent's own transcript is derived from the hook input as:
  ```
  effective_transcript =
      agent_id  ?  "${transcript_path%.jsonl}/subagents/agent-${agent_id}.jsonl"
                :  transcript_path
  ```
  (When `agent_id` is `null`, the call is the orchestrator's; the gate skips, per the asymmetry of §6.2.)

**Algorithm**, executed by the hook on every `PreToolUse(Edit|Write|Bash)` whose `agent_type` is one of the step sub-agents:

1. Load the per-step manifest. For each path `F` in `mustFullyRead`:
2. Compute `byte_size(F)` and `total_lines(F)` by stat/wc on the file directly.
3. Derive `effective_transcript` from the rule above.
4. **Common case (`byte_size(F) ≤ 256000`):** scan `effective_transcript` for any event where `.message.content[].type == "tool_use" and .name == "Read" and .input.file_path == F` and the call succeeded (no error in the corresponding `tool_result`). If at least one such event exists with no `offset` and no `limit` (default Read), the check passes. Otherwise deny.
5. **Large-file case (`byte_size(F) > 256000`):** the sub-agent must have chunked. Scan the same events, but each one carries a specific `[offset, offset+limit-1]` window (or the byte ceiling clamped that range). Compute the line-interval union and assert it covers `[1, total_lines(F)]`. If not, deny with a message listing the still-uncovered line ranges.

**Notes:**

- The single source of truth for sub-agent activity is the per-agent transcript file. The main session transcript only records that an `Agent` tool call happened, not what the spawned agent did (C15).
- **Read-only tools** (`Read`, `Grep`, `Glob`) are deliberately excluded from the gate — the sub-agent must be free to explore. The gate fires only when the sub-agent attempts to modify state (`Edit`, `Write`, `Bash`).
- The "successful Read" predicate is important. A Read that errored (e.g. byte-cap rejection) does not put bytes in the sub-agent's context and must not satisfy the requirement. The transcript records the corresponding `tool_result`; the hook script checks that.

### 6.5 Ladder-progression gate

A single `PreToolUse(Agent)` hook in `.claude/settings.json` inspects `tool_input.subagent_type`. If the type matches the pattern `step-<n>-<name>` for n ≥ 2, the hook checks for a marker file `state/step-<n-1>.done` written by the previous step's terminal cell. Missing marker ⇒ deny.

This gate is the **only** hook the orchestrator sees, and it enforces ladder order, not content discipline. It is symmetric: the orchestrator can spawn any step's sub-agent at any time, provided the previous step has emitted its completion artifact.

The marker files are written by the sub-agents themselves as the last action of their notebook (a small `state/step-<n>.done` `Write` call inside `allowedPaths`).

### 6.6 Observability

A `SubagentStop` hook in `.claude/settings.json` matched to the step agent types appends a JSON record to `runs/<run-id>/hook-audit.jsonl` containing: `step_id`, `agent_id`, `subagent_type`, `stop_reason`, `started_at`, `ended_at`, and the count of `permissionDecision: "deny"` events the sub-agent received during its run (recoverable from the transcript by the hook). This is non-blocking and exists to give the user a single file to audit "did the discipline hold."

### 6.7 What this proposal does NOT enforce

- **Comprehension.** The "fully read" rule enforces contact with bytes, not understanding. The cost of hallucination drops sharply once the bytes hit the context window, but this is a probability shift, not a guarantee.
- **Citation discipline in prose.** The file:line citation rule (§1, hallucination countermeasures) is not mechanized. Sub-agents may still emit uncited prose; the orchestrator catches this in review.
- **Reasoning about novel abstractions.** The "no speculative abstraction" rule (§1, scope-drift countermeasures) cannot be reduced to a token list and remains a judgment call at review time.
- **Cross-step contamination through memory.** A sub-agent that loads memory from outside its session (e.g. via an MCP memory tool) can in principle reintroduce forbidden context. The proposal does not currently gate memory-tool calls. If this becomes a real concern, the same `PreToolUse` mechanism applies to `mcp__*` tool matchers.

### 6.8 Open questions and ambiguities

Items that **were** open and are now resolved have been promoted to claims in §6.1: the transcript JSONL schema (now C16), what `transcript_path` resolves to inside a sub-agent (now C15), the Read tool's default semantics (now C11, corrected against the docs). The list below contains only the remaining unresolved items.

1. **Frontmatter hook inheritance — UNVERIFIED.** It is unambiguous that frontmatter hooks scope to the active component (C4). The empirical probe of 2026-05-12 attempted to verify this but was blocked by C13: the probe sub-agents couldn't be loaded into the running session. The question — does a parent sub-agent's frontmatter hook fire for tool calls made by a child sub-agent it spawns? — remains untested. For the linear ladder this is moot. The cleanest resolution is a fresh session with the probe agents pre-defined; either we run that experiment before relying on inheritance, or we structure the design so it never depends on it.
2. **Bootstrap ordering for the ladder.** Per C13, every step sub-agent's definition file must exist at the moment the orchestrating session starts. This is a real workflow constraint: the orchestrator cannot author step N+1's sub-agent definition mid-run and then spawn it. Two design responses to choose between:
   (a) Author all step sub-agent definitions up-front, before the orchestrating session begins, and treat session startup as the boundary between "designing the ladder" and "running the ladder."
   (b) Accept that each new step requires a session restart, and design the orchestrator's flow around natural break points.
   Picking (a) needs an authoring helper; picking (b) needs explicit checkpoint conventions. This is a judgment call.
3. **Hook script language and dependencies.** The proposal assumes the scripts are small enough to be plain `bash` + `jq`. If the per-agent transcript scan turns out to be performance-sensitive (many `mustFullyRead` files, many tool calls), a small Node or Python script may be cleaner. Decide before writing the first script. This will only be answerable once the first step's hook fires against a realistic workload.
4. **Behavior under `disableAllHooks`.** Per the reference, settings-level `disableAllHooks: true` cannot disable managed-policy hooks, but it _can_ disable everything in `.claude/settings.json`. The empirical probe didn't test this flag. We need a policy: does the ladder still run with hooks off (yes by default, but without enforcement) or should the orchestrator refuse to spawn step sub-agents when the flag is set?
5. **Marker file race condition.** The ladder-progression gate (§6.5) reads `state/step-<n-1>.done`. Nothing in the proposal prevents the orchestrator from spawning step `n` immediately after the marker is written but before any verification of step `n-1`'s outputs. The marker is currently a presence check, not a correctness check. Whether to bind the marker to a deterministic-check result (e.g. the marker contains a hash of step outputs that the gate validates) is a design question, not an empirical one.

### 6.9 Empirical verification log

A single probe session on 2026-05-12 answered four of the original seven open questions and surfaced two unforeseen findings. Method, in brief:

- **Q4 (Read defaults):** generated a 3,000-line file and a 50,000-line file; called Read with default arguments on each. The smaller (~12 KB) returned in full; the larger (~282 KB) errored with an explicit byte-cap message. Result: C11 corrected.
- **Q1 + Q3 (transcript schema; scoping):** added a logging hook via `.claude/settings.local.json` (matching `PreToolUse:Read|Agent`, `SubagentStart`, `SubagentStop`), wrote `/tmp/probe/trace.txt` from each invocation with `{hook_event_name, session_id, tool_name, agent_id, agent_type, transcript_path}`. Spawned a `general-purpose` sub-agent that did one Read and stopped. Cross-referenced the trace with `~/.claude/projects/<project>/<session>.jsonl` and the per-agent transcript discovered at `<session>/subagents/agent-<id>.jsonl`. Results: C14, C15, C16.
- **Q2 (frontmatter inheritance):** wrote probe-parent (with frontmatter `PreToolUse` hook) and probe-child (no hooks) to `.claude/agents/probe/`. Attempted to spawn probe-parent via `Agent({ subagent_type: "probe-parent" })`. Rejected: "Agent type 'probe-parent' not found." Same result with and without an underscore prefix on the directory. Side finding: C13.
- **Cleanup:** all probe artifacts (`/tmp/probe`, `/tmp/q4-*`, `.claude/agents/probe/`, `.claude/settings.local.json`) moved to Trash. Committed config (`.claude/settings.json`) untouched.

Time cost: ~15 minutes of session time and one sub-agent spawn (~10 seconds wall clock, ~36k tokens). The findings reshape §6.4 materially; the alternative — writing the hook against the documented behavior — would have produced a hook that silently accepted the orchestrator's prior Reads as evidence the sub-agent had read its source-of-truth files.
