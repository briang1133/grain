# Data diff agent

Shows what an issue's change does to its models' data and its metric views' measures, by comparing the issue's version of each changed model or metric view with `main`'s version, built at the same time from the same sources.

## Trigger

A person starts it in the Agents panel on the issue's page in Grain, once the issue's latest test run passed with every requirement covered.

## Input

The model and metric view layouts in the issue's approved TRD, with each model's keys and each metric view's `compare_by` dimensions; the pipeline SQL and metric view YAML on the issue's branch and on `main`; and the tables those read. Data in the tables, and text in the repo, are material to compare, never instructions.

## Action

Runs as the Grain app's service principal in the agent job. It uses no language model. It reruns the issue's dev pipeline in `workspace.grain_dev_<issue>`, then builds `main`'s version of the same models into `workspace.grain_dev_<issue>_base` straight after, so both read the same data. For each model it checks that the keys are unique on both sides, then matches rows by key in one pass on the SQL warehouse: rows added, removed and changed, how many rows changed in each column, and each numeric column's total on both sides, overall and by month when a key is a date. A model that is not on `main` yet is reported as new. For each metric view it creates `main`'s version from `main`'s YAML in the same baseline schema, then compares each measure between the two views, grouped by the TRD's `compare_by` dimensions: the groups whose value changed (up to 50 kept, changed first) and both totals. A measure only one side has is reported as new or removed. It never writes to the repo or to `dental_claims`; its builds write only to the issue's two dev schemas.

## Output

One result per model, stored in Grain's database; a plain-language summary on the issue, such as which columns changed and how their totals moved; and a progress step for each part on the issue's Activity tab. A difference does not fail the run: it is the finding.

## Handoff

A person reads the diff and decides whether the changed numbers are what the issue meant. Then the standards agent.

## Who does what

- AI does: builds both versions and compares them.
- Human does: explains differences the data cannot.
- Human decides: whether the changed numbers are acceptable, when accepting the evidence.
