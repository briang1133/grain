import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ConfigSource } from "../config/load.ts";
import { loadSkills, parseSkill } from "./skill.ts";

const EXAMPLE = readFileSync(
  new URL("../../../../examples/analytics-repo/.grain/skills/sql-style/SKILL.md", import.meta.url),
  "utf8",
);

const skill = (body: string, front = "name: style\ndescription: How we write SQL.") =>
  `---\n${front}\n---\n${body}`;

describe("parseSkill", () => {
  it("reads the example skill's rules", () => {
    const { skill: s, problems } = parseSkill("sql-style", EXAMPLE);
    expect(problems).toEqual([]);
    expect(s!.title).toBe("SQL style");
    expect(s!.intro).toContain("Comments are not code");
    expect(s!.rules.map((r) => r.id)).toEqual([
      "layer-prefix",
      "snake-case",
      "column-suffixes",
      "column-comments",
      "keywords-upper",
      "table-aliases",
      "qualified-sources",
      "no-select-star",
      "money-decimal",
    ]);
    expect(s!.rules[4]).toMatchObject({ title: "SQL keywords and functions are upper case" });
    expect(s!.rules[4]!.text).toContain("`PERCENTILE`");
  });

  it("needs frontmatter whose name is the folder's, with a description", () => {
    expect(parseSkill("style", "# Style\n\n## a: b\n").problems[0]!.message).toContain("frontmatter");
    expect(parseSkill("other", skill("## a: b")).problems[0]!.message).toBe(
      "The frontmatter's name must be \"other\", the skill's folder name.",
    );
    expect(parseSkill("style", skill("## a: b", "name: style")).problems[0]!.message).toBe(
      "The frontmatter needs a description.",
    );
    expect(parseSkill("style", skill("x", "name: [")).problems[0]!.message).toBe(
      "The frontmatter is not valid YAML.",
    );
    expect(parseSkill("Style", skill("x")).skill).toBeNull();
  });

  it("skips headings that are not rules, bad ids and repeated rules, and keeps the rest", () => {
    const { skill: s, problems } = parseSkill(
      "style",
      skill(
        "# Style\n\n## Background\nWhy.\n\n## Bad_Id: x\n\n## ok: First\nA.\n\n## ok: Again\nB.\n\n```\n## not-a-heading: in code\n```\n",
      ),
    );
    expect(s!.rules).toEqual([{ id: "ok", title: "First", text: "A." }]);
    expect(problems.map((p) => p.message)).toEqual([
      '"Background" is not a rule heading ("## <rule-id>: <title>"); it is ignored.',
      '"Bad_Id" is not a rule id: use lowercase letters, digits and hyphens. The rule is skipped.',
      "Rule ok appears more than once; only the first is used.",
    ]);
  });
});

const source = (files: Record<string, string>, folders: string[]): ConfigSource => ({
  label: "acme/analytics@main",
  readFile: async (p) => files[p] ?? null,
  listFolders: async (dir) => (dir === ".grain/skills" ? folders : []),
});

describe("loadSkills", () => {
  it("loads each skill folder by name and reports the ones it cannot use", async () => {
    const loaded = await loadSkills(
      source(
        {
          ".grain/skills/sql-style/SKILL.md": EXAMPLE,
          ".grain/skills/broken/SKILL.md": "no frontmatter",
          ".grain/skills/huge/SKILL.md": skill("x".repeat(70 * 1024), "name: huge\ndescription: d"),
        },
        [".grain/skills/sql-style", ".grain/skills/empty", ".grain/skills/broken", ".grain/skills/huge"],
      ),
    );
    expect(loaded.skills.map((s) => s.name)).toEqual(["sql-style"]);
    expect(loaded.problems).toEqual([
      { skill: "broken", message: expect.stringContaining("frontmatter") },
      { skill: "empty", message: ".grain/skills/empty/SKILL.md is missing." },
      { skill: "huge", message: ".grain/skills/huge/SKILL.md is larger than 64 KB." },
    ]);
  });

  it("finds none when there is no skills folder, and needs a source that lists folders", async () => {
    expect(await loadSkills(source({}, []))).toEqual({ skills: [], problems: [] });
    await expect(loadSkills({ label: "x", readFile: async () => null })).rejects.toThrow(
      "cannot list the folders in x",
    );
  });
});
