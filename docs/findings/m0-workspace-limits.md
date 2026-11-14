# M0: Development workspace edition limits (issue #9)

Checked 14 November 2026 against the owner's development workspace (AWS, Databricks Free Edition, personal, synthetic data only).

Sources: [Free Edition limitations](https://docs.databricks.com/aws/en/getting-started/free-edition-limitations) (last updated 18 Oct 2026), [App environment](https://docs.databricks.com/aws/en/dev-tools/databricks-apps/system-env) (12 Nov 2026), [Apps networking](https://docs.databricks.com/aws/en/dev-tools/databricks-apps/networking) (11 Nov 2026), [Serverless egress control](https://docs.databricks.com/aws/en/security/network/serverless-network-security/network-policies) (12 Nov 2026), and live probes through the workspace REST API. Every probe resource (job run files, an app, a catalog, a secret scope, grants) was deleted afterwards.

## Verdict

Nothing blocks the architecture. Free Edition is good enough to build and test Grain for one engineer working on a few issues at a time. Five limits shape the design and are listed under "Consequences".

## Results

| Limit | Docs say | Measured | Blocks? |
|---|---|---|---|
| Databricks Apps | Up to 3 apps per account; each app stops 24 h after start, update or redeploy | Apps API works. A probe app reached ACTIVE about 105 s after create, with default compute size `MEDIUM`. 0 apps in use before the probe | No. Daily auto-stop needs a restart (see consequences) |
| App identity | Each app gets a service principal | Probe app got its own service principal (`app-<id>`). UC grants to it worked: `USE CATALOG` and `CREATE SCHEMA` on a catalog, `USE SCHEMA` and `SELECT` on `workspace.dental_claims`, confirmed with `SHOW GRANTS` | No |
| Lakebase | One Lakebase project per account, scale-to-zero compute | `GET /api/2.0/postgres/projects` returns 200 with no projects, so the single project is free for Grain | No. Grain must share it with anything else on the account |
| Concurrent job tasks | Max 5 per account | One serverless run with 7 parallel tasks: 5 ran at once, 2 waited in the queue about 122 s and then ran. Queued tasks wait; they do not fail | No, but caps parallel stage runs at 5, shared with the analytics repo's own jobs |
| Serverless job start | Not documented | First line of task code ran 9.2 to 16.0 s after `runs/submit` (5 tasks, cold). Setup reported as 3 s per task. One sample only; S1 measures properly | No |
| Outbound network from serverless jobs | "Outbound internet access is restricted to a limited set of trusted domains." The list is not published | From a job task: `github.com`, `api.github.com`, `codeload.github.com`, `pypi.org`, `registry.npmjs.org`, `www.google.com` returned 200. `api.anthropic.com` and `api.openai.com` answered HTTP (404, 421), so they are reachable | No, but the docs and the measurement disagree (open question 13) |
| Tools in the job image | Not documented | Python 3.12.3 and `git` work. `node` and the `databricks` CLI are on the path but do not run: job compute is aarch64 and that `node` is x86-64, and the CLI refuses to run outside the web terminal (found in S1, issue #1). No `npm` | No, but a Node worker must bring its own Node |
| SQL warehouse | One warehouse, 2X-Small | One "Serverless Starter Warehouse", PRO, 2X-Small, 1 cluster, auto-stop 10 min | No. All builds, tests, diffs and Verify queries share it |
| Lakeflow pipelines | One active pipeline per pipeline type | Not exercised. Two idle pipelines already exist in the workspace | Not for M0. Affects M2 (open question 14) |
| Catalogs | One metastore; no custom storage locations | REST `POST /unity-catalog/catalogs` fails ("Metastore storage root URL does not exist"). SQL `CREATE CATALOG` on the warehouse succeeds using default storage. Existing catalogs: `analytics`, `main`, `workspace` | No. Separate dev and prod catalogs are possible, created by SQL |
| Secret scopes | Not listed as limited | Create and delete of a Databricks-backed scope worked | No |
| Workspace service principals | No account console or account-level APIs | Not tested: creating a service principal was held back in this session for the owner to approve. 0 exist today | Unknown. Needed for S2 (open question 15) |
| Model endpoints | No provisioned throughput; certain models not available | Pay-per-token endpoints are ready: gpt-oss 120b and 20b, Qwen3 Next 80B, Qwen3.5 122B, Llama 3.3 70B, Llama 4 Maverick, Gemma 3 12B and others. No Claude or GPT-5 class endpoint | No. Input to open question 1 |
| Fair usage | Over the daily quota, compute shuts down for the rest of the day, sometimes the month | Not measured | Risk for long agent runs and repeated end-to-end tests |
| Use | Free Edition is for non-commercial use | n/a | Fine for building Grain. Teams adopting it will use a paid workspace |

## Consequences for the design

1. **Stage-run concurrency is at most 5 tasks per account**, shared with the analytics repo's jobs. The worker should run one task per stage run. The app should show "queued" when Databricks queues a run, not treat it as a failure.
2. **The app stops 24 hours after each start or deploy.** Because the app is stateless, nothing is lost. Something still has to restart it: a small scheduled job that calls the Apps start API, or a documented manual restart. Decide in S2, and record the choice in `docs/deploy.md`.
3. **One Lakebase project.** Grain uses it. Migrations must not assume an empty project, and should use their own database or schema inside it.
4. **One small warehouse** serialises builds, tests and data diffs. Fine for one engineer. Verify gates should not fan out queries in parallel.
5. **The S1 fallback is cheap**: a second "worker" app fits within the 3-app limit (Grain app, worker app, one spare).

## Not checked here

- Lakebase scale-to-zero wake-up time. S1 measures time to the first progress row, which includes it.
- Outbound network from inside an app, as opposed to a job. S3 covers this when the app calls GitHub.
- Behaviour when the daily fair-usage quota is hit.
