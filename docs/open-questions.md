# Open questions

Add to this file whenever something cannot be settled from the docs or the code. Move an item to `docs/decisions.md` when it is answered.

| # | Question | Why it matters | How to answer |
|---|---|---|---|
| 1 | Which model provider do the agents call: a Databricks-hosted model endpoint, or an external provider with the team's own key? | Affects cost, data residency and whether PHI-adjacent metadata leaves the workspace | Owner decision; keep the provider behind an interface until then |
| 2 | How long does a serverless job take to start? | Decides whether more agent turns can move out of the app | Spike S1 in M0 |
| 3 | Can the agent runtime (Git, Databricks CLI, model client) install and run inside a job? | If not, a second worker app is needed | Spike S1 in M0 |
| 4 | How does a Databricks App authenticate as a GitHub App, and where does the private key live? | Needed before any commit from the browser | Spike S3 in M0 |
| 6 | How is a data diff computed efficiently for large tables? | Verify depends on it | Design task in M2; start with key-based comparison on changed models only |
| 7 | Does Unity Catalog lineage reach dashboards and metric views reliably enough to score risk? | Risk tiers depend on downstream counts | Check during M5; fall back to parsing the repo |
| 8 | Do metric views support lineage and the comparisons Verify needs? Docs have listed limits that changed over time. | Affects M3 | Check current docs at the start of M3 |
| 9 | How does someone preview a dev dashboard inside Grain: embed, or link out to the workspace? | Affects M4 | Check current embedding options at the start of M4 |
| 10 | What licence should the repo carry if it is opened to other teams? | Affects who can adopt it | Owner decision |
| 12 | Does the development workspace's edition support Databricks Apps, Lakebase and enough concurrent job tasks? | The reference analytics repo deploys to Free Edition | Check in M0 |
| 11 | How are sign-offs from people outside the data team captured (for example Finance approving a PRD)? | Requester and decision-maker views are out of the MVP | Later release; for now the engineer records the sign-off |
| 19 | On an enterprise workspace, how does the deploy principal get `servicePrincipal.user` on the app's principal for `bundle-managed` jobs, given the app's principal is created by the same deploy? | Needed before `bundle-managed` mode (decision 19) can be used | Test on an enterprise workspace: grant through account access control after the first deploy, or use workload identity federation |
| 20 | Databricks renamed Asset Bundles to "Declarative Automation Bundles". Should this repo's docs follow the new name? | Wording only; commands and file format are unchanged | Owner decision; update the docs in one pass |
