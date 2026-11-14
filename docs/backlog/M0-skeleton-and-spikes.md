# M0: Skeleton and spikes

Goal: prove that someone can clone this repo and deploy an empty Grain to their own Databricks workspace, and answer the three questions the architecture rests on.

## Spikes

Each spike ends with a short written result in `docs/decisions.md` (or `docs/open-questions.md` if it fails).

<<<<<<< HEAD
- [ ] **S1. Agent run as a job.** Start a Lakeflow job from the app that runs a small agent loop: clone a repo, call a model, write a file, write progress rows to Lakebase. Measure time from request to first progress row, cold and warm. Record whether Git, the Databricks CLI and the model client install cleanly.
- [x] **S2. One-command deploy.** Define the app, a Lakebase project and one job in a single Databricks Asset Bundle. Deploy it from a GitHub Actions workflow using a service principal. Record every manual step a new adopter would still have to do. Result: decisions 18 and 19 and `docs/findings/m0-s2-one-command-deploy.md`.
=======
- [x] **S1. Agent run as a job.** Start a Lakeflow job from the app that runs a small agent loop: clone a repo, call a model, write a file, write progress rows to Lakebase. Measure time from request to first progress row, cold and warm. Record whether Git, the Databricks CLI and the model client install cleanly. Result: decision 17 and `docs/findings/m0-s1-agent-job.md`.
- [ ] **S2. One-command deploy.** Define the app, a Lakebase project and one job in a single Databricks Asset Bundle. Deploy it from a GitHub Actions workflow using a service principal. Record every manual step a new adopter would still have to do.
>>>>>>> origin/main
- [ ] **S3. GitHub from the app.** From the deployed app, authenticate as a GitHub App using a key held in a secret scope. Create a branch, commit a file, open a pull request, read CI status.

## Tasks

- [ ] Confirm the stack (proposed: TypeScript, AppKit, React) by building the hello-world app with it. If it does not fit, record why and what replaces it.
- [ ] Repo scaffold: `app/`, `server/`, `worker/`, `engines/`, `bundle/`, lint, format, unit test runner, CI workflow.
- [ ] Config loader: read `.grain/grain.yml` from a configured analytics repo and validate it against a schema.
- [ ] Lakebase migrations runner and the first migration (`issue`, `event`).
- [ ] App shell: sign-in through the workspace, header, navigation, light and dark mode with the choice remembered per user.
- [x] Check the target workspace's edition limits listed in `docs/reference-analytics-repo.md` and record anything that blocks the architecture. Result: nothing blocks; see `docs/findings/m0-workspace-limits.md`.
- [ ] Open a pull request to the reference analytics repo that adds a `.grain/` folder (config and default policy) with asset paths pointing at its existing layout.
- [ ] Support environments that differ by schema as well as by catalog in the config schema.
- [ ] `docs/deploy.md`: the steps to fork, configure and deploy, written from what S2 actually required.

## Acceptance criteria

1. A person with a fresh workspace and a fork of this repo can follow `docs/deploy.md` and reach a signed-in empty app without help.
2. The three spike results are written down, with measured numbers for S1.
3. CI runs lint and unit tests on every pull request.
4. No secret values exist anywhere in the repo or its history.
