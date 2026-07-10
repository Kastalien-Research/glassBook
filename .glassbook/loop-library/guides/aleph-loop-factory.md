# glassBook Loop Factory

The loop factory is the project-level system for turning domain workflow briefs into verified notebook/runbook artifacts.

## Why this exists

The goal is to move from one-off prompting to bounded, reusable loops. A prompt asks Codex to do a task. A loop tells Codex how to repeatedly produce, verify, repair, package, and learn from a class of artifacts.

## First production loop

The first production loop is:

```text
.glassbook/loop-library/loops/recruiter-runbook-factory.v0.yaml
```

Use it for recruiter-facing artifacts such as sourcing runbooks, candidate review workflows, market maps, role calibration, outreach prioritization, and recruiter verification workflows.

## How Aleph should use this

1. Copy `.glassbook/loop-library/templates/loop-intake.template.md` into the working artifact folder.
2. Fill only the facts you know.
3. Leave unknown required fields as `USER_INPUT_REQUIRED`.
4. Ask Codex to run the closest loop against the intake.
5. Review the verification report and send/post package.
6. After shipping, make sure a run record and memory candidates exist.

## Suggested Codex invocation

```text
Use the glassBook loop library. Run the recruiter-runbook-factory v0 loop against this intake. Build the smallest verified artifact that satisfies the acceptance criteria. Stop and produce a blocker report if required human input is missing. Do not invent business facts.
```

## What counts as done

An artifact loop is done only when it has:

- a primary notebook/runbook artifact
- a verifier report
- a direct-send/demo package
- an explicit follow-up ask
- a run record
- memory candidates, if reusable learning appeared

## What should improve over time

Track these metrics across runs:

- cycle time
- repair cycles used
- human interventions required
- verifier failures
- artifacts shipped
- direct sends/posts made
- recipient feedback
- reusable patterns extracted

The loop library is working if artifact #3 is cheaper and sharper than artifact #2.
