import { describe, expect, it } from "vitest";
import { createEngineRegistry, UnknownEngineError, type Engine } from "./engine.ts";

const fakeEngine = (id: string): Engine => ({
  id,
  scaffold: async () => [],
  build: async () => [],
  test: async () => [],
  diff: async () => [],
  describe: async (_ctx, asset) => ({
    asset,
    description: "",
    columns: [],
    keys: [],
    upstream: [],
    downstream: [],
  }),
  teardown: async () => [],
  lineage: async () => [],
  deployResources: async () => [],
});

describe("createEngineRegistry", () => {
  it("returns a registered engine by id", () => {
    const registry = createEngineRegistry([fakeEngine("lakeflow")]);
    expect(registry.get("lakeflow").id).toBe("lakeflow");
    expect(registry.ids()).toEqual(["lakeflow"]);
  });

  it("names the known engines when an id is unknown", () => {
    const registry = createEngineRegistry([fakeEngine("lakeflow")]);
    expect(() => registry.get("dbt")).toThrow(UnknownEngineError);
    expect(() => registry.get("dbt")).toThrow('Unknown engine "dbt". Known engines: lakeflow.');
  });

  it("rejects the same id registered twice", () => {
    expect(() => createEngineRegistry([fakeEngine("lakeflow"), fakeEngine("lakeflow")])).toThrow(
      'Engine "lakeflow" is registered twice.',
    );
  });
});
