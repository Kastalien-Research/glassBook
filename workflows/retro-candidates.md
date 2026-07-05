# Retro candidates — workflows awaiting a second use

One line per manually-executed workflow. Promoted to a script/skill on second
occurrence (see `.claude/skills/retro/SKILL.md`); pruned if stale after ~5 sessions.

- 2026-07-05 live recruit smoke — job-spec params file + `--webset` adoption of the
  kept S1 webset + artifact inspection (report.json/candidates.csv totals); cheap
  (<$1) end-to-end reality check before releases (session: recruiter surfaces)
- 2026-07-05 parallel worktree agent fan-out — two agents building independent
  packages against shared contracts, merged + seam-fixed by the lead; includes the
  post-merge worktree/branch cleanup that prevents prettier/indexer fallout
  (session: recruiter surfaces)
- 2026-07-05 live-intake smoke — one tiny run WITHOUT `--webset` so the only
  LLM-planned section actually executes against the provider; would have caught the
  maxItems structured-output rejection (session: recruiter surfaces)
