import type { EngineContext } from "@grain/core";
import { describe, expect, it } from "vitest";
import { teardownDev } from "./teardown.ts";

const target = { issueKey: "GR-7", catalog: "workspace", schema: "grain_dev_gr_7" };

const notFound = () => Object.assign(new Error("gone"), { status: 404, code: "RESOURCE_DOES_NOT_EXIST" });

function workspace(existing: boolean) {
  const calls: string[] = [];
  return {
    calls,
    ctx: {
      paths: { pipelines: "pipelines", modelTests: "tests/models", resources: "resources" },
      files: { readFile: async () => null, listFiles: async () => [] },
      workspace: {
        call: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
          calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
          if (path === "/api/2.0/preview/scim/v2/Me") return { userName: "sp-1" } as T;
          if (method === "GET" && path.startsWith("/api/2.0/pipelines"))
            return {
              statuses: existing
                ? [
                    { pipeline_id: "p1", name: "grain-dev-gr-7" },
                    { pipeline_id: "p2", name: "grain-dev-gr-70" },
                  ]
                : [],
            } as T;
          if (!existing) throw notFound();
          return {} as T;
        },
      },
    } satisfies EngineContext,
  };
}

describe("teardown", () => {
  it("removes the issue's own pipeline, its uploaded sources and its schema with its tables", async () => {
    const { ctx, calls } = workspace(true);
    expect(await teardownDev(ctx, target)).toEqual([
      "pipeline grain-dev-gr-7",
      "build files /Workspace/Users/sp-1/.grain/builds/gr-7",
      "schema workspace.grain_dev_gr_7",
    ]);
    expect(calls).toContain("DELETE /api/2.0/pipelines/p1");
    // Only the exact name: GR-70's pipeline is another issue's.
    expect(calls.some((c) => c.includes("p2"))).toBe(false);
    expect(calls).toContain(
      'POST /api/2.0/workspace/delete {"path":"/Workspace/Users/sp-1/.grain/builds/gr-7","recursive":true}',
    );
    expect(calls).toContain("DELETE /api/2.1/unity-catalog/schemas/workspace.grain_dev_gr_7?force=true");
  });

  it("can run again: what is already gone is not an error", async () => {
    expect(await teardownDev(workspace(false).ctx, target)).toEqual([]);
  });

  it("stops on any other error", async () => {
    const { ctx } = workspace(true);
    const ws = ctx.workspace;
    ctx.workspace = {
      call: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
        if (path.startsWith("/api/2.1/unity-catalog/schemas"))
          throw Object.assign(new Error("denied"), { status: 403, code: "PERMISSION_DENIED" });
        return ws.call<T>(method, path, body);
      },
    };
    await expect(teardownDev(ctx, target)).rejects.toThrow("denied");
  });
});
