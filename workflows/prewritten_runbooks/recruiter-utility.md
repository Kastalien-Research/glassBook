# Recruiter Utility

This document is a pointer, not the spec. An earlier draft here predated the
implementation and had drifted (it described an MCP-server integration that was
explicitly rejected in favor of a direct exa-js client, and marked Perplexity
validation as unimplemented).

- **Design spec (authoritative):** `specs/recruiter-runbook/design.md` in the
  sibling checkout one level up from this repo root (its permanent home is
  pending the repo reorganization).
- **Implementation:** `packages/glassbook/src/runbooks/recruiter/` — the
  five-section pipeline (intake → websetCreate → websetCollect → validate →
  report).
- **Surfaces:** CLI `glassbook recruit` (`packages/glassbook/bin/cli.mts`) and
  the web UI Recruiter Utility card; the API (`packages/api/server/recruiter.mts`)
  spawns the CLI so the two surfaces cannot drift.
