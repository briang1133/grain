# M4: Dashboards

Goal: issues of kind "dashboard" use the same flow. A dashboard is an AI/BI dashboard `.lvdash.json` file in `dashboards/` plus a bundle dashboard resource.

Decided: the agent edits the JSON directly. People describe the change; they are not expected to hand-edit the file.

Before starting: read the current dashboard and bundle documentation, and settle how a dev dashboard is previewed (`docs/open-questions.md` item 9).

## Tasks

- [x] Use the two existing dashboards in the reference analytics repo as the first dashboards Grain modifies.
  - Done: GR-26 added a Payer filter to the Payer Performance page of `claim_rejection_performance` (synthetic-claims-analytics#17, merged and deployed to prod).

- [x] Dashboard spec in the TRD: pages, each widget with its dataset, measure or query, and the requirement IDs it serves.
  - Done: the spec (a `yaml grain-dashboard` block, `packages/core/src/models/dashboard-spec.ts`), drafted by the design agent from the repo's dashboard files. It lists only the datasets and widgets to add, change or remove, so a change to a large dashboard stays short. Its widgets' requirements count towards coverage, and `unmetSpec` checks the built file's change list against it.
- [x] Dashboard agent: creates or edits the `.lvdash.json` from the spec. Dataset queries must use unqualified names so `dataset_catalog` and `dataset_schema` on the bundle resource select dev or prod.
  - Done: the editing itself (`packages/core/src/documents/dashboard-edit.ts`). The model sees the file's datasets, an outline of its pages, the widgets the spec touches and an example of each type to add, and returns only what to add, replace or remove. Grain applies the edit, places new widgets, and checks the file (`checkDashboardFile`). The build agent runs it and commits the file, and a prod bundle resource for a dashboard that has none (`worker/src/agents/dashboards.ts`).
- [x] Build: deploy the dashboard to the workspace against the per-issue dev schema.
  - One dev dashboard per issue and file, `[<issue>] <title>` in `/Shared/grain/dev-dashboards`, created or updated through the API with the dev schema as its default and published with the viewer's credentials. Objects it reads that the issue does not build are made in the dev schema first. Groups in `dev.reader_groups` can read the dev schema and edit the dashboard (decisions 81 and 82); the cleanup agent trashes it.
- [x] Test: every dataset query runs without error and returns rows; widgets reference fields that exist.
  - Done: the test agent tests each dashboard in the TRD on the issue branch, in the dev schema (`worker/src/agents/dashboard-tests.ts`, statements in `packages/core/src/models/dashboard-test.ts`). The file must pass Grain's checks and make every change the spec lists, compared with main (`unmetSpec`); each SQL dataset must run, return rows and return the columns its widgets use; each widget's query, built from its fields over its dataset, must run and return rows. Widgets the spec names count for their requirements; the rest are tested as one result for every requirement of the spec, so a change cannot break them unseen. A query with dashboard parameters fails with a note, because a test cannot choose their values.
- [x] Diff: list widgets and datasets added, removed and changed between the main branch and the issue branch, in plain language.
  - Done: the change list itself (`dashboardChanges` in `packages/core/src/models/dashboard.ts`), with the static checks the test agent will use (`dashboardProblems`, `missingColumns`) and `cleanDashboardFile`, which removes the per-dataset catalog and schema the API writes (decision 80). The app works it out from the two files on each request (`app/server/dashboards-api.ts`), so it always matches the branch, and the test agent fails a dashboard whose change list misses a change the spec asks for. The data diff agent records each dashboard's change list as well (`packages/core/src/models/dashboard-diff.ts`), so a dashboard-only issue gets through **Compare with main** and its evidence pack lists the changes; the Data diff gate asks a person to read the change list when an existing dashboard changes.
- [x] Verify page: a preview link or embed of the dev dashboard and the change list.
  - Done: a Dashboards panel on Verify (`DashboardsPanel.tsx`) links each dashboard's dev dashboard (found by name, opened at `/dashboardsv3/<id>/published`; decision 79 chose a link over an embed) and lists the changes, with anything the spec asks for that the file does not do and anything Grain's checks find listed first.
- [x] Deploy: bundle deploy to prod after merge.
  - Done: the bundle deploy already creates and updates each dashboard resource; the **Publish dashboards** step in `examples/analytics-repo/.github/workflows/deploy-prod.yml` then publishes each one (decision 83). The analytics repo needs the same step in its copy of the workflow; it is proven on the workspace by the M4 end-to-end test.
- [x] Pull-back: if someone edits the dev dashboard in the Databricks editor, offer to pull that change into the branch.
  - Done: the Dashboards panel on Verify compares the dev dashboard's draft with the file on the issue branch and lists what the editor changed. **Pull into the branch** cleans the editor's file (decision 80), refuses it if it fails Grain's checks, commits it to the branch in the person's name, and writes a `dashboard.pulled` event (`app/server/dashboards-api.ts`). For prod, `databricks bundle generate dashboard --resource <key>` does the same on a branch (decision 83).

## Acceptance criteria

1. From a signed-off PRD asking for a dashboard over an existing metric view, Grain produces a pull request with the dashboard file, its bundle resource and an evidence pack. Met: GR-27, synthetic-claims-analytics#18 (`docs/findings/m4-dashboard-docs.md`).
2. The same file deploys to dev and prod with no edits. Met: GR-26 after the merge of synthetic-claims-analytics#17; the published prod dashboard matches the file on main (`docs/findings/m4-dashboard-docs.md`).
3. A change request such as "add a filter by payer" results in a reviewed pull request, and the change list in Verify names the new filter. Met: GR-26, synthetic-claims-analytics#17 (`docs/findings/m4-dashboard-docs.md`).

End-to-end check: `npm run e2e:m4 -- --own-trd` proves criterion 3 on an existing dashboard, and `npm run e2e:m4 -- --new --own-trd` proves criterion 1. After a person merges the pull request and the deploy workflow has run, `npm run e2e:m4 -- --after-merge GR-<n>` proves criterion 2 (`e2e/README.md`). All three passed on the dev workspace on 20 December 2026.
