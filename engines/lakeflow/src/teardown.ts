// teardown: remove an issue's dev build when the issue closes (decisions 42 and 64): its pipeline,
// the pipeline SQL copied to the agents' workspace home, and its dev schema with every table in it.
// Checked against the REST reference on 2026-12-18: DELETE /api/2.0/pipelines/{id};
// POST /api/2.0/workspace/delete with recursive; DELETE /api/2.1/unity-catalog/schemas/{full name}
// with force=true, "even if the schema is not empty". Each step tolerates what is already gone.
import type { DevTarget, EngineContext } from "@grain/core";
import { devPipelineName } from "./build.ts";
import { errorCode, homeFolder, platform } from "./platform.ts";

const GONE = new Set([
  "RESOURCE_DOES_NOT_EXIST",
  "NOT_FOUND",
  "SCHEMA_DOES_NOT_EXIST",
  "NOT_FOUND_EXCEPTION",
]);
const gone = (err: unknown) => GONE.has(errorCode(err)) || (err as { status?: number }).status === 404;

export async function teardownDev(ctx: EngineContext, target: DevTarget): Promise<string[]> {
  const { ws } = platform(ctx, "teardown");
  const removed: string[] = [];
  const name = devPipelineName(target.issueKey);
  const { statuses = [] } = await ws.call<{ statuses?: { pipeline_id: string; name: string }[] }>(
    "GET",
    `/api/2.0/pipelines?filter=${encodeURIComponent(`name LIKE '${name}'`)}&max_results=10`,
  );
  for (const p of statuses.filter((s) => s.name === name)) {
    try {
      await ws.call("DELETE", `/api/2.0/pipelines/${p.pipeline_id}`);
      removed.push(`pipeline ${name}`);
    } catch (err) {
      if (!gone(err)) throw err;
    }
  }
  const folder = `${await homeFolder(ws)}/.grain/builds/${target.issueKey.toLowerCase()}`;
  try {
    await ws.call("POST", "/api/2.0/workspace/delete", { path: folder, recursive: true });
    removed.push(`build files ${folder}`);
  } catch (err) {
    if (!gone(err)) throw err;
  }
  const schema = `${target.catalog}.${target.schema}`;
  try {
    await ws.call("DELETE", `/api/2.1/unity-catalog/schemas/${encodeURIComponent(schema)}?force=true`);
    removed.push(`schema ${schema}`);
  } catch (err) {
    if (!gone(err)) throw err;
  }
  return removed;
}
