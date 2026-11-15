# `.grain/grain.yml`

Each team's analytics repo has a `.grain/grain.yml`. Grain reads it from the repo's default branch through the GitHub App and validates it against the schema in `packages/core/src/config/schema.ts`. The file is data: Grain never runs anything from it.

```yaml
platform: databricks
app_database: lakebase://grain/production   # optional
analytical:
  dev_catalog: dev            # agents build here, in per-issue schemas
  prod_catalog: prod          # read-only to agents
  warehouse: serverless-dev
engine: lakeflow              # an installed engine; the MVP has only lakeflow
git:
  provider: github
  repo: acme/analytics
  default_branch: main        # optional, default main
secrets:
  scope: grain
  github_app_key: github-app-private-key   # the secret's NAME, never its value
  model_api_key: model-api-key             # optional; a NAME, never a value
policy: .grain/policy.yml     # optional, this is the default
paths:                        # optional; defaults shown
  specs: specs
  pipelines: pipelines
  metric_views: metric_views
  dashboards: dashboards
```

## Rules

- Unknown fields are errors, so a typo is reported rather than ignored.
- Catalog names are lowercase letters, digits and underscores.
- `paths` and `policy` are relative paths inside the repo; `..` and absolute paths are rejected. Point them at a repo's existing layout instead of moving files.
- `secrets` fields hold secret names. A value that looks like a credential (a private key, a Databricks or GitHub token) is rejected.
- `engine` must name an engine Grain has installed.
- The file must be plain YAML under 64 KB: no duplicate keys, no custom tags, and a bounded number of aliases.

Errors name the field, for example `analytical.warehouse: Invalid input: expected string, received undefined`.

## Where Grain finds the analytics repo

The deployed app reads three settings, set as GitHub Actions variables on the Grain repo and written into the app at deploy time: `GRAIN_ANALYTICS_REPO` (`owner/name`), `GRAIN_GITHUB_APP_CLIENT_ID` and `GRAIN_GITHUB_APP_INSTALLATION_ID`. The GitHub App's private key comes from the secret scope through the app's secret resource. `GET /api/config` on the app reports whether the file is present and valid.
