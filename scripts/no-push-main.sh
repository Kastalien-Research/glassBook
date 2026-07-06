#!/usr/bin/env bash
# Refuse any push that targets main. Branch discipline is real merge commits via
# PRs; this makes "never push directly to main" enforced instead of remembered.
# pre-commit/prek export PRE_COMMIT_REMOTE_BRANCH (the remote ref being pushed)
# at the pre-push stage; git also feeds ref lines on stdin — check both.
set -euo pipefail

refuse() {
  echo "refusing: direct push to main (open a PR from a feature branch)" >&2
  exit 1
}

if [ "${PRE_COMMIT_REMOTE_BRANCH:-}" = "refs/heads/main" ]; then
  refuse
fi

while read -r _local_ref _local_sha remote_ref _remote_sha; do
  if [ "$remote_ref" = "refs/heads/main" ]; then
    refuse
  fi
done

exit 0
