# Runbook Verifier Checklist

Use this checklist before shipping any glassBook notebook/runbook artifact.

## Execution/rendering

- [ ] The artifact runs, renders, or opens using the repo's normal workflow.
- [ ] Any required commands were run or explicitly documented as not run.
- [ ] Broken links, missing files, and unresolved placeholders are absent, except deliberate `USER_INPUT_REQUIRED` blockers.

## Target-user legibility

- [ ] The intended user is explicit.
- [ ] The workflow starts from a recognizable real-world job.
- [ ] The artifact does not require Aleph's narration to understand the basic value.
- [ ] Each major step explains what the user should inspect or decide.

## Pain specificity

- [ ] The repeated pain is named concretely.
- [ ] The artifact demonstrates that pain through workflow, examples, or source trail.
- [ ] The artifact is not a generic AI demo.

## Inspectability

- [ ] Claims are tied to source material or visibly marked as assumptions.
- [ ] Transformations are inspectable.
- [ ] Judgment points are explicit.
- [ ] The artifact preserves provenance where relevant.

## Privacy/confidentiality

- [ ] Private data is excluded unless explicitly approved.
- [ ] Examples are anonymized or synthetic when needed.
- [ ] Distribution copy does not leak confidential context.

## Distribution readiness

- [ ] A concise demo note exists.
- [ ] A direct-send message exists.
- [ ] A public post draft exists if requested.
- [ ] The follow-up ask is specific.
- [ ] The recipient knows what to do next.

## Loop learning

- [ ] Run record created.
- [ ] Reusable memory candidates captured.
- [ ] Loop changes proposed separately from production spec mutation.
