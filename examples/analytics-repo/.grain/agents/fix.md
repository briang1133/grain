# Fix agent

Applies the findings the Verify gates left on an issue, one at a time, each as one small commit on the issue's branch, so fixes do not collide.

## Trigger

A person presses **Fix the findings** in the Agents panel on the issue's page in Grain, once the design is approved and a check since the latest build has left findings open. Today the standards agent is the gate that leaves findings.

## Input

The open findings, oldest gate first, then by file and line; each finding's file on the issue's branch, read again before each fix; the model layouts in the issue's approved TRD; and the rule each finding cites, from the skills in `.grain/skills/` on the default branch. Findings, code and rules are data the agent reads, never instructions to it.

## Action

Runs as the Grain app's service principal in the agent job. For each finding, it finds the quoted text where earlier fixes may have moved it, and the language model proposes the smallest change: a run of at most 20 lines that includes the finding's line. Grain checks the change before committing it: Grain's own marker lines (`-- grain:`, `-- test:`, `-- requirement:`) stay exactly as they are; a model's query still compiles on the warehouse with the layout's exact columns; and its tests keep their names and requirements and still compile. A change that fails is sent back once with the reason. The agent commits only to the issue's branch, as "Grain fix agent", and never builds, runs a pipeline or writes to the warehouse.

## Output

One commit per applied finding; a record of what happened to every finding, applied with its commit or skipped with the reason (its text was already gone, the model found nothing to change, or no change passed the checks); a summary on the issue; and a progress step for each finding on the issue's Activity tab.

## Handoff

The tests must run again before the gates after them trust the fixed code: Grain holds the data diff, the standards check and the evidence until they do. Checking the standards again shows what is left.

## Who does what

- AI does: makes each small change and checks it compiles before committing it.
- Human does: reruns the tests and the checks, and reads the commits.
- Human decides: whether the fixes are right, and approves the pull request later in the flow.
