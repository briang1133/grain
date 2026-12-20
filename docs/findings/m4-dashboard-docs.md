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
| Preview in Verify | "Only published dashboards can be embedded." Basic embedding is an iframe of `https://<workspace>/embed/dashboardsv3/<id>`. A workspace admin must allow the embedding domain (Settings → Security → External access → Embed dashboards; wildcards such as `*.databricks.com` are allowed). Viewers sign in to Databricks, need access to the dashboard, and need third-party cookies. Databricks Apps are not mentioned | Verify links out to the dev dashboard by default. Embedding needs an admin setting, a published dev dashboard and browser cookies; it stays an option (decision 79). The spike confirmed the link patterns |
| Permissions | Bundle `embed_credentials` (default false) runs viewers' queries with the deploy identity when true. The publish API's `embed_credentials` defaults to true | Dev dashboards are published with `embed_credentials: false`, so a viewer sees only what they may read. Prod keeps the resource's own setting |

## Spike S4 result (2026-12-19, run by the owner on the dev workspace)

`npm run e2e:m4-spike` made two dashboards from one file. The file had a metric view dataset with the unqualified source `claims_trend_metrics` and a SQL dataset reading the unqualified table `fact_claim`. The two dashboards differed only in `dataset_schema`: one used `grain_m4_spike`, the other `dental_claims` (prod). In `grain_m4_spike`, both names are views that return no rows.

| Question | Answer | Evidence |
|---|---|---|
| 1. Does an unqualified `config.source` follow `dataset_schema`? | **Yes.** | The dev dashboard's metric view counter showed "No data"; prod's showed 85.83K |
| 2. Do the links work? | **Yes.** `https://<workspace>/dashboardsv3/<id>` opens the draft (with **Publish**) and `/dashboardsv3/<id>/published` opens the published version (with **Edit draft**) | All four links opened, signed in with the saved browser session |
| 3. Does a view in a dev schema stand in for a prod table? | **Yes.** | The dev SQL counter showed "No data"; prod's showed 85.83K, which matches `fact_claim`'s 85,827 rows |

Not in the docs: **the API writes the default into each dataset when it stores the file.** The file sent had no per-dataset `catalog` or `schema`. The stored dev draft had `"catalog": "workspace", "schema": "grain_m4_spike"` on both datasets, and the prod draft had `dental_claims`. This is where the sample `claims_explorer` file's per-dataset fields come from. So a file pulled back from the editor would pin its datasets to the schema it was pulled from.

The docs do not say whether `dataset_schema` overrides a dataset's own `schema` field. The API reference says only "Leave blank to keep each dataset's existing configuration". Grain does not depend on the answer:

- It removes per-dataset `catalog` and `schema` from every file it writes, including pulled-back changes.
- Its checks report any such field in the repo's dashboard files.

The script reported CHECK, not PASS, for the counts, because the counters show "No data" and "85.83K", not plain numbers. The answers above come from the screenshots.

The spike's objects are removed with `npm run e2e:m4-spike -- --clean`.

## API details for the dev build (read 2026-12-20)

- **List** (`GET /api/2.0/lakeview/dashboards`): `page_size` up to 1000, `page_token`, `show_trashed`. Entries carry `dashboard_id`, `display_name`, `lifecycle_state` (`ACTIVE` or `TRASHED`) and `warehouse_id`; `path` and `parent_path` are not returned. Grain finds a dev dashboard by its display name.
- **Update** (`PATCH .../{id}`): `etag` is optional; `dataset_catalog` and `dataset_schema` are query parameters, as on create.
- **Trash**: `DELETE .../{id}`.
- **Publish**: `embed_credentials` defaults to true; Grain always sends false (decision 81).
- **Permissions**: `PATCH /api/2.0/permissions/dashboards/{id}` with `user_name`, `group_name` or `service_principal_name`. CAN_READ and CAN_RUN view and refresh; CAN_EDIT also edits and publishes; CAN_MANAGE also changes permissions and deletes.
- **Viewer data access**: "For draft dashboards, the viewer's data permissions are always applied"; with `embed_credentials: false` the published dashboard does the same. Hence the reader grants of decision 81.
- **Service principal home folder**: not documented, so dev dashboards go to `/Shared/grain/dev-dashboards`, made with `POST /api/2.0/workspace/mkdirs` (which succeeds when the folder exists).
- **Bundles**: resources may sit under `targets.<target>.resources`. A variable can look a warehouse up by name (`lookup: warehouse: <name>`). The docs do not say whether `variables` may be declared in an included file, or whether `bundle deploy` publishes a dashboard.

## Prod deploy (read 2026-12-20)

From the bundle resources reference (last updated 2026-12-16) and the bundle commands reference (2026-12-14). The dashboards bundle tutorial returned 404.

| Question | What the docs say | What Grain does |
|---|---|---|
| Does `bundle deploy` publish a dashboard? | Not said. A resource that exists "is updated in the workspace" | The deploy workflow publishes each bundle dashboard after the deploy (decision 83) |
| Dashboard resource keys | `dataset_catalog`, `dataset_schema`, `display_name`, `embed_credentials` (default false: viewers' credentials), `etag`, `file_path`, `lifecycle`, `parent_path`, `path`, `permissions`, `serialized_dashboard`, `warehouse_id` | Unchanged from decision 80 |
| A dashboard edited in the workspace since the last deploy | Deploy errors "so that the remote changes aren't lost"; `--force` overwrites them | The workflow never passes `--force`; the edit is brought into the file on a branch |
| Pulling an edit back into the file | `bundle generate dashboard --resource <key>` rewrites the file for an existing dashboard resource; `--watch --force` keeps polling | M4 task 9 (pull-back) builds on this |

## End-to-end result (2026-12-20, run by the owner on the dev workspace)

- **Existing dashboard (GR-26).** A change request to add a payer filter to `claim_rejection_performance` produced a multi-select filter "Payer" on the Payer Performance page. Verify named it in the change list and linked the dev dashboard. The owner merged synthetic-claims-analytics#17.
- **After merge (GR-26).** The deploy workflow succeeded and published the prod dashboard (`embed_credentials` false). With Grain's cleaning applied, the prod dashboard matched `databricks/claim_rejection_performance.lvdash.json` on main exactly. The deploy only adds `dataset_catalog` and `dataset_schema`.
- **New dashboard (GR-27).** A signed-off PRD for a dashboard over `claims_trend_metrics` produced `payer_rejection_overview`: a counter, a line chart and a payer filter. All 4 tests passed in `workspace.grain_dev_gr_27`. The data diff reported the new dashboard. The pull request (synthetic-claims-analytics#18) holds the dashboard file, its bundle resource and the evidence pack.
- **Fixed after the run.** The Verify query box offered `SELECT * FROM <dashboard name>`, which is not a table; it now picks a model or metric view. The data diff header for a dashboard-only issue named a baseline schema that is never built.
