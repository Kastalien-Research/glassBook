# Retro candidates — workflows awaiting a second use

One line per manually-executed workflow. Promoted to a script/skill on second
occurrence (see `.claude/skills/retro/SKILL.md`); pruned if stale after ~5 sessions.

- 2026-07-05 parallel worktree agent fan-out — two agents building independent
  packages against shared contracts, merged + seam-fixed by the lead; includes the
  post-merge worktree/branch cleanup that prevents prettier/indexer fallout
  (session: recruiter surfaces)
- 2026-07-05 live provider A/B claim repro — rebuild a claim + person context from a
  run's report.json, call the validator provider with prompt/model variants side by
  side; root-caused the date-anchor and model-coherence defects in one pass
  (session: sonar calibration)
- 2026-07-05 cross-run delta analysis — uniform python summary over every
  recruiter-runs/\*/report.json (verdict mix, downgrades, outcomes, criteria, cost)
  plus candidate-level cross-run consistency checks (session: run-3 review)
- 2026-07-06 upstream-egress audit — rg the fork for hardcoded third-party
  endpoints/keys (posthog|telemetry|script.google|hub.srcbook|sentry|segment);
  found feedback→Apps Script, PostHog key, hub links, mailing-list subscribe in
  one pass; re-run after any upstream merge (session: pilot UI pass)
