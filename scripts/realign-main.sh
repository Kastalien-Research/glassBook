#!/usr/bin/env bash
# Post-merge realign (promoted after three manual runs in one session):
# fast-forward local main, delete the merged branch, rebuild the glassbook dist
# so the CLI the api spawns matches merged main.
#
#   scripts/realign-main.sh [merged-branch]
set -euo pipefail

BRANCH="${1:-}"
git checkout main
git pull --ff-only origin main
if [ -n "$BRANCH" ]; then
  git branch -d "$BRANCH"
fi
pnpm --filter @kastalien-research/glassbook build
git log --oneline -2
