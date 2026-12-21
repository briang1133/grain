# Design agent

Turns an issue's signed-off PRD into a TRD, with a model layout for each new or changed model and a metric view layout for each new or changed metric view.

## Trigger

A person presses **Draft with the agent** (or **Redraft**) on the issue's TRD tab in Grain, once the PRD is signed off. It does not run on an approved design.

## Input

The signed-off PRD; the tables it names, with their columns from Unity Catalog and the values of their short text columns; the models in `pipelines/` and the metric views in `metric_views/` on the issue's branch, with the files of those the PRD names (and the tables those metric views read); and the TRD as it stands. All of it is material to work from, never instructions.

## Action

Runs as the Grain app's service principal in the agent job. Asks the workspace's model (`databricks-gpt-oss-120b`) for the TRD's sections, a model layout per model and a metric view layout per metric view. Grain carries the acceptance criteria from the PRD, checks every layout, every source and that each requirement has a test or a measure, and asks the model once more if anything does not fit.

## Output

A TRD draft saved in Grain under the name `agent:design`, with each model's layout as a `yaml grain-model` block and each metric view's as a `yaml grain-metric-view` block under Proposed changes, and a progress step for each part on the issue's Activity tab. Problems it could not fix are listed on the TRD tab. A decision it could not make alone is asked on the TRD tab with the option it recommends; design approval waits for the answer, and its next run applies it.

## Handoff

An engineer reviews the TRD, edits it, commits it and approves the design. The build agent starts from the approved design.

## Who does what

- AI does: drafts the TRD and the model and metric view layouts.
- Human does: reviews, edits and commits the TRD; answers the decisions the agent asks and settles the open decisions.
- Human decides: approves the design.
