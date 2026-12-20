import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadGrainConfig, MAX_CONFIG_BYTES, parseGrainConfig, type ConfigSource } from "./load.ts";

const options = { knownEngines: ["lakeflow"] };
const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const example = readFileSync(path.join(repoRoot, "examples/analytics-repo/.grain/grain.yml"), "utf8");

const minimal = `
platform: databricks
analytical:
  warehouse: starter
  environments:
    dev: { catalog: dev }
    prod: { catalog: prod }
engine: lakeflow
git:
  provider: github
  repo: acme/analytics
secrets:
  scope: grain
  github_app_key: github-app-private-key
`;

const issuesOf = (text: string) => {
  const result = parseGrainConfig(text, options);
  if (result.ok) throw new Error("expected the config to be invalid");
  return result.issues;
};

describe("parseGrainConfig", () => {
  it("accepts the example config in examples/analytics-repo", () => {
    const result = parseGrainConfig(example, options);
    expect(result.ok).toBe(true);
  });

  it("fills in defaults for optional fields", () => {
    const result = parseGrainConfig(minimal, options);
    expect(result).toMatchObject({
      ok: true,
      config: {
        git: { default_branch: "main" },
        policy: ".grain/policy.yml",
        paths: {
          specs: "specs",
          pipelines: "pipelines",
          metric_views: "metric_views",
          dashboards: "dashboards",
        },
      },
    });
  });

  it("lets a team point asset paths at its existing layout", () => {
    const result = parseGrainConfig(`${minimal}paths:\n  dashboards: databricks\n`, options);
    expect(result.ok && result.config.paths.dashboards).toBe("databricks");
  });

  it("reports missing required fields by path", () => {
    const issues = issuesOf(minimal.replace("  warehouse: starter\n", ""));
    expect(issues).toContainEqual(expect.objectContaining({ path: "analytical.warehouse" }));
  });

  it("rejects unknown fields so typos are caught", () => {
    const issues = issuesOf(`${minimal}enigne: lakeflow\n`);
    expect(issues).toEqual([{ path: "", message: "has unknown field(s): enigne" }]);
  });

  it("rejects an engine Grain does not have", () => {
    const issues = issuesOf(minimal.replace("engine: lakeflow", "engine: dbt"));
    expect(issues).toEqual([
      { path: "engine", message: '"dbt" is not an installed engine; expected one of: lakeflow' },
    ]);
  });

  it("rejects a secret value pasted where a secret name belongs", () => {
    const issues = issuesOf(minimal.replace("github-app-private-key", "ghp_abcdefghijklmnopqrstuvwxyz0123"));
    expect(issues[0]).toMatchObject({ path: "secrets.github_app_key" });
    expect(issues[0]!.message).toMatch(/secret value/);
  });

  it("rejects a private key pasted as a secret reference", () => {
    const issues = issuesOf(minimal.replace("github-app-private-key", '"-----BEGIN RSA PRIVATE KEY-----"'));
    expect(issues[0]).toMatchObject({ path: "secrets.github_app_key" });
  });

  it("rejects paths that leave the analytics repo", () => {
    expect(issuesOf(`${minimal}paths:\n  specs: ../outside\n`)[0]).toMatchObject({ path: "paths.specs" });
    expect(issuesOf(`${minimal}policy: /etc/policy.yml\n`)[0]).toMatchObject({ path: "policy" });
  });

  it("rejects catalog names that are not plain identifiers", () => {
    expect(
      issuesOf(minimal.replace("dev: { catalog: dev }", "dev: { catalog: 'dev; drop table x' }"))[0],
    ).toMatchObject({
      path: "analytical.environments.dev.catalog",
    });
  });

  it("defaults the dev schema prefix", () => {
    const result = parseGrainConfig(minimal, options);
    expect(result.ok && result.config.analytical.environments.dev.schema_prefix).toBe("grain_dev");
  });

  it("accepts reader groups", () => {
    const result = parseGrainConfig(
      minimal.replace(
        "dev: { catalog: dev }",
        "dev: { catalog: dev, reader_groups: [analytics-reviewers, account users] }",
      ),
      options,
    );
    expect(result.ok && result.config.analytical.environments.dev.reader_groups).toEqual([
      "analytics-reviewers",
      "account users",
    ]);
  });

  it.each([
    ["ana@example.com", /not a user's email/],
    ["6f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b", /not a service principal's ID/],
  ])("grants to groups only, so rejects %s as a reader", (name, message) => {
    const issues = issuesOf(
      minimal.replace("dev: { catalog: dev }", `dev: { catalog: dev, reader_groups: ["${name}"] }`),
    );
    expect(issues[0]).toMatchObject({ path: "analytical.environments.dev.reader_groups.0" });
    expect(issues[0]!.message).toMatch(message);
  });

  it("accepts dev and prod in one catalog, told apart by schema", () => {
    const sameCatalog = minimal.replace(
      "    dev: { catalog: dev }\n    prod: { catalog: prod }\n",
      "    dev: { catalog: workspace }\n    prod: { catalog: workspace, schema: dental_claims }\n",
    );
    expect(parseGrainConfig(sameCatalog, options).ok).toBe(true);
  });

  it("requires a prod schema when dev and prod share a catalog", () => {
    const issues = issuesOf(minimal.replace("prod: { catalog: prod }", "prod: { catalog: dev }"));
    expect(issues[0]).toMatchObject({ path: "analytical.environments.prod.schema" });
  });

  it("rejects a prod schema that per-issue dev schemas could collide with", () => {
    const issues = issuesOf(
      minimal.replace("prod: { catalog: prod }", "prod: { catalog: dev, schema: grain_dev_main }"),
    );
    expect(issues[0]!.message).toMatch(/must not start with the dev schema prefix/);
  });

  it("reports YAML syntax errors", () => {
    expect(issuesOf("platform: [databricks\n")[0]!.message).toMatch(/^is not valid YAML/);
  });

  it("rejects duplicate keys", () => {
    expect(issuesOf(`${minimal}engine: lakeflow\n`)[0]!.message).toMatch(/^is not valid YAML/);
  });

  it("rejects files that are far larger than a config file", () => {
    expect(issuesOf(`# ${"x".repeat(MAX_CONFIG_BYTES)}\n${minimal}`)[0]!.message).toMatch(/larger than/);
  });

  it("does not expand YAML alias bombs", () => {
    const bomb = ["a: &a [x, x, x, x, x, x, x, x, x, x]"];
    for (let i = 1; i < 10; i++)
      bomb.push(
        `${String.fromCharCode(97 + i)}: &${String.fromCharCode(97 + i)} [${Array(10)
          .fill(`*${String.fromCharCode(96 + i)}`)
          .join(", ")}]`,
      );
    expect(() => parseGrainConfig(bomb.join("\n"), options)).not.toThrow();
    expect(parseGrainConfig(bomb.join("\n"), options).ok).toBe(false);
  });
});

const sourceWith = (files: Record<string, string>): ConfigSource => ({
  label: "acme/analytics@main",
  readFile: async (p) => files[p] ?? null,
});

describe("loadGrainConfig", () => {
  it("reads .grain/grain.yml from the source", async () => {
    const result = await loadGrainConfig(sourceWith({ ".grain/grain.yml": minimal }), options);
    expect(result.ok).toBe(true);
  });

  it("says where it looked when the file is missing", async () => {
    expect(await loadGrainConfig(sourceWith({}), options)).toEqual({
      ok: false,
      reason: "not_found",
      issues: [{ path: "", message: ".grain/grain.yml not found in acme/analytics@main" }],
    });
  });
});
