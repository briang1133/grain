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

## The risk policy: `.grain/policy.yml`

The policy decides an issue's risk tier and the human gates that tier requires. Grain reads it from the analytics repo's default branch, so a change to it goes through a pull request like any other file. `examples/analytics-repo/.grain/policy.yml` is a complete example with every condition explained.

```yaml
auto_advance: true     # optional, default false; see below
tiers:                 # checked from high to low; the first tier whose conditions hold wins
  high:
    any:
      - changes_layer: [source]
      - downstream_dashboards_at_least: 1
      - affects_governed_metric: true
      - adds_sensitive_columns: true
  medium:
    any:
      - downstream_models_at_least: 1
  low:
    default: true      # exactly one tier is the default, used when no other matches
gates:                 # PRD sign-off is always required
  high: [approve_design, accept_evidence, approve_pull_request]
  medium: [approve_pull_request]
  low: []
approvers:             # optional; groups only (decision 82)
  approve_design: [analytics-leads]
agent_permissions:     # optional; written down for people, enforced with grants
  write: per_issue_dev_schemas_only
  read_catalogs: [workspace]
  can_merge: false
```

Conditions:

| Condition | Holds when |
|---|---|
| `changes_layer: [...]` | A changed model is in one of these layers: `source` (the base tables the repo reads but does not build), `staging`, `intermediate`, `mart` |
| `changes_kind: [...]` | A changed asset is a `model`, `metric_view` or `dashboard` |
| `downstream_models_at_least: N` | At least N models read the changed assets |
| `downstream_dashboards_at_least: N` | At least N dashboards read them |
| `affects_governed_metric: true` | The change touches a metric view, or anything a metric view reads |
| `adds_sensitive_columns: true` | The change adds or exposes a column marked sensitive |

The same rules as `grain.yml` apply: unknown fields are errors, and the file is plain YAML under 64 KB. Grain also refuses a policy with no default tier or more than one, a gate named twice for a tier, an approver that is not a group's name, and `can_merge: true`. Setup shows whether the policy is valid and what each tier asks for. **When the file is missing or invalid, Grain treats every issue as high risk and asks for every gate**, so a broken policy never lets work through with fewer checks.

### Moving work on by itself: `auto_advance`

With `auto_advance: true`, Grain takes every step on an open issue that its risk score does not ask a person for (decision 88). After a person signs off the PRD, Grain moves the issue to Tech design, runs the design agent, commits the TRD it drafts, and scores the risk. If the tier asks for design approval, it stops there for a person. Otherwise it approves the design itself, after the same checks a person's approval has, then builds, tests, runs the data diff, and publishes the evidence as the pull request, unless the tier asks a person to accept the evidence first. It stops at a failed agent run, at a question an agent asked, and at a TRD a person is editing. It never merges: the pull request waits for whatever the repository's branch protection asks. Each step is in the audit log with the actor `grain`, and the issue's Risk panel says what Grain does next or what it is waiting for. Without `auto_advance`, people start each agent from the issue's Agents panel, as before.


### Who may give a gate: `approvers`

`approvers` maps a gate to the groups whose members may give it (decision 89): `prd_signoff`, `approve_design`, `accept_evidence` or `approve_pull_request`, each to one to twenty workspace group names. A gate left out may be given by anyone signed in to the app. Grain reads a person's groups with their own sign-in: the app uses user authorization with only the default scopes, and asks the workspace's SCIM API who the person is (`/Me`), account groups included (decision 94). When it has no token for the person, it asks as the app's service principal instead and keeps the answer for five minutes. That lookup may miss account groups (open question 29). When Grain cannot read the policy or the person's groups, it refuses every gate that names approver groups and says why. The approval records which group let the person give it. Withdrawing a gate stays open to anyone signed in, so a mistaken approval can always be undone. Approvers decide who among people may give a gate; whether a person is needed at all is up to `gates`. Grain gives a gate the tier does not require by itself only with `auto_advance`.
