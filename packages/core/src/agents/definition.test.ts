import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadAgentDefinition, parseAgentDefinition } from "./definition.ts";

const example = readFileSync(
  new URL("../../../../examples/analytics-repo/.grain/agents/data-diff.md", import.meta.url),
  "utf8",
);

describe("agent definitions", () => {
  it("parses the example agent's five parts and who does what", () => {
    const { definition, problems } = parseAgentDefinition("data-diff", example);
    expect(problems).toEqual([]);
    expect(definition).toMatchObject({
      name: "data-diff",
      title: "Data diff agent",
      trigger: "The tests gate turns green on an issue in Verify.",
      handoff: "To a person if any reported number changes. Otherwise to the next gate.",
    });
    expect(definition!.input).toContain("per-issue dev schema");
    expect(definition!.roles).toContain("Human decides");
  });

  it("refuses a definition missing a part, naming it", () => {
    const { definition, problems } = parseAgentDefinition(
      "x",
      "# X\n\n## Trigger\nt\n\n## Input\ni\n\n## Action\na\n\n## Output\no\n",
    );
    expect(definition).toBeNull();
    expect(problems).toEqual([{ at: "handoff", message: 'The "Handoff" section is missing or empty.' }]);
  });

  it("warns about sections that are not part of a definition, and ignores them", () => {
    const md = `${example}\n## Notes\nanything\n`;
    const { definition, problems } = parseAgentDefinition("data-diff", md);
    expect(definition).not.toBeNull();
    expect(problems.map((p) => p.at)).toEqual(["notes"]);
  });

  it("refuses names that could leave the agents folder", () => {
    for (const name of ["../policy", "Data-Diff", "a/b", ""]) {
      expect(parseAgentDefinition(name, example).definition).toBeNull();
    }
  });

  it("loads from .grain/agents/<name>.md and reports a missing file", async () => {
    const files = new Map([[".grain/agents/data-diff.md", example]]);
    const source = { label: "test", readFile: async (p: string) => files.get(p) ?? null };
    expect(await loadAgentDefinition(source, "data-diff")).toMatchObject({
      ok: true,
      definition: { name: "data-diff" },
    });
    expect(await loadAgentDefinition(source, "build")).toMatchObject({ ok: false, reason: "not_found" });
    expect(await loadAgentDefinition(source, "../grain")).toMatchObject({ ok: false, reason: "invalid" });
  });
});
