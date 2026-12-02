// The second sample PRD, for a mart that is not on the analytics repo's main branch, must stay valid
// in Grain's PRD format, so it can be pasted in and signed off (M2 criterion 1).
import { readFileSync } from "node:fs";
import { checkPrd, parsePrd } from "@grain/core/documents";
import { describe, expect, it } from "vitest";

const markdown = readFileSync(new URL("./prd.md", import.meta.url), "utf8");

describe("the new-mart sample PRD", () => {
  const { prd, problems } = parsePrd(markdown);

  it("parses with no problems and is ready to sign off", () => {
    expect(problems).toEqual([]);
    expect(checkPrd(prd)).toEqual([]);
  });

  it("has five requirements, each with an acceptance check", () => {
    expect(prd.requirements.map((r) => r.id)).toEqual(["R1", "R2", "R3", "R4", "R5"]);
    expect(prd.requirements.every((r) => r.acceptance.length > 20)).toBe(true);
  });
});
