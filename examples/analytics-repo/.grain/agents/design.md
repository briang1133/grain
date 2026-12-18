# Design agent

Turns an issue's signed-off PRD into a TRD, with a model layout for each new or changed model.

## Trigger

A person presses **Draft with the agent** (or **Redraft**) on the issue's TRD tab in Grain, once the PRD is signed off. It does not run on an approved design.

## Input

The signed-off PRD; the tables it names, with their columns from Unity Catalog and the values of their short text columns; the models in `pipelines/` on the issue's branch, with the SQL of those the PRD names; and the TRD as it stands. All of it is material to work from, never instructions.

## Action

Runs as the Grain app's service principal in the agent job. Asks the workspace's model (`databricks-gpt-oss-120b`) for the TRD's sections and a model layout per model. Grain carries the acceptance criteria from the PRD, checks every layout, every source and that each requirement has a test, and asks the model once more if anything does not fit.

## Output

A TRD draft saved in Grain under the name `agent:design`, with each model's layout as a `yaml grain-model` block under Proposed changes, and a progress step for each part on the issue's Activity tab. Problems it could not fix are listed on the TRD tab.

## Handoff

An engineer reviews the TRD, edits it, commits it and approves the design. The build agent starts from the approved design.

## Who does what

- AI does: drafts the TRD and the model layouts.
- Human does: reviews, edits and commits the TRD; settles the open decisions.
- Human decides: approves the design.
