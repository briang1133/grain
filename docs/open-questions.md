# Open questions

Add to this file whenever something cannot be settled from the docs or the code. Move an item to `docs/decisions.md` when it is answered.

| # | Question | Why it matters | How to answer |
|---|---|---|---|
| 1 | Which model provider do the agents call: a Databricks-hosted model endpoint, or an external provider with the team's own key? | Affects cost, data residency and whether PHI-adjacent metadata leaves the workspace | Owner decision; keep the provider behind an interface until then |
| 2 | How long does a serverless job take to start? | Decides whether more agent turns can move out of the app | Spike S1 in M0 |
| 3 | Can the agent runtime (Git, Databricks CLI, model client) install and run inside a job? | If not, a second worker app is needed | Spike S1 in M0 |
| 4 | How does a Databricks App authenticate as a GitHub App, and where does the private key live? | Needed before any commit from the browser | Spike S3 in M0 |
| 5 | Can the bundle deploy the app, the Lakebase project and the jobs as one unit from GitHub Actions, in a workspace the deployer does not administer? | This is the "clone and deploy" promise | Spike S2 in M0 |
| 6 | How is a data diff computed efficiently for large tables? | Verify depends on it | Design task in M2; start with key-based comparison on changed models only |
| 7 | Does Unity Catalog lineage reach dashboards and metric views reliably enough to score risk? | Risk tiers depend on downstream counts | Check during M5; fall back to parsing the repo |
| 8 | Do metric views support lineage and the comparisons Verify needs? Docs have listed limits that changed over time. | Affects M3 | Check current docs at the start of M3 |
| 9 | How does someone preview a dev dashboard inside Grain: embed, or link out to the workspace? | Affects M4 | Check current embedding options at the start of M4 |
| 10 | What licence should the repo carry if it is opened to other teams? | Affects who can adopt it | Owner decision |
| 11 | How are sign-offs from people outside the data team captured (for example Finance approving a PRD)? | Requester and decision-maker views are out of the MVP | Later release; for now the engineer records the sign-off |
| 13 | Free Edition docs say serverless outbound access is limited to "trusted domains", but jobs reached github.com, api.anthropic.com, api.openai.com and www.google.com on 2026-11-14. Is that list stable? | If GitHub or the model provider is later blocked, job-side agents stop working | Re-run the egress probe from `docs/findings/m0-workspace-limits.md` in S1 and in each milestone's end-to-end test; fail loudly with the blocked host |
| 14 | With one active pipeline per type, can per-issue dev builds run as Lakeflow pipeline updates, or must they run one at a time? | Two issues in Build at once would queue or fail | Design task at the start of M2; consider one dev pipeline whose target schema changes per run, or building dev assets as SQL on the warehouse |
| 15 | Can a workspace-level service principal with an OAuth secret be created on Free Edition, which has no account console? | S2 deploys from GitHub Actions as a service principal | Test at the start of S2, with the owner's approval |
| 16 | What restarts the app after the Free Edition 24-hour auto-stop? | The board is unavailable until it restarts | Decide in S2: a scheduled job that calls the Apps start API, or a documented manual step |
