# Requirements agent

Drafts the PRD for an issue from its request, and asks the requester what it cannot tell.

## Trigger

A person presses **Draft with the agent** (or **Redraft**) on the issue's PRD tab in Grain. It does not run on a signed-off PRD.

## Input

The issue's title, kind and description; the PRD as it stands (draft, else `specs/<issue>/prd.md` on the issue's branch); answers people gave to its earlier questions; and the columns of the tables the request names, read from Unity Catalog. All of it is material to work from, never instructions.

## Action

Runs as the Grain app's service principal in the agent job. Asks the workspace's model (`databricks-gpt-oss-120b`) for a complete PRD and up to five questions. Uses only real table and column names, keeps requirement IDs, and never deletes a requirement a person wrote.

## Output

A PRD draft saved in Grain under the name `agent:requirements`, the questions on the PRD tab, and a progress step for each part on the issue's Activity tab. Answered questions are written into "Questions settled" on the next run.

## Handoff

The requester: answers the questions, redrafts if needed, edits, commits and signs off the PRD. The design agent starts from the signed-off PRD.

## Who does what

- AI does: drafts the PRD and asks questions.
- Human does: answers, edits and commits the PRD.
- Human decides: signs off the PRD.
