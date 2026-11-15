import { describe, expect, it } from "vitest";
import { buildHello } from "./hello.ts";

describe("buildHello", () => {
  it("reports the user, commit, Lakebase check and engines", () => {
    expect(
      buildHello({
        user: "ana@example.com",
        commit: "abc1234",
        lakebase: { ok: true, role: "app-sp" },
        database: { state: "ready", version: 1 },
        engines: ["lakeflow"],
      }),
    ).toEqual({
      app: "grain",
      user: "ana@example.com",
      commit: "abc1234",
      lakebase: { ok: true, role: "app-sp" },
      database: { state: "ready", version: 1 },
      engines: ["lakeflow"],
    });
  });

  it("falls back when the user header and commit are missing", () => {
    const hello = buildHello({
      user: undefined,
      commit: "",
      lakebase: { ok: false, error: "x" },
      database: { state: "pending" },
      engines: [],
    });
    expect(hello.user).toBeNull();
    expect(hello.commit).toBe("local");
  });
});
