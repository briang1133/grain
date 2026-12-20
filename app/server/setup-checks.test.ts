import { describe, expect, it } from "vitest";
import type { GrainConfig } from "@grain/core";
import { ApiError, type Api } from "./agent-jobs.ts";
import { workspaceChecks } from "./setup-checks.ts";

const config = {
  analytical: {
    warehouse: "Serverless Starter Warehouse",
    environments: {
      dev: { catalog: "workspace", schema_prefix: "grain_dev", reader_groups: [] },
      prod: { catalog: "workspace", schema: "dental_claims" },
    },
  },
} as unknown as GrainConfig;

function fakeApi(answers: Record<string, unknown>): { api: Api; paths: string[] } {
  const paths: string[] = [];
  const api = (async (_method: string, path: string) => {
    paths.push(path);
    const a = answers[path];
    if (a === undefined) throw new ApiError(404, "NOT_FOUND", `GET ${path}: not found`);
    if (a instanceof Error) throw a;
    return a;
  }) as Api;
  return { api, paths };
}

describe("workspaceChecks", () => {
  it("passes when everything the agents need is there", async () => {
    const { api, paths } = fakeApi({
      "/api/2.0/sql/warehouses": {
        warehouses: [{ id: "abc", name: "Serverless Starter Warehouse", state: "STOPPED" }],
      },
      "/api/2.1/unity-catalog/catalogs/workspace": {},
      "/api/2.1/unity-catalog/schemas/workspace.dental_claims": {},
      "/api/2.0/serving-endpoints/claude": { state: { ready: "READY" } },
    });
    const checks = await workspaceChecks(api, config, "claude");
    expect(checks.map((c) => [c.label, c.ok, c.detail])).toEqual([
      ["SQL warehouse", true, "Serverless Starter Warehouse, stopped"],
      ["Dev catalog", true, "workspace"],
      ["Prod (read only)", true, "workspace.dental_claims"],
      ["Model endpoint", true, "claude, ready"],
    ]);
    expect(paths).toHaveLength(4);
  });

  it("says what is missing and how to fix it", async () => {
    const { api } = fakeApi({
      "/api/2.0/sql/warehouses": { warehouses: [] },
      "/api/2.1/unity-catalog/catalogs/workspace": {},
      "/api/2.1/unity-catalog/schemas/workspace.dental_claims": new ApiError(
        403,
        "PERMISSION_DENIED",
        "denied",
      ),
      "/api/2.0/serving-endpoints/claude": { state: { ready: "NOT_READY" } },
    });
    const checks = await workspaceChecks(api, config, "claude");
    expect(checks.filter((c) => !c.ok).map((c) => c.detail)).toEqual([
      "Serverless Starter Warehouse: not visible to the app's service principal. Grant it CAN USE on the warehouse, or fix analytical.warehouse.",
      "workspace.dental_claims: the app's service principal has no access. Run step 8 of docs/deploy.md with your prod schema.",
      "claude, not ready",
    ]);
    expect((await workspaceChecks(api, config, null))[3]).toMatchObject({
      ok: false,
      detail: expect.stringMatching(/^Not set/),
    });
  });
});
