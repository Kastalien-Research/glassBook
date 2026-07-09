# Repository Flattening — Implementation Plan

## Outcome

Make `/Users/b.c.nims/dev/kastalien-research/glassbook/glassBook` the single canonical
checkout of `https://github.com/Kastalien-Research/glassBook`, with the product tree that is
currently nested at `glassBook/glassBook/` promoted one level up.

The migration must preserve the outer repository's unique specs and authored artifacts without
overlaying stale product files, committing machine state, exposing secrets, or losing rollback.

## Verified starting state (2026-07-09)

- Live remote `main`: `40142a1511cb2d0e01b4fd2b07c052d4d82c3463`.
- Nested checkout `glassBook/glassBook`: clean tracked tree at `40142a1`, matching live remote
  `main`; this is the canonical product checkout.
- Outer checkout `glassBook`: `15f0f1c`, based on common ancestor `d62124b`, with four unique
  spec commits plus dirty and untracked work.
- The two directories are independent Git repositories. The nested checkout is not a package,
  submodule, symlink, or linked worktree.
- The outer tracked `srcbook/` deletions are not part of the migration. The canonical nested
  checkout contains the current `srcbook/` tree.
- No tracked nested file refers to the old absolute nested path. Five comments in outer S3 probe
  scripts refer to `../../../../glassBook/.env` and must become `../../../../.env` after the move.

## Operating rules

- Do not bulk-copy or `rsync` one repository over the other.
- Do not keep the stale outer product tree as the canonical source.
- Do not use `git stash -u`; it would sweep in the nested repo, caches, databases, and possibly
  local secret files.
- Do not inspect, compare, print, commit, or automatically merge `.env`, `.env.local`, or other
  credential-bearing configuration.
- Do not delete either repository or the rollback backup during the migration session.
- Perform authored-file imports as small commits on a feature branch.
- Require explicit approval for the filesystem renames and any later backup deletion.

## Artifact disposition

| Class                                                                                              | Default disposition                                                      |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Canonical tracked product tree (`packages/`, `srcbook/`, `workflows/`, root package files)         | Nested/current version wins                                              |
| Outer commits `f8f89aa`, `343da91`, `1f906a1`, `15f0f1c`                                           | Merge from an archive ref, preserving commit history                     |
| Modified `specs/recruiter-runbook/design.md`                                                       | Apply and commit separately after the history merge                      |
| `.glassbook/loop-library/**` and `scripts/glassbook_loop_lint.py`                                  | Import and verify                                                        |
| `specs/fact-checker/**`, recruiter addendum/scratch, `prompts/**`                                  | Import after privacy/content review                                      |
| `AGENTS.md`, `CLAUDE.md`, `.claude/**`                                                             | Reconcile deliberately; no last-writer-wins copy                         |
| `ai_docs/**`, `.agents/**`, `.codex/**`, `.mcp.json`                                               | `USER_INPUT_REQUIRED` before importing                                   |
| `.env`, `.env.local`, credential-bearing config                                                    | Keep isolated in backup; `USER_INPUT_REQUIRED` before any reconciliation |
| `glassbook-loop-factory-scaffold/**`                                                               | Keep in backup by default; installed loop library is the durable copy    |
| `node_modules/`, `.pnpm-store/`, `.turbo/`, `.DS_Store`, `.swarm/`, `.claude-flow/`, `ruvector.db` | Do not import; regenerate if needed                                      |

Scratch fixtures may contain real candidate/person data or API-derived content. They require a
privacy review before being added to canonical history even when they contain no credentials.

## Migration ladder

### Phase 1 — Freeze and inventory

1. Stop dev servers, watchers, and tools using either checkout.
2. Record, without reading secrets:
   - `pwd` and `git rev-parse --show-toplevel` for both repositories
   - branch, HEAD, remotes, worktrees, submodules, and `git status --short --branch`
   - live `refs/heads/main` from the canonical remote
   - the non-secret outer authored-file inventory
3. Create Git preservation bundles/refs for both repositories.
4. Confirm the outer directory can be retained as a timestamped sibling backup on the same
   filesystem.

**Gate:** both Git histories and the entire outer working tree have reversible preservation paths.

### Phase 2 — Reversible physical flatten

From `/Users/b.c.nims/dev/kastalien-research/glassbook`:

1. Rename the current outer directory to a timestamped sibling such as
   `glassBook-outer-backup-20260709T<time>`.
2. Move the backup's nested `glassBook/` checkout to the original
   `/Users/b.c.nims/dev/kastalien-research/glassbook/glassBook` path.
3. Do not copy files across the two trees and do not delete the backup.

This same-filesystem rename promotes the canonical checkout and its `.git` database together,
while retaining every outer dirty, untracked, local, and secret file for rollback.

**Gate:** at the intended root, `pwd` and `git rev-parse --show-toplevel` are identical, `HEAD` is
`40142a1`, `origin` is the Kastalien remote, and there is no nested `glassBook/.git`.

### Phase 3 — Preserve outer Git history

1. Create `codex/flatten-repository-layout` from canonical `40142a1`.
2. Add the timestamped outer backup as a temporary local remote and fetch all relevant refs,
   including outer `main` at `15f0f1c` and this plan branch.
3. Preserve an explicit archive ref for the outer tip.
4. Merge the four-commit outer spec history with `--no-ff` so the original commit IDs remain
   reachable.
5. Before committing the merge, verify the resulting tree changes are limited to the expected
   `specs/recruiter-runbook/**` additions. In particular, do not resurrect the deleted
   app-builder template or carry the outer `srcbook/` deletions.
6. If the merge shows unexpected tree changes, abort it and cherry-pick the four commits in order
   as the fallback.

**Gate:** all four outer commits are reachable, canonical product files remain at their
`40142a1` versions, and the diff contains only the expected spec history.

**Execution note (2026-07-09):** the user required live fixtures to stay out of repository
history. The outer commits were therefore cherry-picked selectively instead of merged. The S3
commit was recreated without `scratch/fixtures/**`; the original outer refs remain recoverable from
the 30-day filesystem backup and verified Git bundle, but temporary archive refs were removed from
the canonical repository so fixture history cannot be pushed accidentally.

### Phase 4 — Import current authored work

Import from the backup in separate, reviewable commits:

1. The uncommitted recruiter design delta.
2. Fact-checker specs and prompts.
3. Recruiter addendum and scratch artifacts approved by privacy review.
4. The populated Loop Library and `scripts/glassbook_loop_lint.py`.
5. Reconciled repository instructions/harness files that remain useful in the canonical repo.

Update the five S3 probe comments from `../../../../glassBook/.env` to `../../../../.env`.

Do not import generated state, caches, databases, dependency directories, the duplicate scaffold,
or ambiguous local tooling without an explicit decision.

**Gate:** each commit has one purpose; staged-file secret/PII review passes; no file depends on the
old nested path.

### Phase 5 — Reconcile local-only configuration

1. Choose the canonical `AGENTS.md`/`CLAUDE.md` content. Preserve the useful project-specific and
   Loop Library rules, but correct stale inner guidance that describes the product as having no UI.
2. Reconcile `.claude/**` by path and purpose, keeping canonical tracked skills and adding only
   reviewed commands/helpers.
3. Decide whether `ai_docs/**`, `.agents/**`, `.codex/**`, and `.mcp.json` belong in the repo,
   remain local, or stay only in the backup.
4. Decide which local credential configuration should be recreated at the final root. This must be
   a manual, non-printing operation; no secret file is committed.

**Gate:** repository instructions describe current product reality; local-only configuration is
intentional and ignored; secrets remain untracked and unexposed.

### Phase 6 — Verification

Run from the flattened root under Node 22:

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm lint
pnpm check-types
pnpm test
pnpm check-format
python scripts/glassbook_loop_lint.py \
  .glassbook/loop-library/loops \
  .glassbook/loop-library/meta
python -m py_compile scripts/glassbook_loop_lint.py
```

Also verify:

- `git fsck` succeeds.
- `git status --short --branch` contains only intentional state.
- `git rev-parse --show-toplevel` equals the intended root.
- `git remote -v` points to `Kastalien-Research/glassBook` for `origin`.
- Live remote `main` is still the expected base or any drift is reviewed before push.
- No nested `.git` directory or accidental `glassBook/glassBook` path remains.
- Approved content from the four outer commits, the recruiter/fact-checker specs, and the Loop
  Library are present.
- No tracked file contains the old absolute nested path or the obsolete relative probe path.
- No secret or unapproved private fixture is staged.
- A local app/notebook smoke starts from the flattened root and exercises the affected path.

**Gate:** all deterministic checks pass, or failures are documented and classified as
pre-existing, migration-caused, or environment-only. Do not call the migration complete on local
file inspection alone.

**Verification result (2026-07-09):** passed under Node `22.22.3` and pnpm `9.12.1`:

- frozen-lockfile install
- all seven build tasks
- all eleven lint tasks
- all six typecheck tasks
- 51 test files / 341 tests
- repository-wide Prettier check
- both Loop Library specs and Python byte-compilation
- `glassbook --help` and `glassbook recruit --help` smoke
- root/remote identity, no nested checkout, no reachable live fixtures, and no obsolete path
  references

Turbo required execution outside the filesystem sandbox for macOS TLS/keychain access, and its
child tasks required a temporary Corepack PATH shim so every process used the pinned pnpm version.
No repository workaround was added for either environment constraint.

### Phase 7 — Review and cleanup

1. Review the migration branch and open a PR against `Kastalien-Research/glassBook` if the rescued
   artifacts should become shared repository history.
2. Reopen editor/workspace and automation configuration at the flattened root.
3. Keep the timestamped outer backup until the branch/PR and post-move smoke are accepted.
4. Delete or archive the backup only after explicit user approval. Backup deletion is a separate,
   destructive task.

## Rollback

Before backup deletion, rollback is two renames:

1. Move the promoted canonical root to a temporary sibling.
2. Rename the timestamped outer backup back to `glassBook`.
3. Move the canonical checkout back under the restored outer directory if the original nested shape
   must be reproduced exactly.

Because the migration never overlays the two trees, rollback restores both repositories and the
outer dirty state without reconstructing individual files.

## Acceptance criteria

- [x] The intended root is the sole canonical Git checkout and matches the Kastalien remote shape.
- [x] No nested `glassBook/.git` remains.
- [x] Canonical product history through `40142a1` is intact.
- [x] Outer spec history and approved authored artifacts are preserved.
- [x] Stale outer product files and tracked `srcbook/` deletions are not carried forward.
- [x] Loop Library files and lint remain functional at the flattened root.
- [x] Secrets, caches, databases, and unapproved private fixtures are not committed.
- [x] Full build, lint, typecheck, test, format, loop lint, and local smoke results are recorded.
- [x] A complete rollback backup remains until explicit cleanup approval.

## Resolved implementation decisions

1. Canonical tracked surface: the live `Kastalien-Research/glassBook` repository. Inner
   `AGENTS.md`/`CLAUDE.md` remain local-only via `.git/info/exclude`; the outer harness was not
   imported.
2. Live recruiter/fact-checker fixtures: excluded from branch and reachable canonical history.
3. `ai_docs`, outer agent harnesses, MCP configuration, generated state, caches, and the duplicate
   scaffold: retained only in the backup, not imported.
4. Credential source: the inner checkout's `.env`, promoted in place without being read or
   committed. The outer credential files remain isolated in the backup.
5. Backup retention: keep
   `glassBook-outer-backup-20260709T151543-retain-until-20260808` through 2026-08-08. Deletion after
   that date still requires explicit approval.
