# Fact-checker — independent review of deterministic checks

You are picking up a glassBook fact-checker notebook after the design and planning phases are complete. No code has been written yet. Your task in this session is to do the **independent-review round on the deterministic-check placeholders** in the implementation plan — proposing specific, executable contracts for each of the nine build steps. The user will do their own independent review in parallel; you'll reconcile after both passes.

## Where we are

- **glassBook** is a fork of unmaintained Srcbook treating notebooks as a first-class agentic primitive. The fact-checker is the first concrete notebook.
- Scope is the **single-claim** slice. Claim extraction from multi-claim text is deferred to a later notebook.
- Design, empirical findings, schemas, and the 9-step implementation ladder are all written and resolved.
- Every open question is either Resolved or explicitly Still Open (with rationale). The spec is in a state where someone could start building without making judgment calls that haven't been deliberately documented.

## Read first, in order

1. `specs/fact-checker/design.md` — canonical spec (sections 1–9 with resolved/still-open question tracking). The contract.
2. `specs/fact-checker/implementation-plan.md` — the 9-step build ladder. **Section 2 ("Deterministic-check discipline — broader than TDD") is load-bearing for this session.** Section 3 has the nine steps, each with a `Deterministic checks: TBD` placeholder. Filling those is the job.
3. `specs/fact-checker/scratch/schemas-draft.ts` — hand-written Zod source of truth. To be promoted into `src/00-schemas.ts` in Step 4.
4. `specs/fact-checker/findings-diagnostic-20.md` — empirical findings from the 5 Sonar probes. Skim. The 100% URL-match observation and the `confidence: insufficient_evidence` semantics matter for some of the checks.
5. `.claude/commands/design-init.md` — the protocol this fact-checker exemplifies. Skim only if you want the operating framing.

For background on prior decisions and rationale, search ruflo memory namespace `patterns` with paraphrased queries. Key memory keys: `glassbook-fact-checker-spec`, `perplexity-sonar-thick-search-pattern`, `llm-structured-output-confidence-enum-trick`, `notebook-as-runbook-form-factor-thesis`, `srcbook-headless-run-architecture`.

The originating thoughtbox session is `381df670-5deb-4fab-bd2b-288161e3623b` if you want the full reasoning trace.

## Your task

For each of the nine steps in `implementation-plan.md` Section 3 (Workspace fixture, `srcbook run` spine, `SRCBOOK_RUN_DIR` plumbing, `00-schemas.ts`, Ingest, Search, Compose Verdict, Emit, end-to-end test), propose **deterministic checks** per the discipline in Section 2.

For each proposed check, name:

- **Contract being enforced** — what the check verifies (e.g. "every `Verdict.evidence[i].url` exists in `SonarSearchResult.url`").
- **Where it executes** — compile-time / parse-time (Zod) / runtime assertion / unit test / property-based test / smoke test / structural filesystem check / static lint.
- **Failure mode** — how the check fails loudly when violated (throw + message? exit code? schema rejection?).

Defence in depth is welcome (e.g. a schema validation AND a unit test AND a runtime assertion can all enforce the same invariant). Don't manufacture duplication for its own sake, but don't be stingy when the contract is load-bearing.

## Operating discipline

- **The spec is the contract.** Don't propose checks for behavior that isn't in `design.md` or `implementation-plan.md`. If you find yourself wanting to check something, find the spec line that justifies it, or surface the gap.
- **`design.md` Section 9 is an out-of-scope wall.** Don't propose checks for claim extraction, OpenAI Judge, weight assignment, or other deferred items.
- **Don't invent the schema.** `schemas-draft.ts` is the source of truth; Zod-level checks come from that file or its successor `00-schemas.ts`.
- **Don't edit `implementation-plan.md` directly yet.** Surface your proposals in your response for the user to review. They will do their own independent pass; you'll reconcile after.
- **For each step, ask:** what does the spec claim will be true after this step is done, and how would a future me verify it from cold without re-reading the conversation?

## Expected output

A structured proposal organized by step (1 through 9). For each step:

- A heading with the step name.
- A bulleted list of proposed checks. Each check entry has the three named fields (Contract / Where / Failure mode), tight.
- A short note at the end of the step's section flagging any **non-encodable claims** — spec assertions you can't translate into a check. Those go on the open-questions list rather than being invented.

Keep it factual. The output should be reviewable as a diff against the user's own independent pass.

## A small example, so the format is clear

> ### Step 3 — `SRCBOOK_RUN_DIR` convention and sidecar plumbing
>
> - **Run dir name format.** Contract: matches `^\d{4}-\d{2}-\d{2}T\d{6}-[0-9a-f]{8}$`. Where: structural filesystem check + a unit test on the name generator. Failure mode: throw with the offending string and the regex.
> - **`SRCBOOK_RUN_DIR` is set on every spawned cell.** Contract: each cell process can read a non-empty env var. Where: runtime assertion at the top of the shared helper; smoke test on the runner. Failure mode: helper throws `SRCBOOK_RUN_DIR is unset; cells must be spawned by srcbook run`.
> - **Sidecar Zod validation.** Contract: the helper validates each cell output against its declared schema before writing. Where: parse-time (Zod). Failure mode: helper throws with the Zod issue list.
>
> Non-encodable: the spec doesn't yet specify what to do if a sidecar already exists at the target path (overwrite vs. fail). Add to open questions.

That's the format. Apply it to all nine steps.
