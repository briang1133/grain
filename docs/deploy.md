# Deploy Grain

How to fork Grain and deploy it to your own Databricks workspace, ending with a signed-in app whose agents have built a first model for you. Written from what the M0 deploys actually needed (decisions 18, 19, 24, 26, 27 and the findings in `docs/findings/`).

It takes about an hour, half of it waiting for sample data to generate. You do every step once; after that, every merge to `main` deploys Grain automatically.

## What you need

- A Databricks workspace on AWS where you are a workspace admin. Free Edition works; see "Free Edition" below for its limits.
- A GitHub account that owns, or can install apps on, your team's analytics repo.
- On your own machine: the [Databricks CLI](https://docs.databricks.com/aws/en/dev-tools/cli/install) (v1.0 or later), signed in to the workspace with `databricks auth login --host <workspace URL>`. It is needed for two commands that put a key and a permission into a secret scope; the workspace UI cannot do either.

- An **analytics repo** with data in Unity Catalog for Grain to work on. See "Before you start" below.

In the commands below, `<deploy-sp-id>` is the deploy service principal's **application ID** (a UUID), not its numeric ID. If you saved your CLI login under a profile name, add `--profile <name>` to each `databricks` command.

## Before you start: an analytics repo with data

Grain works on a second repo, the team's analytics repo, and on tables in Unity Catalog. To try Grain, use the public sample:

1. Fork [briang1133/synthetic-claims-analytics](https://github.com/briang1133/synthetic-claims-analytics). It holds a synthetic dental-claims generator, its Lakeflow pipelines, and a complete `.grain/` folder: Grain's configuration, every agent's definition and a first skill.
2. Load its data into your workspace by following its [`docs/databricks-free-edition.md`](https://github.com/briang1133/synthetic-claims-analytics/blob/main/docs/databricks-free-edition.md). It creates `workspace.dental_claims` with eight tables; the historical load takes about half an hour on Free Edition.

To use your own analytics repo instead, copy `examples/analytics-repo/.grain/` from this repo into it (step 5) and point `grain.yml` at your catalogs.

## 1. Fork the repo

Fork `briang1133/grain` into your account or organisation. Keep the fork's default branch as `main`: the deploy workflow runs on pushes to `main`.

## 2. Create the deploy service principal

GitHub Actions deploys Grain as this identity.

1. In the workspace, open **Settings → Identity and access → Service principals → Add service principal**, and name it, for example, `grain-deploy`. It needs only the default **Workspace access** entitlement; it does not need to be an admin.
2. Open it, go to **Secrets**, and **Generate secret**. Copy the secret now: it is shown once. If the form will not let you leave **Scope** empty (Free Edition, open question 26), choose the APIs the deploy uses: Workspace, Files, Apps, Database (Lakebase), Secrets, Serving endpoints and Identity.
3. Copy its **Application ID** from the same page.

Free Edition cannot use GitHub's OIDC sign-in (workload identity federation), which needs an account-level federation policy, so the deploy uses this OAuth secret instead.

## 3. Create the secret scope

```bash
databricks secrets create-scope grain
```

```bash
databricks secrets put-acl grain <deploy-sp-id> MANAGE
```

The deploy principal needs MANAGE on the scope to attach the GitHub App key to the app; Databricks accepts no lesser permission for that (decision 27). MANAGE also lets it read the scope, so keep only secrets the Grain app itself may read in this scope.

## 4. Create the GitHub App

Grain reads the analytics repo and opens pull requests as a GitHub App.

1. On GitHub: **Settings → Developer settings → GitHub Apps → New GitHub App**.
   - **Name:** anything unique, for example `grain-<your-team>`.
   - **Homepage URL:** your fork's URL.
   - **Identifying and authorizing users:** leave every field empty and every box unticked. Grain signs in as the app installation, not as users.
   - **Webhook:** untick **Active**.
   - **Repository permissions:** Contents *Read and write*, Pull requests *Read and write*, Checks *Read-only*, Commit statuses *Read-only*, Metadata *Read-only*. Leave everything else at *No access*; in particular, never grant Administration, so the app cannot change branch protection.
   - **Where can this GitHub App be installed:** Only on this account.
2. On the app's page, copy the **Client ID**.
3. **Generate a private key**. A `.pem` file downloads.
4. **Install App**, choose **Only select repositories**, and pick your analytics repo only. The installation's URL ends in its **installation ID** (`.../settings/installations/<number>`); copy it.
5. Put the key in the scope, then delete the downloaded file:

```bash
databricks secrets put-secret grain github-app-private-key < path/to/your-key.pem
```

6. On the analytics repo, keep (or add) branch protection on `main` that requires a pull request approval. Grain's agents can open pull requests but must never merge them on their own.

## 5. Add `.grain/` to the analytics repo

The sample repo already has it: skip to the ruleset below. For your own repo, the easiest way is after step 7: open Grain's **Setup** page, which offers **Add Grain to the analytics repo** when the repo has no `.grain/grain.yml`. Answer its questions and Grain opens a pull request with the whole starter folder; review and merge it. Or copy `examples/analytics-repo/.grain/` into it through a pull request: `grain.yml` (settings), `agents/` (one definition per agent; an agent without one refuses to run), `skills/` (the standards the standards agent checks) and `policy.yml`. Grain reads all of them from the default branch only. The format is in `docs/config.md`; `examples/analytics-repo/.grain/` has a full example, and `.grain/grain.yml` in briang1133/synthetic-claims-analytics is a real one for a repo whose dev and prod share a catalog.

Protect the analytics repo's default branch so that Grain cannot merge: its GitHub App writes code to issue branches, so only GitHub's rules can stop it from updating `main` (decision 59). As the repo's admin, from the Grain repo's root:

```bash
gh api -X POST repos/<owner>/<analytics repo>/rulesets --input bundle/github/analytics-main-ruleset.json
```

Only the repository admin role may then update the default branch, and only by merging a pull request with one approval. GitHub offers rulesets on private repos only with a paid plan; on a free account the repo must be public, and Grain writes no email addresses into it.

## 6. Configure the fork's GitHub Actions

In your fork: **Settings → Secrets and variables → Actions**.

| Kind | Name | Value |
|---|---|---|
| Secret | `DATABRICKS_CLIENT_ID` | the deploy principal's application ID |
| Secret | `DATABRICKS_CLIENT_SECRET` | the secret from step 2 |
| Variable | `DATABRICKS_HOST` | your workspace URL, for example `https://dbc-1234abcd-5678.cloud.databricks.com` |
| Variable | `GRAIN_ANALYTICS_REPO` | the analytics repo, `owner/name` |
| Variable | `GRAIN_GITHUB_APP_CLIENT_ID` | the GitHub App's client ID |
| Variable | `GRAIN_GITHUB_APP_INSTALLATION_ID` | the installation ID |

None of the variables is secret. The GitHub App's private key is never in GitHub: the app reads it from the secret scope.

If you named the scope or the key secret differently, change the `secret_scope` and `github_app_key_secret` defaults in `bundle/databricks.yml`.

"Revise with agent" calls a Databricks-hosted model, `databricks-gpt-oss-120b` by default (decision 36). The bundle gives the app CAN QUERY on that one serving endpoint. To use another model, change the `model_endpoint` default in `bundle/databricks.yml` to a chat endpoint listed under **Serving** in your workspace. No API key is needed.

## 7. Deploy

In your fork: **Actions → Deploy → Run workflow** on `main`. From then on, every merge to `main` deploys.

The first run takes about two to three minutes. It:

1. runs lint, the format check, the typecheck and the unit tests;
2. builds the app and stages it prebuilt (decision 24);
3. creates the Lakebase project `grain` and the app `grain` from `bundle/databricks.yml`, and gives the workspace's `users` group CAN_USE on the app;
4. starts the app. At startup the app creates its tables in Lakebase (decision 29), uploads the agent worker to its own workspace folder and creates or updates the job `grain-agent-run`, which runs as the app's service principal (decisions 19 and 44).

The **Start the app with the new build** step's log ends with the app's URL.

## 8. Grant the app its data access

Agents run as the app's service principal. It may create and build in one dev schema per issue and may only read prod. Grain enforces this with Unity Catalog grants, so give them once, after the first deploy, as a workspace admin:

```bash
bundle/scripts/grant-app.sh
```

It grants USE CATALOG and CREATE SCHEMA on the dev catalog, and USE SCHEMA and SELECT on the prod schema (defaults `workspace` and `workspace.dental_claims`; pass `app dev-catalog prod-catalog.schema` for others). It stops with a warning if the principal can already write to prod. If you named the secret scope or the key differently in step 3, also set `GRAIN_SECRET_SCOPE` and `GRAIN_GITHUB_APP_KEY_SECRET` as Actions variables and pass them to the deploy: the agent job reads the GitHub App key from there.

To review what the agents build (dev tables and dev dashboards), make a group for the reviewers, such as `analytics-reviewers`, add yourself and the other reviewers to it (**Settings → Identity and access → Groups**), and list it under `analytical.environments.dev.reader_groups` in `.grain/grain.yml` (decisions 81 and 82). Grain grants access to groups only, never to individual users: to let someone in or out, change the group's members. Each build grants the group USE SCHEMA and SELECT on the issue's dev schema and lets it edit the issue's dev dashboards. Dev views read prod as the app, so list only groups whose members may read prod. The group also needs USE CATALOG on the dev catalog, which the app cannot grant; as a workspace admin:

```sql
GRANT USE CATALOG ON CATALOG workspace TO `analytics-reviewers`;
```

## 9. Check it

Open the app URL. Databricks signs you in with your workspace login. You should see the Board and, under **Setup**, every row marked **Connected**:

| Row | What it proves |
|---|---|
| Signed in | Databricks Apps passed your workspace identity to Grain |
| App database | The app reached Lakebase and created its tables (schema version 2 or later) |
| Analytics repo | The app signed in as the GitHub App and read a valid `.grain/grain.yml` |
| Environments | Dev and prod locations from that file |
| Engine | The transformation engine Grain will use (Lakeflow) |

## 10. Try it: the agents build a new mart

The sample in `examples/sample-new-mart/` is a request for a mart that is not in the sample repo yet. On the Board:

1. **New issue**: kind *Model*, title *Payer denials by reason mart*.
2. On the **PRD** tab, paste the sections of `examples/sample-new-mart/prd.md`, **Commit changes**, then **Sign off**. (Or describe the request in a sentence and press **Draft with the agent**.)
3. On the **TRD** tab, **Draft with the agent**, read the design, **Commit changes** and **Approve design**.
4. In the **Agents** panel on the issue page, press in turn: **Build with the agent** (writes the pipeline SQL and tests, commits them to `grain/gr-<n>` and builds them in `workspace.grain_dev_gr_<n>`), **Run the tests**, **Compare with main**, **Check the standards**, **Scan for sensitive data**, and **Fix the findings** if a check left any. The evidence waits until a scan of the latest build finds nothing. Each run's steps show on the issue's **Activity** tab and on the Board.
5. After a fix, run the tests, compare and check again. The issue's **Verify** tab shows the gates in order and what each one found, the effect on reported numbers, and **Check it yourself**: one read-only query on the issue's dev schema or on prod, recorded on the issue.
6. On **Verify**, **Accept and open PR**: Grain opens a pull request with the SQL, the tests, the evidence pack and the line that adds the mart to the prod pipeline, and the reviewer agent leaves a first review on it, as comments. You review and merge it; Grain never can. With step 11 done, the merge deploys the mart to prod and the issue's **Prod deployment** panel follows it.
7. Move the issue to **Done**: the cleanup agent removes its dev pipelines and dev schemas.

The **Agents** page lists every agent and skill in the analytics repo's `.grain/`, and says which ones cannot run and why.

Every agent action and every decision is in the audit log. Nothing touches `dental_claims`: the agents can only read it.

## 11. Deploy merged models to prod

Grain's agents cannot write to prod, so the analytics repo deploys what you merge, as the deploy service principal (decision 69). The build agent lists each model it builds in `resources/grain_models.pipeline.yml` (the `paths.resources` folder), a serverless pipeline that only the bundle's `prod` target declares, with prod's catalog and schema.

1. In the analytics repo's `databricks.yml`, add a `prod` target:

   ```yaml
   targets:
     prod:
       mode: production
       workspace:
         root_path: /Workspace/Users/${workspace.current_user.userName}/.bundle/${bundle.name}/${bundle.target}
   ```

2. Copy `examples/analytics-repo/.github/workflows/deploy-prod.yml` into the analytics repo. On every merge to `main` it runs `databricks bundle deploy -t prod`, then `databricks bundle run grain_models -t prod`, then registers each `metric_views/<name>.yml` as a metric view in the prod schema from exactly that file, then publishes every dashboard the bundle declares (decision 83). If someone edited a prod dashboard in the workspace since the last deploy, the deploy fails rather than lose the edit; it never passes `--force`, so bring the edit into the file on a branch. Keep its job name, **Deploy to prod**: Grain finds the deploy by that check run on the merge commit, with the GitHub App's Checks read permission from step 4.
3. In the analytics repo's **Settings → Secrets and variables → Actions**, add `DATABRICKS_HOST` and the deploy principal's `DATABRICKS_CLIENT_ID` and `DATABRICKS_CLIENT_SECRET`, as in step 6. Never use the app's service principal here.
4. Let the deploy principal write to the prod schema, and let people read what it builds. As a user who can grant on the prod schema:

   ```bash
   WAREHOUSE="Serverless Starter Warehouse" bundle/scripts/grant-deploy.sh <deploy-sp-id> workspace.dental_claims analytics-reviewers
   ```

   It gives the deploy principal USE SCHEMA, SELECT, CREATE TABLE and CREATE MATERIALIZED VIEW on the schema, CAN USE on the warehouse named in `WAREHOUSE` (the `analytical.warehouse` of `.grain/grain.yml`, for registering metric views), and each reader group you name USE SCHEMA and SELECT. Name one or more groups, never a user: the script refuses emails and service principal IDs (decision 82). The pipeline runs as the deploy principal and owns every model it creates, so without a reader grant on the schema nobody else can query a new model. A schema grant covers models added later too. The script refuses the Grain app's own principal.

Replacing a metric view needs its owner or MANAGE on it. If a metric view already in prod was created by someone else, such as the sample repo's `claims_trend_metrics` by its job, its owner grants the deploy principal MANAGE once:

```sql
GRANT MANAGE ON VIEW <prod-catalog>.<prod-schema>.<name> TO `<deploy-sp-id>`;
```

Do not transfer ownership instead: unless you are a metastore admin, Unity Catalog lets you hand a view only to a group you belong to. The first deploy that replaces the view becomes its owner.

The sample repo already has the target, the workflow and the pipeline file for its sample mart. The deploy deploys the whole bundle's `prod` target, so its other jobs and dashboards get prod copies too; in the sample repo the jobs stay paused.

## Free Edition

What Grain costs to keep running, measured on the dev workspace, is in [`docs/costs.md`](costs.md).

Grain runs on Free Edition with these limits (`docs/findings/m0-workspace-limits.md`):

- **One Lakebase project per account.** The first deploy creates one named `grain`; it fails if the account already has a project. Delete or reuse that project first.
- **Apps stop 24 hours after each start or deploy.** Restart from **Compute → Apps → grain → Start**, or with `databricks apps start grain`, or by merging to `main`. Automating this is open question 16.
- **Five concurrent job tasks per account**, one 2X-Small SQL warehouse, and a daily fair-usage compute quota.
- **At most three apps per account.** Grain uses one.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Deploy fails at **Check configuration** | A secret or variable from step 6 is missing or misspelled |
| `invalid_client` / "Client authentication failed" | `DATABRICKS_CLIENT_ID` is not the principal's application ID, or the secret does not belong to that principal. Generate a new secret and update both |
| "User needs MANAGE permission on the resource" | Step 3's `put-acl` is missing, or was given the wrong ID |
| `ALTER VIEW ... OWNER TO` fails with "Non-admin user can only transfer ownerships for views to groups the owner is a member of" | Grant MANAGE on the view instead (step 11) |
| Setup: Analytics repo **Not configured** | One of the `GRAIN_*` variables was not set when the app was last deployed. Set it and deploy again |
| Setup: Analytics repo **unreachable** with HTTP 401 or 404 | The key in the scope does not match the GitHub App, or the app is not installed on the analytics repo |
| Setup: Analytics repo says `.grain/grain.yml not found` | Step 5 is not merged to the analytics repo's default branch yet |
| Starting an agent says the runner is not available | The message names what is missing. The app logs show the job setup's error |
| The smoke agent fails with "Could not create the dev schema" or "can write to prod" | Run step 8, or revoke the write grant it names |
| Setup: App database **Migration failed** | Read the message; the app logs (Compute → Apps → grain → Logs) have the full error |
| The deploy says a Lakebase project already exists (Free Edition) | See "Free Edition" above |
| The app stops during its health check, or Setup says it **Could not reach Lakebase**, with "The endpoint has been disabled" in the logs | The Lakebase compute was disabled (open question 25). Re-enable it: `databricks postgres update-endpoint projects/grain/branches/production/endpoints/primary spec.disabled --json '{"spec": {"disabled": false}}'`, then start the app. The app retries the database every 30 seconds while it runs |
| An agent fails with "The <name> agent's definition cannot be used" | `.grain/agents/<name>.md` is not on the analytics repo's default branch. Copy it from `examples/analytics-repo/.grain/agents/`. The **Agents** page lists every missing definition |
| **Run on prod** in Verify's SQL box fails with a permission error | The app's service principal cannot read prod: run step 8, with your prod schema if it is not `workspace.dental_claims`. It needs only read access there (decision 65) |
| **Prod deployment** says no "Deploy to prod" check appeared | The analytics repo has no deploy workflow, or its job is not named **Deploy to prod**: step 11 |
| **Register metric views** fails with a permission error | The deploy principal lacks CAN USE on the warehouse, CREATE TABLE on the prod schema, or ownership of a metric view someone else created: step 11 |
| The analytics repo's **Deploy to prod** fails because a dashboard was modified in the workspace | Someone edited the prod dashboard in the editor. Export it into the file on a branch (`databricks bundle generate dashboard --resource <key>`), merge, and the deploy goes through. Never deploy with `--force`: it throws the edit away |
| The analytics repo's **Deploy to prod** fails with a permission error on the prod schema | Step 11's grants to the deploy principal are missing |
| A model Grain deployed to prod says you lack SELECT permission | The deploy principal owns it. Run `bundle/scripts/grant-deploy.sh` with a group you belong to as a reader group (step 11) |

## Not covered yet

- Deploying to an enterprise workspace with account-level identity: open question 19.
