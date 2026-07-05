---
name: retro
description: End-of-session learning ritual — route this session's lessons into the environment layer that will actually execute them, and record the session's biggest surprises as retro-tagged commits. Use at session end (typically right before /handoff), or when the user asks to capture/operationalize what a session learned.
---

# Retro — the environment is the memory

Models are stateless; the project is the substrate that remembers. This ritual runs at
session end and pushes what the session learned into the **strongest layer that can
hold it**. Its output is committed to git — the ledger IS the git history
(`git log --grep '^retro'`), so there is no learnings file to rot.

## The layer cascade (route every lesson downward only as far as needed)

1. **Enforce** — git hooks (prek), CI, schemas, permission config. For lessons that
   must never depend on recall. Prefer making failures _impossible_ over _less likely_.
2. **Execute** — utilities, CLI subcommands, `scripts/`, `.claude/skills/` (keep skills
   thin wrappers over scripts where possible so non-Claude agents can run the substance).
3. **Assert** — tests. Any surprise about _behavior_ becomes a regression test.
4. **Document** — `AGENTS.md` (cross-agent truths), `specs/<topic>/` (design rationale,
   findings). Last resort, for what no stronger layer can hold. Docs degrade to
   suggestions; that's why they're the bottom.

Personal lessons (the user's preferences, Claude's own failure modes) do NOT belong in
the repo — evict them to auto-memory / the user's /distill flow instead.

## The ritual

### 1. Workflow inventory → operationalize on second use

List multi-step workflows executed manually this session. For each:

- If it (or a close variant) already appears in `workflows/retro-candidates.md` from a prior
  session → **promote it now** (layer 2: a script or skill), and delete its ledger line.
- If it's new → add one line to `workflows/retro-candidates.md`
  (`- <date> <workflow> — <what it did> (session: <topic>)`). Create the file if absent.
- Never operationalize on first use. A graveyard of single-use utilities costs
  attention — every dead tool dilutes discovery of live ones.

### 2. The surprise pass

Answer in writing (this text goes into the retro commit body):

- **Most surprising positive outcome** — and what environment change makes it
  _expected_ next time (usually: give the accident a name and a handle — a default, a
  frozen artifact, an invocable tool).
- **Most surprising negative outcome** — and what environment change makes it
  _impossible_ (preferred) or unlikely.

A session may honestly have no surprise clearing the bar for a change. The
consideration is mandatory; the change is not. **Deletion counts as a change** — if an
existing instruction/tool misled the session, the update is subtraction. A learning
system that only adds becomes sclerotic.

### 3. Commit with the ledger convention

Each retro change is its own commit, subject prefixed `retro:` (imperative, ≤72 chars),
body carrying the surprise that motivated it:

```
retro: add pre-push gate matching CI

Surprise(-): CI enforced check-format while the documented local gate
was only three commands; a PR went red on formatting.
```

If the consideration produced no change, still write the ledger entry:
`git commit --allow-empty -m "retro: no environment change"` with the surprise pass in
the body. The ledger must be complete even when the delta is zero.

If changes routed to layers 1-3, run the repo verification (the pre-push gate enforces
it anyway) before pushing.

### 4. Prune

Scan for one candidate to remove: a stale instruction, a dead skill, a ledger line
older than ~5 sessions that never recurred (delete it — the workflow didn't earn
promotion). Removal ships as a `retro:` commit like any other change.

### 5. Hand off

End by reporting: lessons routed (which layer each), candidates added/promoted,
prunes, and the retro commit shas. Then suggest /handoff if the session is ending —
retro captures what the _project_ learned; handoff captures where the _work_ stands.
