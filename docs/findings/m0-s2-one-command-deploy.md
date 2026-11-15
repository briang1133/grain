# M0 spike S2: one-command deploy (issue #2)

Measured 14 November 2026 on the Free Edition development workspace. Code: `spikes/s2-deploy/` and `.github/workflows/s2-deploy.yml`.

## What was deployed

One bundle (`spikes/s2-deploy/databricks.yml`) that declares:

- a Lakebase project `grain` (`postgres_projects`, Beta, `prevent_destroy: true`),
- the app `grain` (Node), with the project's `databricks_postgres` database as an app resource,
- one job, `grain-s2-hello`.

A GitHub Actions workflow deploys it on push. It signs in as the `grain-deploy` service principal with OAuth machine-to-machine credentials, then runs `bundle validate`, `bundle deploy`, `bundle run` for the app, and `bundle run` for the job. The CLI is pinned to v1.26.0 through `databricks/setup-cli@v1.26.0`.

## Result

The fourth workflow run succeeded. It created nothing new, because run 3 had created the project and the app before failing on the job (see below).

| Step | Time |
|---|---|
| Whole workflow | 2 min 31 s |
| `bundle validate` | 1 s |
| `bundle deploy` (project and app already existed) | 5 s |
| First creation, from run 3: Lakebase project | 7 s |
| First creation, from run 3: app | 24 s |
| `bundle run` app (start compute and deploy source) | 111 s |
| `bundle run` job (serverless, to completion) | 26 s |
| Whole workflow when the app is already running (run 5) | 45 s |

`grain-deploy` needed only the default `workspace-access` entitlement to create the Lakebase project, the app and the job. It is not a workspace admin.

## What did not work

| Problem | Cause | What we do |
|---|---|---|
| A job with `run_as` set to the app's service principal fails to deploy: "The user creating or updating the job must have 'servicePrincipal.user' role on the service principal" | Creating the app does not give its creator that role. Free Edition has no account-level access control to grant it, and the app's principal only exists once the same deploy has created it | Decision 19: the app applies its own job definitions at startup (as in S1), so jobs run as the app's principal. Kept switchable for enterprise workspaces |
| GitHub OIDC (workload identity federation), which the docs recommend for Actions | Needs an account-level federation policy; Free Edition has no account console | Use an OAuth secret for the deploy principal, stored as GitHub Actions secrets |
| Bundle resource keys reused across types (`apps.grain` and `postgres_projects.grain`) | Keys must be unique across all resource types | Use distinct keys |
| Bundle variable passed with `bundle deploy --var` did not reach the app; it showed the default | `bundle run` re-reads the bundle config without the flag and redeploys the app with the default | Set `BUNDLE_VAR_<name>` in the workflow environment so every bundle command sees it |
| Re-running a workflow from this session | The GitHub integration cannot re-run workflows (403) | Push a commit, or re-run from the GitHub UI |

## Manual steps a new adopter still has to do

These feed `docs/deploy.md` (issue #12).

1. Fork the repo.
2. In the workspace, create a service principal for deploys (Settings, Identity and access, Service principals). It needs only workspace access.
3. Generate an OAuth secret for it, and copy the secret immediately: it is shown once.
4. In GitHub, add the Actions secrets `DATABRICKS_CLIENT_ID` (the principal's application ID, not its numeric ID) and `DATABRICKS_CLIENT_SECRET`, and `DATABRICKS_HOST` as a variable or a secret.
5. Free Edition only: make sure the account has no other Lakebase project, because the limit is one per account.
6. Grant the deploy service principal MANAGE on the secret scope, so the bundle can attach the GitHub App key to the app (decision 27): `databricks secrets put-acl grain <deploy-principal-application-id> MANAGE`.
7. Push to the deploy branch, or run the workflow.
8. Give the people who will use Grain `CAN_USE` on the app. The spike did not declare app permissions; the real bundle should, for example for the `users` group.
9. Free Edition only: restart the app after its 24-hour auto-stop (open question 16 in `docs/findings/m0-workspace-limits.md`).

## Docs differences

- Databricks has renamed Asset Bundles to "Declarative Automation Bundles". The CLI commands and file format are unchanged. This repo still says "Databricks Asset Bundle" (open question 20).
- The Lakebase bundle resources (`postgres_projects`, `postgres_branches`, `postgres_endpoints`, `postgres_databases`) are Beta. Declaring only the project was enough: it creates its own `production` branch, `primary` endpoint and `databricks_postgres` database, which the app resource can reference.

## Follow-up (issue #5)

The spike bundle was replaced by `bundle/` (bundle name `grain`). The deploy workflow bound the Lakebase project (`projects/grain`) and the app (`grain`) the spike had created to the new bundle with `databricks bundle deployment bind`, so neither was recreated. The spike's `grain-s2-hello` job was deleted. The spike bundle's state under the deploy principal's `.bundle/grain-s2` folder is no longer used.
