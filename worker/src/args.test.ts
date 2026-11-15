import { describe, expect, it } from "vitest";
import { parseStageArgs } from "./args.ts";

describe("parseStageArgs", () => {
  it("parses a complete set of arguments", () => {
    expect(parseStageArgs(["--run-id=r1", "--issue-id=GR-7", "--stage=build"])).toEqual({
      runId: "r1",
      issueId: "GR-7",
      stage: "build",
    });
  });

  it("rejects an unknown stage", () => {
    expect(() => parseStageArgs(["--run-id=r1", "--issue-id=GR-7", "--stage=deploy"])).toThrow(
      'Unknown stage "deploy"',
    );
  });

  it("rejects a missing argument", () => {
    expect(() => parseStageArgs(["--run-id=r1", "--stage=build"])).toThrow("Missing --issue-id.");
  });
});
