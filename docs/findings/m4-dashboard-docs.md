# M4: what the dashboard docs say (2026-12-19)

Read at the start of M4, as `docs/backlog/M4-dashboards.md` asks. The sources were the Databricks (AWS) docs and one Databricks example repo:

- the bundle resources reference (its dashboard section was read through a summary, not verbatim);
- the bundle commands (`deploy`, `generate`);
- the Lakeview dashboards REST API;
- the AI/BI dashboard pages on datasets, import and export, Git support and embedding;
- the AI/BI admin page on embedding;
- the bundle example `databricks/bundle-examples/knowledge_base/dashboard_nyc_taxi`.

Not read: external-user embedding, the sharing page, and the full `bundle generate` reference.

## What M4 can rely on

| Need | What the docs say | Effect on M4 |
|---|---|---|
| One file per dashboard | A dashboard is a `.lvdash.json` file, "the same format as a dashboard file exported from the workspace". The API's `serialized_dashboard` is that JSON as a string. It shows `datasets` (`name`, `displayName`, `queryLines`) and `pages` (`name`, `displayName`, `pageType`, `layout` of `widget` and `position`); each widget has `queries` (`datasetName`, `fields`) and a `spec` (`widgetType`, `encodings`, `frame`). The schema is not documented beyond the example | Grain reads and writes the file as JSON and keeps every key it does not understand. The two sample dashboards also use `uiSettings`, per-dataset `catalog` and `schema`, and a metric view dataset written as `config` (`source`, `dimensions`, `measures`, `filter`) |
| The same file in dev and prod | The bundle resource and the create and update API take `dataset_catalog` and `dataset_schema`: "the default catalog value used by all datasets in the dashboard if not otherwise specified in the query". They do "not impact table references that use fully qualified catalog names" | Only unqualified names follow dev or prod. Grain refuses three-part and two-part names in dataset queries (backlog task 3). Whether a `config` dataset's `source` follows these defaults is not stated (spike 4 below) |
| Build in dev | `POST /api/2.0/lakeview/dashboards` creates a draft from `serialized_dashboard` with `warehouse_id`, `parent_path`, `dataset_catalog` and `dataset_schema`; `PATCH .../{id}` updates it, optionally with the `etag` read last; `POST .../{id}/published` publishes the draft | The build agent creates or updates one dev dashboard per issue through the API, as the app's principal, pointed at the issue's dev schema. That is the same mechanism the bundle uses for prod |
| Test | No endpoint runs a dataset's query | The test agent runs each dataset's SQL itself on the warehouse, in the issue's dev schema, and reads the columns from the result. It checks the widgets' fields against those columns |
| Deploy to prod | `bundle deploy` creates or updates the dashboard. No page says it publishes; Git support says publishing after a sync needs CI/CD. If someone edited the dashboard in the workspace since the last deploy, "the deployment fails ... so that the remote changes aren't lost", unless `--force` | The deploy workflow publishes each dashboard explicitly after `bundle deploy`. Edits made in the prod editor stop the deploy, which is what Grain wants: prod changes go through Git |
| Pull back editor changes | `GET .../{id}` returns the draft's `serialized_dashboard` and `etag`. `databricks bundle generate dashboard --resource <key> --force` rewrites the local file from the workspace, and `--watch` keeps polling | Grain reads the dev draft through the API, compares it with the branch's file, and offers to commit the difference (backlog task 9). No CLI is needed in the app |
| Preview in Verify | "Only published dashboards can be embedded." Basic embedding is an iframe of `https://<workspace>/embed/dashboardsv3/<id>`. A workspace admin must allow the embedding domain (Settings → Security → External access → Embed dashboards; wildcards such as `*.databricks.com` are allowed). Viewers sign in to Databricks, need access to the dashboard, and need third-party cookies. Databricks Apps are not mentioned | Verify links out to the dev dashboard by default. Embedding needs an admin setting, a published dev dashboard and browser cookies; it stays an option (decision 79) |
| Permissions | Bundle `embed_credentials` (default false) runs viewers' queries with the deploy identity when true. The publish API's `embed_credentials` defaults to true | Dev dashboards are published with `embed_credentials: false`, so a viewer sees only what they may read. Prod keeps the resource's own setting |

## Still open (spike S4, `npm run e2e:m4-spike`)

1. **A metric view dataset's source.** Does `config.source: claims_trend_metrics` (unqualified) resolve against `dataset_catalog` and `dataset_schema`? The docs are silent. The sample `claim_rejection_performance` names it in full, so its dev copy would read prod.
2. **Links.** The docs give only the embed URL. The spike checks that `https://<workspace>/dashboardsv3/<id>` opens the draft and that `/dashboardsv3/<id>/published` opens the published version.
3. **Shadowing prod in a dev schema.** A dashboard reads objects the issue may not change, such as `fact_claim`. The spike checks that a view of that name in a dev schema serves an unqualified dataset query. This is how Grain gives every dev dashboard a complete dev schema.
