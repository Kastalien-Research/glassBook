#!/usr/bin/env bash
# Live reality checks for the recruiter runbook (promoted from the retro ledger
# after repeated manual use). Run from the repo root; needs ./.env with keys.
#
#   scripts/recruiter-smoke.sh engine   # ~$0.7: validation over the kept S1 webset
#   scripts/recruiter-smoke.sh intake   # $0: --plan-only exercises live intake only
set -euo pipefail

MODE="${1:-engine}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
JOBSPEC="${JOBSPEC:-${SCRIPT_DIR}/fixtures/recruiter-smoke-jobspec.json}"
KEPT_WEBSET="${KEPT_WEBSET:-webset_01kwraxmydgb84dvzgnmyscfpn}"
RUN_DIR="$(mktemp -d /tmp/recruiter-smoke-XXXXXX)"

if [[ ! -f "$JOBSPEC" ]]; then
	echo "error: jobspec not found at $JOBSPEC" >&2
	echo "set JOBSPEC=/path/to/jobspec.json to point at one (see @srcbook/shared JobSpecSchema)" >&2
	exit 2
fi

pnpm --filter @kastalien-research/glassbook build

case "$MODE" in
engine)
	node packages/glassbook/dist/bin/cli.mjs recruit \
		--params "$JOBSPEC" --webset "$KEPT_WEBSET" \
		--max-validations 60 --run-dir "$RUN_DIR" --env-file .env
	echo "--- artifacts in $RUN_DIR"
	node -e "
      const r = require('$RUN_DIR/report.json');
      console.log('discovered', r.discovered, 'totals', JSON.stringify(r.totals));
    "
	;;
intake)
	node packages/glassbook/dist/bin/cli.mjs recruit \
		--params "$JOBSPEC" --plan-only --run-dir "$RUN_DIR" --env-file .env
	echo "--- plan at $RUN_DIR/plan.json"
	node -e "
      const p = require('$RUN_DIR/plan.json');
      console.log('criteria:', p.criteria.length); p.criteria.forEach(c => console.log(' -', c.description));
    "
	;;
*)
	echo "usage: scripts/recruiter-smoke.sh [engine|intake]" >&2
	exit 2
	;;
esac
