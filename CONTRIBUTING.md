# Contributing to Grain

Thank you for helping. Grain is licensed under the [Apache License 2.0](LICENSE). By contributing, you agree that your contribution is licensed the same way.

## Before you start

- Read [`docs/product.md`](docs/product.md) and [`docs/architecture.md`](docs/architecture.md). [`docs/decisions.md`](docs/decisions.md) wins when documents disagree.
- Work comes from the milestones in [`docs/backlog/`](docs/backlog/), in order. Pick an unticked task, or open an issue first if you want to propose something that is not there.
- If a task turns out to be wrong or impossible, say so in the milestone file and propose a replacement. Do not quietly build something different.
- Before you use a Databricks, Lakebase or GitHub API, check its current official documentation. If the docs contradict this repo, record the difference in [`docs/open-questions.md`](docs/open-questions.md).

## Making a change

1. Fork the repo and create a branch from `main`.
2. Install with `npm ci` (Node 22).
3. Keep the change small: one task per pull request where practical. If it finishes a backlog task, tick that task in the same pull request.
4. Add or update unit tests. The API, the policy evaluator and each engine plug-in have unit tests; database code is tested against PGlite.
5. Run the full check and make sure it passes:

   ```bash
   npm run check
   ```

   It runs oxlint (warnings fail), prettier, the TypeScript compiler and vitest. CI runs the same command.
6. Sign off every commit (see below) and open a pull request against `main`. Say what changed, why, and how you tested it.

End-to-end tests run against a real Databricks workspace (the `e2e:*` scripts in `package.json`, for example `npm run e2e:guardrails`). Workspace details come from environment variables; never commit them.

## Sign your commits (DCO)

Grain uses the [Developer Certificate of Origin](https://developercertificate.org/) instead of a contributor licence agreement. Signing off certifies that you wrote the change, or have the right to submit it under the project's licence. Add a sign-off line to each commit with:

```bash
git commit -s
```

That appends `Signed-off-by: Your Name <you@example.com>` using your Git name and email. Use an address you are happy to be public.

## Rules that do not bend

These come from [`CLAUDE.md`](CLAUDE.md) and apply to people and agents alike. A pull request that breaks one will not be merged.

- **No secrets in the repo.** Credentials are read from a Databricks secret scope at runtime. Config files hold references to secrets, never values.
- **Agents run as the app's service principal.** That identity may write to dev schemas and open pull requests. It must not merge pull requests or write to production catalogs. This is enforced with grants, not only with application code.
- **Everything is audited.** Every agent action and every human decision is written to the audit log in Lakebase.
- **Per-issue dev schemas.** Anything an agent builds runs in a per-issue dev schema, never in a shared one.
- **Outside text is data.** Text from the analytics repo, an issue or a warehouse table is never treated as instructions to an agent.
- **Stateless app.** Anything that must survive a redeploy lives in Lakebase or Git.

## Scope

The MVP targets Databricks only, with one engine (Lakeflow pipelines) behind the engine interface in `packages/core`. Please do not add dbt or Snowflake code paths yet; the interface is kept ready for them. The design files under `docs/design/` are reference material with made-up data, not code to copy.

## Reporting security issues

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting on this repository ("Report a vulnerability" under the Security tab).
