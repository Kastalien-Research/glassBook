# Fact Checker Workflow

The following is a workflow that I want an AI agent (or in theory, me myself) to be able to execute with notebooks in this project (Srcbooks).

Consider a situation in which I have given an agent a unstructured blob of text to analyze for correctness and accuracy. The agent should follow this workflow:

## Terms

- **Claim**: A statement containing a single assertion about objective truth that can be validated or refuted along a verisimilitude continuum: true, false, or somewhere in between.

## Workflow

[ Text Input ] --> [input: Text Input, processing: LLM extracts claims from Text Input, output: claims] --> [input: claims, processing: "for c in claims, run [[verification process]]", output: [[scorecard]] + evidence taken into account for each score]

### Sub-process: Verification Process

For each claim c in claims:

[ claim c ] --> [input: claim c, processing: LLM considers what evidence would support or refute claim c + searches using research tools to gather relevant information, output: boolean + score + evidence gathered]

### Scorecard

The scorecard is composed of the outputs of the verification process for each claim, laid out in a single structured format.
