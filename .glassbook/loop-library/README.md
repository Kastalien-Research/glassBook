# glassBook Loop Library

This directory defines project-local loops for building, verifying, packaging, and improving glassBook notebook/runbook artifacts.

A loop is a bounded, inspectable process spec. It is not merely a prompt. It defines what triggers work, what human input is required, which phases should run, how outputs are verified, when the process must stop, and what learning should be recorded afterward.

## Core objects

- `loops/`: production or candidate domain loops, such as the recruiter runbook factory.
- `meta/`: loops that create or revise other loops.
- `templates/`: reusable human-intake and loop-spec templates.
- `schema/`: normative field reference for loop specs.
- `checklists/`: verifier checklists used by loops.
- `guides/`: operator-facing usage docs, including the Aleph loop-factory guide.
- `runs/`: per-execution run records.
- `memory/`: distilled reusable patterns and anti-patterns.

## Required loop-spec fields

Every loop spec should include:

- `id`
- `version`
- `name`
- `status`
- `owner`
- `goal`
- `trigger`
- `human_inputs`
- `machine_inputs`
- `roles`
- `steps`
- `verification`
- `stopping_rules`
- `outputs`
- `metrics`
- `memory_updates`
- `failure_modes`
- `escalation`

YAML is used for human authoring. `schema/loop-spec.schema.json` is the normative field reference.

## Human input rule

If a required business fact is absent, leave it visibly marked as `USER_INPUT_REQUIRED`. Do not infer or invent:

- target customer/company
- intended user
- workflow pain
- source materials
- acceptance criteria
- privacy constraints
- distribution target
- follow-up ask

## Bounded autonomy rule

Every loop must have stopping rules. For artifact-building loops, the default is maximum three repair cycles. When the loop is blocked by missing input, ambiguous source material, or failing verification after the repair limit, stop and produce a blocker report.

## Recommended execution pattern

1. Fill out `templates/loop-intake.template.md` for the target artifact.
2. Pick the closest loop in `loops/`.
3. Execute the loop's steps in order.
4. Run the verifier checklist.
5. Repair only the issues found by verification.
6. Package the artifact for direct send/post/demo.
7. Write a run record under `runs/`.
8. Add memory candidates under `memory/` only when they are reusable.

## Current loops

- `loops/recruiter-runbook-factory.v0.yaml`: creates recruiter-facing notebook/runbook artifacts.
- `meta/meta-loop-designer.v0.yaml`: proposes new loops or extensions when the existing library does not fit.
