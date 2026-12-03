# M2: redeploying the app during a build (criterion 4)

## Result: the build was not interrupted; criterion 4 is met

Run by the owner on 2 December 2026 (14:47 UTC) with `npm run e2e:redeploy` against the deployed
app, after #140 was merged. Issue GR-18, with the M2 sample PRD and TRD.

| Check | Result | Detail |
|---|---|---|
| The build is running in its job | PASS | Agent run 24, job run 764343871486906 |
| The app redeploys while the build runs | PASS | Deployment `01f1ee5c…` → `01f1ee5f…`, 14:47:30 to 14:48:03 UTC (33 s) |
| The app comes back | PASS | Database ready |
| The board shows the build's progress after the redeploy | PASS | "run 24 running: build agent: Build waiting for resources" |
| The build was not interrupted: the same job run finished and succeeded | PASS | Run 24 succeeded on the job run it started on: built `mart_payer_adjudication_monthly` in `workspace.grain_dev_gr_18` |
| The job kept reporting while the app redeployed | PASS | 6 progress steps during the redeploy, 3 after it |
| The issue page shows the finished build | FAIL | The check read the panel before it loaded (below) |
| No errors in the page | PASS | |

**This meets M2 acceptance criterion 4:** the app was replaced by a new deployment while the build
agent was running, the same job run carried on and succeeded, and the board showed the build's
progress once the app was back. Agents run as a Lakeflow job and report to Lakebase, so the app
going away is not something the build notices.

The build's progress steps show the overlap. While the app was down the agent loaded its
definition, looked up the source tables, generated and checked the SQL, committed it to
`grain/gr-18`, and started the dev pipeline (14:47:28 to 14:47:55). After the app was back
the pipeline initialized, ran and completed (14:48:05 to 14:48:25).

## The failed check was the check's timing, not the app

The issue page check read the Agents panel the moment it appeared. The panel's first render has no
runs yet and said "No agent has run on this issue yet" until they loaded. The screenshot was taken
in that instant, with GitHub's status still "checking…". The board and the API, read a moment
earlier, both showed run 24 as succeeded.

**Fixed:**

- The panel now says "Loading agent runs…" until the runs have loaded. It no longer claims that no
  agent has run.
- The check waits for the run list before it reads the panel.

The rerun is optional; the check now passes only when the page shows the run.

## Also changed

- **The check names the CLI profile when it cannot read the app.** The first attempts failed
  because the CLI picked the bundle's `dev` profile only at the repo root, where `databricks.yml`
  is. The e2e runs from `e2e/`, so the CLI fell back to a `DEFAULT` profile that did not exist. The
  error now says which profile it tried and to set `DATABRICKS_CONFIG_PROFILE`, as the M1 check does.
