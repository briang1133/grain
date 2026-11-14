# Open questions

Add to this file whenever something cannot be settled from the docs or the code. Move an item to `docs/decisions.md` when it is answered.

| # | Question | Why it matters | How to answer |
|---|---|---|---|
| 1 | Which model provider do the agents call: a Databricks-hosted model endpoint, or an external provider with the team's own key? | Affects cost, data residency and whether PHI-adjacent metadata leaves the workspace | Owner decision; keep the provider behind an interface until then |
| 4 | How does a Databricks App authenticate as a GitHub App, and where does the private key live? | Needed before any commit from the browser | Spike S3 in M0 |
| 5 | Can the bundle deploy the app, the Lakebase project and the jobs as one unit from GitHub Actions, in a workspace the deployer does not administer? | This is the "clone and deploy" promise | Spike S2 in M0 |
| 6 | How is a data diff computed efficiently for large tables? | Verify depends on it | Design task in M2; start with key-based comparison on changed models only |
| 7 | Does Unity Catalog lineage reach dashboards and metric views reliably enough to score risk? | Risk tiers depend on downstream counts | Check during M5; fall back to parsing the repo |
| 8 | Do metric views support lineage and the comparisons Verify needs? Docs have listed limits that changed over time. | Affects M3 | Check current docs at the start of M3 |
| 9 | How does someone preview a dev dashboard inside Grain: embed, or link out to the workspace? | Affects M4 | Check current embedding options at the start of M4 |
| 10 | What licence should the repo carry if it is opened to other teams? | Affects who can adopt it | Owner decision |
| 12 | Does the development workspace's edition support Databricks Apps, Lakebase and enough concurrent job tasks? | The reference analytics repo deploys to Free Edition | Check in M0 |
| 11 | How are sign-offs from people outside the data team captured (for example Finance approving a PRD)? | Requester and decision-maker views are out of the MVP | Later release; for now the engineer records the sign-off |
| 17 | Serverless job compute is aarch64 and its preinstalled `node` is x86-64, so a TypeScript worker must download Node on each run (6 to 7.6 s). Should the worker cache a Node build in a Unity Catalog volume, be written in Python, or accept the delay? | Adds 40% to stage-run start-up and depends on nodejs.org being reachable from jobs | Decide in issue #4 (confirm the stack). Recommendation: keep TypeScript for the app; cache a pinned Node build in a volume for the worker and measure, falling back to a Python worker if that is still slow |
| 18 | How should a bundle-deployed job run as the app's service principal, given Free Edition cannot grant `servicePrincipal.user`? S1 worked around it by having the app create its own job | Decides whether jobs are declared in the bundle or created by the app at startup | Test in S2 |
