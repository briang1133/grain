import { describe, expect, it } from "vitest";
import { carryCriteria, checkTrd, emptyTrd, parseTrd, renderTrd, requirementTags, type Trd } from "./trd.ts";

const SAMPLE = `# TRD for GR-12: Payer payment timeliness mart

## Summary

A monthly mart of how long each payer takes to pay.

## Acceptance criteria

- R1. One row per payer, plan and month
  Accepted when: no duplicate payer, plan and month combinations
- R2. Voided and reversed claims are excluded
  Accepted when: paid claim count matches the fact table

## Proposed changes

- new \`pipelines/mart/payer_payment_timeliness.sql\`: one row per payer, plan and month [R1]
- changed \`pipelines/core/fact_claim_payment.sql\`: excludes voids [R2]

## Verification plan

- Unique test on the mart key [R1]
- Reconciliation of paid claim counts [R1, R2]

## Maintenance plan

Owner: data team. Freshness check daily.

## Open decisions

None.

## Task plan

1. Extend the fact table
2. Build the mart
`;

const PRD_REQS = [
  {
    id: "R1",
    text: "One row per payer, plan and month",
    acceptance: "no duplicate payer, plan and month combinations",
    notes: "",
  },
  {
    id: "R2",
    text: "Voided and reversed claims are excluded",
    acceptance: "paid claim count matches the fact table",
    notes: "",
  },
];

describe("TRD format", () => {
  it("parses the sections and the carried criteria", () => {
    const { trd, problems } = parseTrd(SAMPLE);
    expect(problems).toEqual([]);
    expect(trd.criteria).toEqual(carryCriteria(PRD_REQS));
    expect(trd.summary).toBe("A monthly mart of how long each payer takes to pay.");
    expect(trd.tasks).toBe("1. Extend the fact table\n2. Build the mart");
  });

  it("renders the same file it parsed", () => {
    expect(renderTrd(parseTrd(SAMPLE).trd, "GR-12", "Payer payment timeliness mart")).toBe(SAMPLE);
  });

  it("round-trips a TRD built in the editor", () => {
    const trd: Trd = {
      ...emptyTrd(),
      summary: "## not a section\ntext",
      criteria: [{ id: "R4", text: "a\nb", acceptance: "" }],
    };
    const once = renderTrd(trd, "GR-1", "T");
    expect(renderTrd(parseTrd(once).trd, "GR-1", "T")).toBe(once);
    expect(parseTrd(once).trd).toMatchObject({
      summary: "### not a section\ntext",
      criteria: [{ id: "R4", text: "a b", acceptance: "" }],
    });
  });

  it("reports stray lines in the criteria and unknown sections without losing the sections", () => {
    const md = SAMPLE.replace(
      "## Proposed changes",
      "Some prose\n\n## Risks\n\nA risk\n\n## Proposed changes",
    );
    const { trd, problems } = parseTrd(md);
    expect(problems.filter((p) => p.severity === "warning").map((p) => p.at)).toEqual(["criteria", "Risks"]);
    expect(trd.extra).toEqual([{ heading: "Risks", body: "A risk" }]);
  });
});

describe("requirement tags", () => {
  it("finds every ID in [R1] and [R1, R3] tags, once each", () => {
    expect(requirementTags("a [R1] b [R2, R3]\nc [R1] d [X1] e R4")).toEqual(["R1", "R2", "R3"]);
  });
});

describe("TRD checks", () => {
  it("passes a complete TRD that matches its PRD", () => {
    expect(checkTrd(parseTrd(SAMPLE).trd, PRD_REQS)).toEqual([]);
  });

  it("names criteria that are missing, extra or changed in the PRD", () => {
    const { trd } = parseTrd(SAMPLE);
    const prd = [
      { ...PRD_REQS[0]!, acceptance: "changed" },
      { id: "R3", text: "new", acceptance: "check", notes: "" },
    ];
    expect(checkTrd(trd, prd).map((p) => p.message)).toEqual([
      "R3 is in the PRD but not carried into the TRD.",
      "R1 differs from the PRD: carry it again.",
      "R2 is no longer in the PRD.",
    ]);
  });

  it("warns about tags that point at no criterion, and requires every section", () => {
    const trd = { ...parseTrd(SAMPLE).trd, tasks: "", verification: "Test [R9]" };
    expect(checkTrd(trd).map((p) => `${p.severity}:${p.message}`)).toEqual([
      "error:Task plan is empty.",
      "warning:[R9] is tagged but is not an acceptance criterion.",
    ]);
  });
});
