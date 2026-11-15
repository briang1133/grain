import { describe, expect, it } from "vitest";
import { specPath } from "./index.ts";
import { checkPrd, emptyPrd, nextRequirementId, parsePrd, renderPrd, type Prd } from "./prd.ts";

const SAMPLE = `# PRD for GR-12: Payer payment timeliness mart

## Business case

Finance cannot compare how quickly payers pay.

## Users and decisions

| Hat | Who | Decision |
|---|---|---|
| Decision-maker | Finance lead | Which payers to escalate |

## Metric definition

**Days to payment**: calendar days from accepted to paid.

## Requirements

Each requirement has an ID.

### R1. One row per payer, plan and month

Accepted when: no duplicate payer, plan and month combinations

### R2. Voided and reversed claims are excluded

Accepted when: paid claim count matches the fact table

Applies to both 835 and 837 sources.

## Out of scope

- Denied claims

## Questions settled

- Average or median? Median and 90th percentile.
`;

describe("PRD format", () => {
  it("parses every section and the requirements with their IDs and checks", () => {
    const { prd, problems } = parsePrd(SAMPLE);
    expect(problems).toEqual([]);
    expect(prd.businessCase).toBe("Finance cannot compare how quickly payers pay.");
    expect(prd.users).toContain("| Decision-maker | Finance lead |");
    expect(prd.requirementsIntro).toBe("Each requirement has an ID.");
    expect(prd.requirements).toEqual([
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
        notes: "Applies to both 835 and 837 sources.",
      },
    ]);
    expect(prd.outOfScope).toBe("- Denied claims");
  });

  it("renders the same file it parsed", () => {
    const { prd } = parsePrd(SAMPLE);
    expect(renderPrd(prd, "GR-12", "Payer payment timeliness mart")).toBe(SAMPLE);
  });

  it("round-trips a PRD built in the editor", () => {
    const prd: Prd = {
      ...emptyPrd(),
      businessCase: "Line one\n\nLine two",
      requirements: [{ id: "R3", text: "Multi\nline text", acceptance: "  checked  ", notes: "" }],
    };
    const once = renderPrd(prd, "GR-1", "T");
    expect(renderPrd(parsePrd(once).prd, "GR-1", "T")).toBe(once);
    expect(parsePrd(once).prd.requirements[0]).toMatchObject({
      text: "Multi line text",
      acceptance: "checked",
    });
  });

  it("keeps headings people type in prose from starting new sections", () => {
    const prd: Prd = { ...emptyPrd(), businessCase: "# Big\n## Also big\ntext", requirements: [] };
    const md = renderPrd(prd, "GR-1", "T");
    const back = parsePrd(md).prd;
    expect(back.businessCase).toBe("### Big\n### Also big\ntext");
    expect(back.extra).toEqual([]);
  });

  it("ignores headings inside code blocks", () => {
    const md = SAMPLE.replace("- Denied claims", "```\n## Not a section\n### R9. not a requirement\n```");
    const { prd, problems } = parsePrd(md);
    expect(problems).toEqual([]);
    expect(prd.outOfScope).toContain("## Not a section");
  });

  it("accepts common variants of requirement headings and acceptance lines", () => {
    const md = SAMPLE.replace("### R1. One row", "### R1: One row").replace(
      "Accepted when: no duplicate",
      "**Accepted when:** no duplicate",
    );
    expect(parsePrd(md).prd.requirements[0]).toMatchObject({
      id: "R1",
      acceptance: "no duplicate payer, plan and month combinations",
    });
  });

  it("reports what does not fit, without throwing or losing text", () => {
    const md = SAMPLE.replace("### R2.", "### Second requirement").replace(
      "## Out of scope",
      "## Risks\n\nSome risk\n\n## Out of scope",
    );
    const { prd, problems } = parsePrd(md);
    expect(problems.map((p) => p.severity)).toEqual(["error", "warning"]);
    expect(prd.requirements).toHaveLength(1);
    expect(prd.requirements[0]!.notes).toContain("### Second requirement");
    expect(prd.extra).toEqual([{ heading: "Risks", body: "Some risk" }]);
    expect(renderPrd(prd, "GR-12", "T")).toContain("## Risks\n\nSome risk");
  });

  it("parses an empty file as an empty PRD with its gaps listed", () => {
    const { prd, problems } = parsePrd("");
    expect(prd).toEqual(emptyPrd());
    expect(problems.filter((p) => p.severity === "error").length).toBe(6);
  });
});

describe("PRD checks", () => {
  it("needs every section, at least one requirement, and an acceptance check on each", () => {
    const { prd } = parsePrd(SAMPLE);
    expect(checkPrd(prd)).toEqual([]);
    prd.requirements.push({ id: "R2", text: "dup", acceptance: "", notes: "" });
    expect(checkPrd(prd).map((p) => p.message)).toEqual([
      "R2 is used by more than one requirement.",
      "R2 has no acceptance check.",
    ]);
  });
});

describe("requirement IDs", () => {
  it("never reuses an ID", () => {
    expect(nextRequirementId([])).toBe("R1");
    expect(nextRequirementId([{ id: "R1" }, { id: "R4" }])).toBe("R5");
  });
});

describe("spec paths", () => {
  it("puts each issue's documents in its own folder", () => {
    expect(specPath("specs", "GR-12", "prd")).toBe("specs/GR-12/prd.md");
    expect(specPath("docs/specs/", "GR-1", "trd")).toBe("docs/specs/GR-1/trd.md");
  });
});
