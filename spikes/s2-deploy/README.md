# Spike S2: one-command deploy (issue #2)

Throwaway code that answers spike S2. The real bundle moves to `bundle/` with the repo scaffold (issue #5).

- `databricks.yml`: the Lakebase project, the app and one job in one bundle.
- `app/`: a minimal Node app that shows the signed-in user, the deployed commit and a Lakebase connection check.
- `job/hello.py`: prints which identity the job ran as.
- `../../.github/workflows/s2-deploy.yml`: deploys the bundle as the deploy service principal on push to the spike branch.

Results: `docs/findings/m0-s2-one-command-deploy.md`.
