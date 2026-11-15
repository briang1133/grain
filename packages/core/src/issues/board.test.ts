import { describe, expect, it } from "vitest";
import {
  ballHolder,
  BOARD_COLUMNS,
  filterFromSearch,
  filterToSearch,
  groupByColumn,
  matchesFilter,
  NO_FILTER,
  type BoardIssue,
} from "./board.ts";

const ME = "ana@example.com";
const issue = (patch: Partial<BoardIssue> = {}): BoardIssue => ({
  stage: "inbox",
  owner: null,
  epicId: null,
  riskTier: "high",
  ...patch,
});

describe("board columns", () => {
  it("has the six stages in lifecycle order, each with its ADLC stage", () => {
    expect(BOARD_COLUMNS.map((c) => `${c.adlcStage}:${c.name}`)).toEqual([
      "Intake:Inbox",
      "Plan:Requirements",
      "Plan:Tech design",
      "Develop:Build",
      "Test:Verify",
      "Deploy:Review and ship",
    ]);
  });

  it("groups issues by stage and leaves done issues off", () => {
    const grouped = groupByColumn([issue(), issue({ stage: "build" }), issue({ stage: "done" })]);
    expect([...grouped.values()].map((list) => list.length)).toEqual([1, 0, 0, 1, 0, 0]);
  });
});

describe("who has the ball", () => {
  it("is an agent while one is working", () => {
    expect(ballHolder(issue({ owner: ME, agentActivity: "Drafting the PRD" }), ME)).toEqual({
      type: "agent",
      status: "Drafting the PRD",
    });
  });

  it("is the owner otherwise, named as you when it is you", () => {
    expect(ballHolder(issue({ owner: "Ana@Example.com" }), ME)).toMatchObject({
      type: "person",
      status: "Waiting on you",
    });
    expect(ballHolder(issue({ owner: "ben@example.com" }), ME)).toMatchObject({
      type: "person",
      status: "Waiting on ben@example.com",
    });
  });

  it("is nobody when the issue has no owner", () => {
    expect(ballHolder(issue(), ME)).toEqual({ type: "nobody", status: "Not triaged yet" });
    expect(ballHolder(issue({ stage: "build" }), ME)).toEqual({ type: "nobody", status: "No owner" });
  });
});

describe("filters", () => {
  it("shows everything with no filter", () => {
    expect(matchesFilter(issue(), NO_FILTER, ME)).toBe(true);
  });

  it("waiting on me keeps only issues whose ball is with me", () => {
    const f = { ...NO_FILTER, waitingOnMe: true };
    expect(matchesFilter(issue({ owner: ME }), f, ME)).toBe(true);
    expect(matchesFilter(issue({ owner: "ben@example.com" }), f, ME)).toBe(false);
    expect(matchesFilter(issue({ owner: ME, agentActivity: "Building" }), f, ME)).toBe(false);
    expect(matchesFilter(issue({ owner: ME }), f, null)).toBe(false);
  });

  it("filters by epic, including no epic", () => {
    expect(matchesFilter(issue({ epicId: 2 }), { ...NO_FILTER, epic: 2 }, ME)).toBe(true);
    expect(matchesFilter(issue({ epicId: 3 }), { ...NO_FILTER, epic: 2 }, ME)).toBe(false);
    expect(matchesFilter(issue(), { ...NO_FILTER, epic: "none" }, ME)).toBe(true);
    expect(matchesFilter(issue({ epicId: 2 }), { ...NO_FILTER, epic: "none" }, ME)).toBe(false);
  });

  it("filters by risk", () => {
    expect(matchesFilter(issue({ riskTier: "low" }), { ...NO_FILTER, risk: "high" }, ME)).toBe(false);
    expect(matchesFilter(issue(), { ...NO_FILTER, risk: "high" }, ME)).toBe(true);
  });

  it("round-trips through the URL and ignores junk", () => {
    const f = { waitingOnMe: true, epic: 4, risk: "medium" } as const;
    expect(filterFromSearch(filterToSearch(f))).toEqual(f);
    expect(filterFromSearch(new URLSearchParams("epic=none"))).toEqual({ ...NO_FILTER, epic: "none" });
    expect(filterFromSearch(new URLSearchParams("waiting=you&epic=x1&risk=extreme"))).toEqual(NO_FILTER);
  });
});
