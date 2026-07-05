---
name: babysit-pr
description: Poll a PR for automated-reviewer comments (Greptile, Codex), triage each for accuracy, fix the valid ones, and reply to threads. Use when asked to babysit a PR, watch a PR for review comments, or handle bot review feedback. Designed to run under /loop (e.g. `/loop 5m /babysit-pr 6`).
---

# Babysit PR

Handle automated code-review comments on a PR the way a careful engineer would:
verify every claim before acting on it, fix what's real, push back on what isn't,
and leave an auditable trail in the review threads.

Argument: a PR number (`/babysit-pr 6`). If omitted, resolve the PR for the current
branch via `gh pr view --json number`. Always target this repo's fork remote
explicitly (`-R Kastalien-Research/glassBook`) — never let `gh` default to upstream.

## 1. Collect unhandled comments

Fetch review comments, reviews, and issue comments via `gh api`. Consider only
authors in the reviewer allowlist:

- `greptileai` / `greptile-apps[bot]`
- `chatgpt-codex-connector[bot]` / `codex`

(Extend the list here when a new bot reviewer is added. Comments from humans are
NOT handled by this skill — surface them to the user untouched.)

Skip any thread that is already resolved on GitHub or already has a reply from us
(look for the marker `🤖` in replies). What remains is the work queue. If the queue
is empty: report "no unhandled review comments", check `gh pr checks`, and stop.

## 2. Triage each finding — verify before accepting

Automated reviewers are frequently plausible-but-wrong. For each comment:

1. Read the referenced file/lines at the branch HEAD (the comment may be stale —
   check whether the code already changed).
2. Verify the claimed behavior against the actual code — run a quick repro test
   when cheap (zod parse behavior, edge-case input, etc.).
3. Check contextual appropriateness against the design spec
   (`specs/recruiter-runbook/design.md` for recruiter work) and repo conventions
   (CLAUDE.md): a technically-true suggestion can still be wrong for this design.

Classify: **accept** / **reject** / **escalate**.

Escalate — stop and summarize for the user instead of acting — when a finding:

- changes design semantics, public contracts, or scope,
- touches CI/workflows, permissions, or security posture,
- conflicts with an explicit spec decision (cite the spec section),
- or you are genuinely unsure after verification.

## 3. Act

**Accepted findings:** implement the fix plus a regression test that would have
caught it. Group small related fixes into one commit; reference the findings in
the commit message. Push (the repo's prek pre-push gate runs
check-format/lint/check-types/test automatically — never bypass it with
`--no-verify`). Never force-push or amend published commits.

**Every finding gets a thread reply**, prefixed so future runs skip it:

- accepted → what changed, the commit sha, and the regression test added;
- rejected → the concrete evidence for why the finding doesn't hold (file:line,
  spec citation, or repro result). Courteous and specific; never hand-wave.

Include the `🤖 Generated with [Claude Code](https://claude.com/claude-code)`
footer in replies.

## 4. Report and loop hygiene

End every run with a status line for the user: comments handled (accepted /
rejected / escalated), commit shas pushed, CI state (`gh pr checks`).

Stop conditions — say plainly that babysitting is complete so the user can cancel
the loop (and, under a self-paced loop, do not reschedule):

- the PR is merged or closed,
- or the PR is approved with no unhandled comments and checks are green.

Escalations always end the run immediately with the summary — do not continue
processing the queue past a finding that needs the user.
