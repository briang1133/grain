# M2: the Lakeflow engine on the dev workspace (issue #25)

Checked on 16 November 2026 with `engines/lakeflow/scripts/workspace-check.ts`, run through the
owner's workspace login (not yet as the app's service principal; the build agent will). The script
scaffolds the M2 sample mart from `examples/sample-issue/layout.yml`, puts in the query from
`examples/sample-issue/query.sql`, builds it with the engine, runs its tests, and deletes the
schema, pipeline and uploaded files.

## Results

| Step | Result |
|---|---|
| Build into `workspace.grain_dev_engine_check` with the issue's own serverless pipeline | Completed in 38 to 40 s: waiting for resources, initializing, running, completed |
| The table it made | `MATERIALIZED_VIEW` with exactly the declared columns and types, `paid_amount decimal(18,2)` included |
| Tests | 11 of 11 passed on the second run, each naming its requirement: R1 (key, row count), R2, R3 (four tests), R4, R5 (two tests) |
| A second build of the same files | Reused the pipeline (edited, not recreated), completed in 16 s |
| A build with a broken query | Failed in 28 s; the model's result carried the warehouse's own error: `[UNRESOLVED_COLUMN.WITH_SUGGESTION] A column ... with name no_such_column cannot be resolved. Did you mean one of the following? [procedure_count, billed_amount, claim_id, claim_status, paid_amount]` |
| Clean-up | Pipeline, schema and files deleted after each run |

## Found

- **`fact_claim.paid_amount` is a DOUBLE in the warehouse**, though the reference repo's
  `schema.sql` declares `NUMERIC(14,2)`. Summing it gives 25,601,169.080000278, so the first R4
  reconciliation test failed against the mart's exact 25,601,169.08. The mart was right; the test
  now compares both sides rounded to the cent. Reconciliation tests over money in this repo must
  round.
- A failing test that said only "1 row breaks it" did not explain itself. Failing tests now show up
  to three of the rows that break them, with column names.
- The data grows daily: 1,793 payer-months on 16 November against 1,792 in the PRD on 15
  November. Tests compare with `fact_claim` at the time they run, as the sample issue says.

## APIs checked on the workspace

The docs pages for pipeline edit, start update, get update and events were cut off before those
sections, so these were confirmed by use: `GET /api/2.0/pipelines?filter=name LIKE '<name>'`,
`POST /api/2.0/pipelines`, `PUT /api/2.0/pipelines/{id}` with the whole spec,
`POST /api/2.0/pipelines/{id}/updates` returning `update_id`,
`GET /api/2.0/pipelines/{id}/updates/{update_id}` with `update.state`,
`GET /api/2.0/pipelines/{id}/events?filter=level='ERROR'` with `origin.update_id`, `origin.flow_name`
and `error.exceptions[].message`, and `DELETE /api/2.0/pipelines/{id}`. The SQL Statement Execution
API matched its docs.

## Still to show

- The same build and tests as the app's service principal, which the build agent does (M2
  criteria 1 and 5).
- Open question 24: whether `databricks bundle validate` accepts `grain_models.pipeline.yml`. The
  session that built this could not install the CLI; the deploy-to-prod task runs a bundle deploy.
