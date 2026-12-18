import { GRAIN_AGENTS } from "@grain/core";
import { describe, expect, it } from "vitest";
import { AGENTS } from "./index.ts";

describe("the agents catalog", () => {
  it("lists every agent the worker has code for, and no other", () => {
    expect(GRAIN_AGENTS.map((a) => a.name).toSorted()).toEqual([...AGENTS.keys()].toSorted());
  });
});
