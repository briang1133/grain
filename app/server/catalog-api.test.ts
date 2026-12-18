import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GRAIN_AGENTS, type ConfigSource } from "@grain/core";
import { describe, expect, it } from "vitest";
import { loadCatalog } from "./catalog-api.ts";

const root = join(import.meta.dirname, "../..");
const example = join(root, "examples/analytics-repo");

function source(files: Record<string, string>): ConfigSource {
  return {
    label: "acme/analytics@main",
    readFile: async (p) => files[p] ?? null,
    listFolders: async (dir) => [
      ...new Set(
        Object.keys(files)
          .filter((k) => k.startsWith(`${dir}/`) && k.slice(dir.length + 1).includes("/"))
          .map((k) => `${dir}/${k.slice(dir.length + 1).split("/")[0]}`),
      ),
    ],
  };
}

describe("loadCatalog", () => {
  it("reads every agent and skill in the example .grain folder", async () => {
    const files: Record<string, string> = {};
    for (const f of readdirSync(join(example, ".grain/agents"))) {
      files[`.grain/agents/${f}`] = readFileSync(join(example, ".grain/agents", f), "utf8");
    }
    for (const d of readdirSync(join(example, ".grain/skills"))) {
      files[`.grain/skills/${d}/SKILL.md`] = readFileSync(
        join(example, ".grain/skills", d, "SKILL.md"),
        "utf8",
      );
    }
    const catalog = await loadCatalog(source(files));
    expect(catalog.state).toBe("loaded");
    if (catalog.state !== "loaded") return;
    expect(catalog.agents.map((a) => [a.name, a.state])).toEqual(GRAIN_AGENTS.map((a) => [a.name, "ready"]));
    expect(catalog.skills.length).toBeGreaterThan(0);
    expect(catalog.skills[0]!.rules.length).toBeGreaterThan(0);
  });

  it("says which definitions are missing or broken", async () => {
    const catalog = await loadCatalog(
      source({ ".grain/agents/build.md": "# Build agent\n\n## Trigger\nAsked.\n" }),
    );
    if (catalog.state !== "loaded") throw new Error(catalog.state);
    const build = catalog.agents.find((a) => a.name === "build")!;
    expect(build.state).toBe("invalid");
    expect(build.problems[0]!.message).toMatch(/Input/);
    expect(catalog.agents.find((a) => a.name === "test")).toMatchObject({
      state: "missing",
      problems: [{ message: ".grain/agents/test.md is not in the analytics repo." }],
    });
    expect(catalog.skills).toEqual([]);
  });

  it("reports a repo it cannot reach", async () => {
    const broken: ConfigSource = {
      label: "acme/analytics@main",
      readFile: async () => {
        throw new Error("HTTP 401");
      },
      listFolders: async () => [],
    };
    expect(await loadCatalog(broken)).toEqual({
      state: "unreachable",
      source: "acme/analytics@main",
      error: "HTTP 401",
    });
  });
});
