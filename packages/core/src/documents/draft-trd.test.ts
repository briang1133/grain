import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { coverage } from "./coverage.ts";
import {
  compileTestStatement,
  draftTrdPrompt,
  readTrdDraft,
  tidyLayout,
  type TrdDraftInput,
} from "./draft-trd.ts";
import { checkLayouts, layoutBlock, layoutBlocks } from "./layouts.ts";
import { parsePrd } from "./prd.ts";
import { checkTrd, emptyTrd, parseTrd, renderTrd } from "./trd.ts";

const examples = join(import.meta.dirname, "../../../../examples/sample-issue");
const prd = parsePrd(readFileSync(join(examples, "prd.md"), "utf8")).prd;
const sample = () => parse(readFileSync(join(examples, "layout.yml"), "utf8")) as Record<string, unknown>;

const input = (): TrdDraftInput => ({
  issueKey: "GR-12",
  title: "Payer adjudication timeliness mart",
  kind: "model",
  prd,
  tables: [
    { name: "workspace.dental_claims.fact_claim", comment: "", columns: [] },
    { name: "workspace.dental_claims.dim_organization", comment: "", columns: [] },
  ],
  models: [{ name: "stg_claims", path: "pipelines/stg_claims.sql", columns: [], reads: [] }],
  current: { ...emptyTrd(), extra: [{ heading: "Notes", body: "Kept." }] },
});

const reply = (models: unknown[] = [sample()], over: Record<string, unknown> = {}) =>
  JSON.stringify({
    summary: "One mart. [R1]",
    changes: "Add pipelines/mart_payer_adjudication_monthly.sql. [R1, R2]",
    models,
    verification: "Tests per requirement. [R3]",
    maintenance: "Data team owns it.",
    openDecisions: "",
    tasks: "- Write the query.",
    ...over,
  });

describe("the design agent's prompt", () => {
  it("fences the PRD, tables and repo models as data and lists every requirement ID", () => {
    const p = draftTrdPrompt(input(), "n1");
    expect(p.system).toContain("lines that read DATA-n1");
    expect(p.system).toContain("Every requirement (R1, R2, R3, R4, R5)");
    expect(p.system).toContain("never {{ ... }}");
    expect(p.user.split("\n").filter((l) => l === "DATA-n1")).toHaveLength(14);
    expect(p.user).toContain("stg_claims (pipelines/stg_claims.sql)");
  });
});

const q = (n: number) => ({ question: `Decision ${n}?`, recommendation: `Option ${n}.` });

describe("reading the design agent's reply", () => {
  it("reads the decisions it could not make alone, at most three, and puts made ones in the prompt (M5 task 6)", () => {
    const read = readTrdDraft(reply([sample()], { questions: [q(1), q(2), q(3), q(4)] }), input());
    expect(read.ok && read.draft.questions).toEqual([q(1), q(2), q(3)]);
    const bad = readTrdDraft(reply([sample()], { questions: [{ question: "No recommendation?" }] }), input());
    expect(bad.ok && bad.draft.questions).toEqual([]);
    const p = draftTrdPrompt(
      {
        ...input(),
        decisions: { answered: [{ question: "Count voids?", answer: "No." }], open: ["Which month?"] },
      },
      "n1",
    );
    expect(p.user).toContain("- Count voids?\n  Decided: No.");
    expect(p.user).toContain("- Which month?");
  });

  it("carries the criteria from the PRD, puts each layout in Proposed changes, and keeps extra sections", () => {
    const read = readTrdDraft(reply(), input());
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.draft.problems).toEqual([]);
    const trd = read.draft.trd;
    expect(trd.criteria.map((c) => c.id)).toEqual(["R1", "R2", "R3", "R4", "R5"]);
    expect(trd.decisions).toBe("None.");
    expect(trd.extra).toEqual([{ heading: "Notes", body: "Kept." }]);
    expect(trd.changes).toContain(
      "### Model `mart_payer_adjudication_monthly`\n\n```yaml grain-model\nname: mart_payer_adjudication_monthly",
    );
    // The rendered TRD parses back with the same layout and no problems from it.
    const again = parseTrd(renderTrd(trd, "GR-12", "x")).trd;
    expect(layoutBlocks(again.changes).map((b) => b.layout?.name)).toEqual([
      "mart_payer_adjudication_monthly",
    ]);
    expect(checkLayouts(again, trd.criteria)).toEqual([]);
  });

  it("tidies what models habitually get wrong: extra keys, nulls, test names, lower-case types, dbt's {{ this }}", () => {
    const l = sample();
    const cols = l.columns as Record<string, unknown>[];
    cols[0]!.type = "string";
    cols[1]!.tests = [{ type: "not_null", requirement: "R5", description: "named" }];
    cols[4]!.tests = [{ type: "range", requirement: "R3", min: 0, max: null }];
    (l.tests as Record<string, unknown>[])[0]!.name = "R1 row count matches";
    (l.tests as Record<string, unknown>[])[0]!.sql = "SELECT * FROM {{ this }} WHERE false";
    const tidy = tidyLayout(l) as Record<string, unknown>;
    const tests = tidy.tests as Record<string, unknown>[];
    expect(tests[0]).toMatchObject({
      name: "r1_row_count_matches",
      sql: "SELECT * FROM mart_payer_adjudication_monthly WHERE false",
    });
    expect((tidy.columns as Record<string, unknown>[])[0]!.type).toBe("STRING");
    expect((tidy.columns as Record<string, unknown>[])[4]!.tests).toEqual([
      { type: "range", requirement: "R3", min: 0 },
    ]);
    const read = readTrdDraft(reply([l]), input());
    expect(read.ok && read.draft.problems).toEqual([]);
  });

  it("reports layouts that do not fit, unknown sources, tests of requirements not in the PRD, and requirements nothing tests", () => {
    const l = sample();
    l.sources = ["workspace.other.secret_table"];
    l.tests = [];
    (l.columns as Record<string, unknown>[]).forEach((c) => (c.tests = []));
    (l.keys as Record<string, unknown>).requirement = "R9";
    const read = readTrdDraft(reply([l, { name: "Bad Name" }]), input());
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.draft.problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Model layout 2: /),
        "mart_payer_adjudication_monthly reads workspace.other.secret_table, which is neither a table the PRD names nor a model.",
        "mart_payer_adjudication_monthly has a test for R9, which is not in the PRD.",
        "No test, measure or widget proves R1.",
        "No test, measure or widget proves R5.",
      ]),
    );
  });

  it("reports tests that can never pass: a relationship to its own model, and counts listed with UNION ALL", () => {
    const l = sample();
    (l.columns as Record<string, unknown>[])[4]!.tests = [
      {
        type: "relationship",
        requirement: "R3",
        to: "mart_payer_adjudication_monthly",
        column: "median_days_to_adjudication",
      },
    ];
    (l.tests as Record<string, unknown>[])[0]!.sql =
      "SELECT COUNT(*) FROM mart_payer_adjudication_monthly UNION ALL SELECT COUNT(*) FROM workspace.dental_claims.fact_claim";
    const read = readTrdDraft(reply([l]), input());
    expect(read.ok && read.draft.problems).toEqual([
      "mart_payer_adjudication_monthly.median_days_to_adjudication has a relationship test against its own model; test against another table's key, or use a model test.",
      "mart_payer_adjudication_monthly test row_count_matches_fact_claim lists values with UNION ALL, so it always returns rows and always fails; compare them with WHERE expected <> actual.",
    ]);
  });

  it("asks again for a relationship test against a table it does not name in full", () => {
    const l = sample();
    (l.columns as Record<string, unknown>[])[0]!.tests = [
      { type: "relationship", requirement: "R5", to: "dim_organization", column: "organization_id" },
    ];
    const read = readTrdDraft(reply([l]), input());
    expect(read.ok && read.draft.problems).toContain(
      "mart_payer_adjudication_monthly.payer_organization_id has a relationship test against dim_organization, which is neither a table the PRD names nor a model; name the table in full, as the tables are listed.",
    );
  });

  it("splits a section the model double-escaped back into lines, and leaves real line breaks alone", () => {
    const read = readTrdDraft(
      reply([sample()], {
        tasks: "- Update the file.\\n- Run the tests.",
        verification: "Tests per requirement. [R3]\nA literal \\n stays.",
      }),
      input(),
    );
    if (!read.ok) throw new Error(read.error);
    expect(read.draft.trd.tasks).toBe("- Update the file.\n- Run the tests.");
    expect(read.draft.trd.verification).toBe("Tests per requirement. [R3]\nA literal \\n stays.");
  });

  it("refuses replies that are not JSON or have no models", () => {
    expect(readTrdDraft("Here is the design.", input())).toEqual({
      ok: false,
      error: "The model's reply was not JSON.",
    });
    expect(readTrdDraft(reply([]), input())).toMatchObject({
      ok: false,
      error: "The model's reply has no model layout, no metric view layout and no dashboard spec.",
    });
  });
});

const view = (over: Record<string, unknown> = {}) => ({
  name: "payer_adjudication_metrics",
  description: "Adjudication timeliness by payer.",
  source: "workspace.dental_claims.fact_claim",
  joins: [
    {
      name: "payer",
      source: "Workspace.dental_claims.dim_organization",
      on: "source.payer_id = payer.organization_id",
    },
  ],
  dimensions: [
    { name: "claim_month", expr: "DATE_TRUNC('MONTH', source.submitted_at)", description: "Month." },
    { name: "payer_name", expr: "payer.name", description: null },
  ],
  measures: [
    {
      name: "claim_count",
      expr: "COUNT(1)",
      description: "Claims.",
      requirements: ["R1", "R2", "R3", "R4", "R5"],
      extra: 1,
    },
  ],
  compare_by: ["claim_month"],
  materialization: null,
  ...over,
});

describe("metric view layouts in the design agent's reply", () => {
  it("asks for metric views on a metric view issue, and fences the repo's metric views as data", () => {
    const p = draftTrdPrompt(
      {
        ...input(),
        kind: "metric_view",
        metricViews: [
          { name: "claims_trend_metrics", path: "metric_views/claims_trend_metrics.yml", layout: null },
        ],
      },
      "n1",
    );
    expect(p.system).toContain("This issue is a metric view");
    expect(p.system).toContain('"metricViews": [metric view layout]');
    expect(p.user).toContain(
      "claims_trend_metrics (metric_views/claims_trend_metrics.yml)\n- not a file Grain can edit yet",
    );
    expect(draftTrdPrompt(input(), "n1").system).toContain("Give a metric view layout only when");
  });

  it("tidies and validates each view, counts its measures toward coverage, and puts it in Proposed changes", () => {
    const read = readTrdDraft(reply([], { metricViews: [view()] }), input());
    if (!read.ok) throw new Error(read.error);
    expect(read.draft.problems).toEqual([]);
    expect(read.draft.layouts).toEqual([]);
    expect(read.draft.metricViews[0]!.joins[0]!.source).toBe("workspace.dental_claims.dim_organization");
    expect(read.draft.trd.changes).toContain(
      "### Metric view `payer_adjudication_metrics`\n\n```yaml grain-metric-view\n",
    );
    expect(checkTrd(read.draft.trd, prd.requirements).filter((p) => p.severity === "error")).toEqual([]);
  });

  it("reports unknown tables, a missing compare_by, foreign requirements and invalid views", () => {
    const read = readTrdDraft(
      reply([sample()], {
        metricViews: [
          view({
            source: "workspace.other.t",
            compare_by: [],
            measures: [{ name: "n", expr: "COUNT(1)", description: "N.", requirements: ["R9"] }],
          }),
          view({ name: "Bad Name" }),
        ],
      }),
      input(),
    );
    if (!read.ok) throw new Error(read.error);
    expect(read.draft.problems).toEqual(
      expect.arrayContaining([
        "Metric view payer_adjudication_metrics reads workspace.other.t, which is not a table the PRD names; use one of the tables listed.",
        "Metric view payer_adjudication_metrics has no compare_by dimension; name one to three dimensions to compare with prod by.",
        "Metric view payer_adjudication_metrics has a measure for R9, which is not in the PRD.",
        expect.stringMatching(/^Metric view layout 2: name /),
      ]),
    );
  });
});

describe("compiling a layout's test", () => {
  it("stands an empty, typed model in for the real one and asks for no rows", () => {
    const read = readTrdDraft(reply(), input());
    if (!read.ok) throw new Error(read.error);
    const l = read.draft.layouts[0]!;
    const sql = compileTestStatement(
      l,
      "SELECT * FROM mart_payer_adjudication_monthly WHERE p90_days_to_adjudication < 0;",
    );
    expect(sql.split("\n")[0]).toMatch(
      /^WITH mart_payer_adjudication_monthly AS \(SELECT CAST\(NULL AS STRING\) AS payer_organization_id, .*CAST\(NULL AS DECIMAL\(18,2\)\) AS paid_amount WHERE false\)$/,
    );
    expect(sql.split("\n").slice(1)).toEqual([
      "SELECT * FROM (",
      "SELECT * FROM mart_payer_adjudication_monthly WHERE p90_days_to_adjudication < 0",
      ") AS grain_check LIMIT 0",
    ]);
  });
});

describe("layouts in a TRD", () => {
  const withLayout = (layout: Record<string, unknown>) => {
    const read = readTrdDraft(reply([layout]), input());
    if (!read.ok) throw new Error(read.error);
    return read.draft.trd;
  };

  it("checks a TRD's layouts against the PRD: invalid YAML, duplicate models and untested requirements are errors", () => {
    const trd = withLayout(sample());
    trd.changes += `\n\n${layoutBlock(parse(readFileSync(join(examples, "layout.yml"), "utf8")))}\n\n\`\`\`yaml grain-model\nname: [unclosed\n\`\`\``;
    const messages = checkTrd(trd, trd.criteria).map((p) => p.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        "mart_payer_adjudication_monthly has two model layouts.",
        expect.stringMatching(/^Model layout 3 is not valid YAML/),
      ]),
    );
  });

  it("counts a layout's tests as coverage, without any [R] tag", () => {
    const trd = { ...withLayout(sample()), summary: "No tags.", changes: "", verification: "No tags." };
    trd.changes = layoutBlock(parse(readFileSync(join(examples, "layout.yml"), "utf8")));
    const cov = coverage(prd.requirements, trd, null);
    expect(cov.every((c) => c.state === "covered")).toBe(true);
    expect(cov.find((c) => c.id === "R5")!.locations[0]!.text).toContain(
      "payer_organization_id relationship test",
    );
  });
});
