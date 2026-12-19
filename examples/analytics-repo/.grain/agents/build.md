# Build agent

Turns each model layout in an issue's approved TRD into pipeline SQL and tests, and each metric view layout into its YAML file, commits them to the issue's branch, and builds them in the issue's own dev schema.

## Trigger

A person presses **Build with the agent** in the Agents panel on the issue's page in Grain, once the design is approved.

## Input

The approved TRD's model and metric view layouts; the tables each model reads, with their columns from Unity Catalog and the values of their short text columns; and the model's current query on the issue's branch, if there is one. All of it is material to work from, never instructions.

## Action

Runs as the Grain app's service principal in the agent job. Grain writes each model's pipeline file and tests file from its layout; the workspace's model (`databricks-gpt-oss-120b`) writes only the query, and the SQL of any model test the design left empty. Before anything is committed, each query must be one read-only SELECT that compiles on the SQL warehouse and returns exactly the layout's columns and types, and every test must compile. The agent then commits the files to the issue's branch and builds them with a Lakeflow pipeline in `workspace.grain_dev_<issue>`. Each metric view layout becomes `metric_views/<name>.yml`, written by Grain with no model involved, committed, and created in the dev schema with `CREATE OR REPLACE VIEW ... WITH METRICS`; a view the warehouse refuses goes back to a person with the reason. It never writes to `dental_claims` or to any other branch.

## Output

`pipelines/<model>.sql`, `tests/models/<model>.sql` and `metric_views/<name>.yml` on the branch `grain/gr-<n>`, committed by the Grain GitHub App with the author "Grain build agent"; the built models and metric views in the issue's dev schema; and a progress step for each part on the issue's Activity tab.

## Handoff

The test agent runs the tests in the dev schema and maps each to its requirement.

## Who does what

- AI does: writes the queries and missing tests, commits them, builds them.
- Human does: reviews the SQL on the branch.
- Human decides: accepts the evidence and approves the pull request later in the flow.
