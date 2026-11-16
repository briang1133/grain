# Lakeflow engine

The MVP's only engine (decisions 6, 42 and 46). It implements `Engine` from `packages/core`.

| Operation | What it does |
|---|---|
| `scaffold` | A model layout becomes `<pipelines>/<model>.sql` and `<model_tests>/<model>.sql` |
| `build` | Copies the branch's pipeline SQL to the agents' workspace folder, creates or updates the issue's serverless pipeline `grain-dev-<issue>` writing to its dev schema, runs one triggered update, and reports each model with the warehouse's error when it fails |
| `test` | Runs each test on the SQL warehouse in the schema under test, wrapped as `SELECT COUNT(*) FROM (<test>)` so a test can only be one read-only query; failing tests show up to three of their rows |
| `describe` | Columns, keys, upstream and downstream models, from the repo's files |
| `deployResources` | `<resources>/grain_models.pipeline.yml`: one serverless prod pipeline listing every model |

## Check it on a workspace

`scripts/workspace-check.ts` builds and tests the M2 sample mart in a throwaway schema, then
deletes what it made (`docs/findings/m2-engine.md`):

```bash
DATABRICKS_HOST=https://<workspace> DATABRICKS_TOKEN=<token> npx tsx engines/lakeflow/scripts/workspace-check.ts
```

`--rebuild` builds twice, `--break` builds a query that cannot work, `--keep` leaves everything in place.
