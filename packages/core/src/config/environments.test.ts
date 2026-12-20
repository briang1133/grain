import { describe, expect, it } from "vitest";
import { devSchemaFor, isDevSchema, prodLocation } from "./environments.ts";
import type { Environments } from "./schema.ts";

const byCatalog: Environments = {
  dev: { catalog: "dev", schema_prefix: "grain_dev", reader_groups: [] },
  prod: { catalog: "prod" },
};
const bySchema: Environments = {
  dev: { catalog: "workspace", schema_prefix: "grain_dev", reader_groups: [] },
  prod: { catalog: "workspace", schema: "dental_claims" },
};

describe("devSchemaFor", () => {
  it("names a per-issue schema in the dev catalog", () => {
    expect(devSchemaFor(bySchema, "GR-12")).toEqual({ catalog: "workspace", schema: "grain_dev_gr_12" });
    expect(devSchemaFor(byCatalog, "GR-12")).toEqual({ catalog: "dev", schema: "grain_dev_gr_12" });
  });

  it("reduces any issue text to a safe identifier", () => {
    expect(devSchemaFor(bySchema, "x`; DROP SCHEMA prod; --").schema).toBe("grain_dev_x_drop_schema_prod");
    expect(devSchemaFor(bySchema, "  Ünïcode 42 ").schema).toBe("grain_dev_n_code_42");
  });

  it("keeps long issue ids to a readable length", () => {
    const { schema } = devSchemaFor(bySchema, "a".repeat(300));
    expect(schema).toBe(`grain_dev_${"a".repeat(40)}`);
  });

  it("refuses an issue id with nothing usable in it", () => {
    expect(() => devSchemaFor(bySchema, "--- !!")).toThrow("has no letters or digits");
  });
});

describe("isDevSchema", () => {
  it("recognizes Grain's per-issue schemas and nothing else", () => {
    expect(isDevSchema(bySchema, { catalog: "workspace", schema: "grain_dev_gr_12" })).toBe(true);
    expect(isDevSchema(bySchema, { catalog: "workspace", schema: "dental_claims" })).toBe(false);
    expect(isDevSchema(bySchema, { catalog: "other", schema: "grain_dev_gr_12" })).toBe(false);
  });
});

describe("prodLocation", () => {
  it("returns the prod catalog and schema when there is one", () => {
    expect(prodLocation(bySchema)).toEqual({ catalog: "workspace", schema: "dental_claims" });
    expect(prodLocation(byCatalog)).toEqual({ catalog: "prod", schema: null });
  });
});
