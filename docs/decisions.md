# Decisions

Newest at the bottom. "Decided" means the owner confirmed it. "Proposed" means it is the working assumption until a spike or the owner confirms it.

| # | Date | Status | Decision |
|---|---|---|---|
| 1 | 2026-11-14 | Decided | The product is called Grain. |
| 2 | 2026-11-14 | Decided | Grain follows the ADLC stages; the MVP covers Plan, Develop, Test and Deploy. |
| 3 | 2026-11-14 | Decided | Everything Grain manages is code in a GitHub repo; the app runs entirely in the browser with no CLI or editor setup for users. |
| 4 | 2026-11-14 | Decided | The MVP targets Databricks only: Databricks Apps, Lakebase, the lakehouse, and GitHub. |
| 5 | 2026-11-14 | Decided | MVP asset types: models, metric views, dashboards as code. |
| 6 | 2026-11-14 | Decided | The only transformation engine in the MVP is Lakeflow declarative pipelines. dbt and Snowflake Dynamic Tables wait for a later release. The engine stays behind a plug-in interface. |
| 7 | 2026-11-14 | Decided | Dashboards: the agent edits the `.lvdash.json` directly. |
| 8 | 2026-11-14 | Decided | Short conversational agent turns run in the app; stage runs (design, build, test, data diff, review) run as jobs that report progress through Lakebase. |
| 9 | 2026-11-14 | Decided | Grain is itself a GitHub repo that a team clones, configures and deploys, and may modify. |
| 10 | 2026-11-14 | Decided | The UI offers light and dark mode. |
| 11 | 2026-11-14 | Proposed | Two-repo model: the Grain app repo and the team's analytics repo, with team customization in `.grain/` in the analytics repo. |
| 12 | 2026-11-14 | Proposed | TypeScript with Databricks AppKit and React for the app. Confirm in M0. |
| 13 | 2026-11-14 | Proposed | Human gates by tier: high approves design, evidence and pull request; medium approves the pull request; low has none. |
| 15 | 2026-11-14 | Decided | The existing repo `briang1133/dental-synthetic-data-generator` is the analytics repo Grain is built and tested against. |
| 14 | 2026-11-14 | Proposed | Model order within the MVP: models first, then metric views, then dashboards. |
| 20 | 2026-11-14 | Decided | Spike S3: the app authenticates as a GitHub App (`grain-adlc`) with a private key held in the `grain` Databricks secret scope and delivered to the app through an app `secret` resource. It created a branch, committed a file, opened and closed a draft pull request and read CI status in 20 s, with the installation token restricted to one repository and the needed permissions. JWT issuer is the client ID. Reading a real CI result is still unproven (open question 21). Details in `docs/findings/m0-s3-github-from-app.md` (issue #3). |
