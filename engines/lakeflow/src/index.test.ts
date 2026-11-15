import { createEngineRegistry } from "@grain/core";
import { describe, expect, it } from "vitest";
import { lakeflowEngine, NotImplementedYetError } from "./index.ts";

describe("lakeflowEngine", () => {
  it("registers under the id lakeflow", () => {
    expect(createEngineRegistry([lakeflowEngine]).get("lakeflow")).toBe(lakeflowEngine);
  });

  it("fails loudly for operations not built yet", async () => {
    await expect(lakeflowEngine.build({ issueId: "GR-1", catalog: "c", schema: "s" }, [])).rejects.toThrow(
      NotImplementedYetError,
    );
  });
});
