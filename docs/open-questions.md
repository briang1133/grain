# Open questions

Add to this file whenever something cannot be settled from the docs or the code. Move an item to `docs/decisions.md` when it is answered.

| # | Question | Why it matters | How to answer |
|---|---|---|---|
| 1 | Which model provider do the agents call: a Databricks-hosted model endpoint, or an external provider with the team's own key? | Affects cost, data residency and whether PHI-adjacent metadata leaves the workspace | Owner decision; keep the provider behind an interface until then |
| 2 | How long does a serverless job take to start? | Decides whether more agent turns can move out of the app | Spike S1 in M0 |
| 3 | Can the agent runtime (Git, Databricks CLI, model client) install and run inside a job? | If not, a second worker app is needed | Spike S1 in M0 |
| 5 | Can the bundle deploy the app, the Lakebase project and the jobs as one unit from GitHub Actions, in a workspace the deployer does not administer? | This is the "clone and deploy" promise | Spike S2 in M0 |
| 6 | How is a data diff computed efficiently for large tables? | Verify depends on it | Design task in M2; start with key-based comparison on changed models only |
| 7 | Does Unity Catalog lineage reach dashboards and metric views reliably enough to score risk? | Risk tiers depend on downstream counts | Check during M5; fall back to parsing the repo |
| 8 | Do metric views support lineage and the comparisons Verify needs? Docs have listed limits that changed over time. | Affects M3 | Check current docs at the start of M3 |
| 9 | How does someone preview a dev dashboard inside Grain: embed, or link out to the workspace? | Affects M4 | Check current embedding options at the start of M4 |
| 10 | What licence should the repo carry if it is opened to other teams? | Affects who can adopt it | Owner decision |
| 12 | Does the development workspace's edition support Databricks Apps, Lakebase and enough concurrent job tasks? | The reference analytics repo deploys to Free Edition | Check in M0 |
| 11 | How are sign-offs from people outside the data team captured (for example Finance approving a PRD)? | Requester and decision-maker views are out of the MVP | Later release; for now the engineer records the sign-off |
| 21 | Can the app read a real CI result (check runs or statuses) from the analytics repo? In S3 the repo had no CI, so the commit showed no check runs and a combined status of `pending` with zero statuses | Verify and the merge gates depend on CI results, and "no CI" must not look like "waiting" | Re-run the S3 check once the analytics repo has a workflow that runs on pull requests, for example with the `.grain/` pull request (issue #10) |
