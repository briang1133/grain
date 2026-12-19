// The `.grain/grain.yml` Grain proposes on first run (M6, decision 67): written from a few answers on
// the Setup page, then checked against the schema before anything is committed.
import { stringify } from "yaml";

export interface StarterAnswers {
  /** owner/name, from the app's settings. */
  repo: string;
  defaultBranch: string;
  /** The SQL warehouse's name or id. */
  warehouse: string;
  devCatalog: string;
  prodCatalog: string;
  /** Empty when prod assets are spread over the catalog's schemas. */
  prodSchema: string;
  secretScope: string;
  githubAppKey: string;
}

export function starterConfig(a: StarterAnswers): string {
  const value = {
    platform: "databricks",
    analytical: {
      warehouse: a.warehouse.trim(),
      environments: {
        dev: { catalog: a.devCatalog.trim(), schema_prefix: "grain_dev" },
        prod: a.prodSchema.trim()
          ? { catalog: a.prodCatalog.trim(), schema: a.prodSchema.trim() }
          : { catalog: a.prodCatalog.trim() },
      },
    },
    engine: "lakeflow",
    git: { provider: "github", repo: a.repo, default_branch: a.defaultBranch.trim() },
    secrets: { scope: a.secretScope.trim(), github_app_key: a.githubAppKey.trim() },
    policy: ".grain/policy.yml",
    paths: { specs: "specs", pipelines: "pipelines" },
  };
  return [
    "# Grain configuration for this repo, proposed by Grain's Setup page. Grain reads it from the default branch.",
    "# Format: docs/config.md in the Grain repo. It holds no credentials: secrets names secrets in a Databricks secret scope.",
    "# Agents build each issue in its own dev schema, <dev catalog>.grain_dev_<issue>, and can only read prod.",
    stringify(value).trimEnd(),
    "",
  ].join("\n");
}
