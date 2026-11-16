# M2: the agent runner on the dev workspace (issue #24)

Run by the owner on 2026-11-16 with `npm run e2e:runner` against the deployed app, after #109 and
#110 deployed, the reference repo's `.grain/agents/smoke.md` merged (briang1133/dental-synthetic-data-generator#13),
and `bundle/scripts/grant-app.sh` granted the app's service principal its Unity Catalog privileges.

## Result: all seven checks passed

| Check | Result | Detail |
|---|---|---|
| Runner ready | PASS | The app had uploaded the worker and set up the job at startup |
| Started by a person | PASS | Requested by the signed-in owner |
| Board shows the agent at work | PASS | "smoke agent: starting" in blue on the card |
| Runs as a job and finishes | PASS | "Runner works: ran as 2b3e3624-…, dev schema workspace.grain_dev_gr_10 ready, prod workspace.dental_claims read-only", 19 s from the button |
| Audit log has the run | PASS | Requested by the owner; 5 progress steps by the smoke agent |
| Runs as the app's service principal, not as you | PASS | Ran as the app's principal `2b3e3624-961a-4946-a8b0-75d22c2555a8` |
| No errors in the page | PASS | None |

## What it shows

- The app creates and owns its job. After the #109 deploy, `grain-agent-run` existed with the
  app's principal as creator, and the worker was in
  `/Workspace/Users/<app principal>/.grain/worker/<hash>/`. No one created either by hand
  (decision 44).
- The whole path works as the app's identity: the job's Python entry point got a workspace token,
  a Lakebase credential and the GitHub App key; the Node worker read the issue and the agent's
  definition from the analytics repo's default branch, created the dev schema, and wrote its
  progress and result to Lakebase.
- Prod is read-only for agents by grant, not only by code: the smoke agent found no write
  privilege, ownership or group grant on `workspace.dental_claims` for the app's identity.
- 19 s from the button to the result, on this run. S1 measured cold starts of about a minute
  (decision 17); serverless compute may have been warm. Later agents should not assume 19 s.

## Left behind

- Issue GR-10 (`E2E runner 2026-11-16T12-41-05`) and the dev schema `workspace.grain_dev_gr_10`.
  Dev schemas are dropped automatically once the dev schema lifecycle task (M2) is done; until then
  drop it by hand if wanted.

## Found and fixed

- The header chip said "github: not configured" in orange while the app was still reading
  `.grain/grain.yml` from GitHub, visible in the run's board and issue screenshots. It now says
  "checking…" while it reads, and "status unavailable" if the app cannot answer.
- The script's Activity screenshot was taken before the list loaded, because it waited for the
  word "agent", which the header already contains. It now waits for an agent row in the list.
