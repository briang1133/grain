import { describe, expect, it } from "vitest";
import { isIssueKind, issueKey, parseIssueKey } from "./index.ts";

describe("issue keys", () => {
  it("round-trips an id", () => {
    expect(issueKey(12)).toBe("GR-12");
    expect(parseIssueKey("GR-12")).toBe(12);
    expect(parseIssueKey("gr-12")).toBe(12);
  });

  it("rejects anything that is not a key", () => {
    for (const text of ["12", "GR-", "GR-0", "GR-012", "XX-1", "GR-1; drop", "GR-99999999999999999"]) {
      expect(parseIssueKey(text)).toBeNull();
    }
  });
});

describe("issue kinds", () => {
  it("includes fix", () => {
    expect(isIssueKind("fix")).toBe(true);
    expect(isIssueKind("refactor")).toBe(false);
  });
});
