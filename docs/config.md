# `.grain/grain.yml`

Each team's analytics repo has a `.grain/grain.yml`. Grain reads it from the repo's default branch through the GitHub App and validates it against the schema in `packages/core/src/config/schema.ts`. The file is data: Grain never runs anything from it.

```yaml
platform: databricks
app_database: lakebase://grain/production   # optional
analytical:
  warehouse: serverless-dev
  environments:
    dev:
      catalog: dev            # agents build here, in per-issue schemas
      schema_prefix: grain_dev  # optional, default grain_dev; issue GR-12 builds in grain_dev_gr_12
      reader_groups: [analytics-reviewers]  # optional: groups who may open dev builds (decisions 81, 82)
    prod:
      catalog: prod           # read-only to agents
      schema: analytics       # optional; required when dev and prod share a catalog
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
  pipelines: pipelines        # pipeline SQL; every file here is pipeline source
  model_tests: tests/models   # one tests file per model, kept out of the pipeline
  resources: resources        # bundle resource files
  metric_views: metric_views
  dashboards: dashboards
```

## Environments

`dev.reader_groups` lists the groups whose members review what the agents build. Grain grants access to groups only, never to individual users or service principals (decision 82), so the config refuses an email or an application ID here; add people to a group instead. Each build grants the groups USE SCHEMA and SELECT on the issue's dev schema and CAN EDIT on the issue's dev dashboards, so members can open them and change them in the editor. Dev views read prod as Grain's service principal, so list only groups whose members may read prod. The groups also need USE CATALOG on the dev catalog (`docs/deploy.md`, step 8).

Dev and prod can differ by catalog, by schema, or both. Agents never build in a shared schema: each issue gets its own dev schema, `<schema_prefix>_<issue>`, in the dev catalog. The issue part is reduced to lowercase letters, digits and underscores, at most 40 characters.

A repo whose dev and prod share one catalog, like the reference analytics repo, sets `prod.schema`:

```yaml
analytical:
  warehouse: serverless-starter
  environments:
    dev: { catalog: workspace }                          # issues build in workspace.grain_dev_<issue>
    prod: { catalog: workspace, schema: dental_claims }
```

When dev and prod share a catalog, `prod.schema` is required and must not start with the dev schema prefix, so no per-issue schema can ever be prod.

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
