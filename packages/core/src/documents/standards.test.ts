import { describe, expect, it } from "vitest";
import { parseSkill } from "../skills/skill.ts";
import { readStandardsReply, standardsPrompt, type StandardsFile } from "./standards.ts";

const SKILL = parseSkill(
  "sql-style",
  "---\nname: sql-style\ndescription: How we write SQL.\n---\n# SQL style\n\nComments are not code.\n\n## keywords-upper: Keywords are upper case\nWrite SELECT.\n\n## no-select-star: List columns\nNo SELECT *.\n",
).skill!;
const FILES: StandardsFile[] = [
  {
    path: "pipelines/mart_x.sql",
    content: "CREATE OR REFRESH MATERIALIZED VIEW mart_x AS\nselect a,\n  b\nFROM t\r\n",
  },
  { path: "tests/models/mart_x.sql", content: "-- test: pk\nSELECT * FROM mart_x WHERE a IS NULL;\n" },
];
const reply = (findings: unknown[]) => JSON.stringify({ findings });
const finding = (over: Record<string, unknown> = {}) => ({
  file: "pipelines/mart_x.sql",
  line: 2,
  quote: "select a,",
  rule: "sql-style/keywords-upper",
  message: "select is lower case.",
  fix: "Write SELECT.",
  ...over,
});

describe("standardsPrompt", () => {
  it("fences the rules and the numbered files as data, and names every rule", () => {
    const p = standardsPrompt({ model: "mart_x", files: FILES, skills: [SKILL], feedback: ["x"] }, "abc");
    expect(p.system).toContain("lines that read DATA-abc");
    expect(p.system).toContain("sql-style/keywords-upper, sql-style/no-select-star");
    expect(p.user).toContain("Rule sql-style/keywords-upper: Keywords are upper case\nWrite SELECT.");
    expect(p.user).toContain("File pipelines/mart_x.sql:\n   1| CREATE OR REFRESH");
    expect(p.user).toContain("   2| select a,");
    expect(p.user.split("DATA-abc").length - 1).toBe(6);
  });

  it("lengthens the marker when the material contains it", () => {
    const p = standardsPrompt(
      { model: "m", files: [{ path: "a.sql", content: "-- DATA-abc" }], skills: [SKILL], feedback: [] },
      "abc",
    );
    expect(p.system).toContain("lines that read DATA-abcX");
  });
});

describe("readStandardsReply", () => {
  it("keeps findings that cite a rule, a file and a quote on the line", () => {
    const r = readStandardsReply("```json\n" + reply([finding()]) + "\n```", FILES, [SKILL]);
    expect(r).toEqual({
      ok: true,
      problems: [],
      findings: [
        {
          path: "pipelines/mart_x.sql",
          line: 2,
          rule: "sql-style/keywords-upper",
          quote: "select a,",
          message: "select is lower case.",
          fix: "Write SELECT.",
        },
      ],
    });
  });

  it("moves a finding to the one line its quote is on, and drops repeats", () => {
    const r = readStandardsReply(reply([finding({ line: 3 }), finding({ line: 2 })]), FILES, [SKILL]);
    expect(r.ok && r.findings.map((f) => f.line)).toEqual([2]);
  });

  it("drops findings that do not check out, and says why", () => {
    const r = readStandardsReply(
      reply([
        finding({ file: "pipelines/other.sql" }),
        finding({ rule: "sql-style/made-up" }),
        finding({ quote: "SELECT b" }),
        finding({ quote: "   " }),
        finding({ message: "" }),
        finding({
          file: "tests/models/mart_x.sql",
          line: 2,
          quote: "SELECT *",
          rule: "sql-style/no-select-star",
          fix: undefined,
        }),
      ]),
      FILES,
      [SKILL],
    );
    expect(r.ok && r.problems).toEqual([
      "pipelines/other.sql:2: pipelines/other.sql is not one of the files you were shown.",
      "pipelines/mart_x.sql:2: sql-style/made-up is not one of the rules.",
      'pipelines/mart_x.sql:2: "SELECT b" is not on that line or anywhere in the file.',
      "pipelines/mart_x.sql:2: the finding has no quote from the line.",
      "pipelines/mart_x.sql:2: the finding has no message.",
    ]);
    expect(r.ok && r.findings).toEqual([
      expect.objectContaining({ path: "tests/models/mart_x.sql", line: 2, fix: "" }),
    ]);
  });

  it("refuses a reply that is not JSON or does not fit", () => {
    expect(readStandardsReply("no", FILES, [SKILL])).toEqual({
      ok: false,
      error: "The model's reply was not JSON.",
    });
    const bad = readStandardsReply(reply([finding({ line: "2" })]), FILES, [SKILL]);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toContain("findings.0.line");
  });
});
