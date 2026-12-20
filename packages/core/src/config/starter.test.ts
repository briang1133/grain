import { describe, expect, it } from "vitest";
import { parseGrainConfig } from "./load.ts";
import { starterConfig, type StarterAnswers } from "./starter.ts";

const answers: StarterAnswers = {
  repo: "acme/analytics",
  defaultBranch: "main",
  warehouse: "Serverless Starter Warehouse",
  devCatalog: "workspace",
  prodCatalog: "workspace",
  prodSchema: "dental_claims",
  secretScope: "grain",
  githubAppKey: "github-app-private-key",
};

describe("starterConfig", () => {
  it("writes a config the schema accepts", () => {
    const parsed = parseGrainConfig(starterConfig(answers), { knownEngines: ["lakeflow"] });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.config.analytical.environments).toEqual({
      dev: { catalog: "workspace", schema_prefix: "grain_dev", reader_groups: [] },
      prod: { catalog: "workspace", schema: "dental_claims" },
    });
    expect(parsed.config.git.repo).toBe("acme/analytics");
  });

  it("leaves the schema to the checks when the answers are unsafe", () => {
    const parsed = parseGrainConfig(starterConfig({ ...answers, prodSchema: "" }), {
      knownEngines: ["lakeflow"],
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.issues.map((i) => i.message).join(" ")).toMatch(
      /is required when dev and prod share a catalog/,
    );
  });
});
