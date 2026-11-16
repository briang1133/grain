// build: build an issue's models in its own dev schema with its own pipeline (issue #25,
// decision 42). The branch's pipeline SQL is copied to a content-hashed folder in the agents'
// workspace home, the issue's serverless pipeline is created or pointed at it, and one triggered
// update runs. Each model's outcome comes from the update's flow events.
import { createHash } from "node:crypto";
import type { AssetRef, BuildResult, DevTarget, EngineContext, EngineWorkspace } from "@grain/core";
import { errorCode, homeFolder, platform } from "./platform.ts";

/** The issue's pipeline: one per issue, never shared. */
export const devPipelineName = (issueKey: string) => `grain-dev-${issueKey.toLowerCase()}`;

const UPDATE_DONE = new Set(["COMPLETED", "FAILED", "CANCELED"]);

interface PipelineEvent {
  event_type?: string;
  level?: string;
  message?: string;
  origin?: { update_id?: string; flow_name?: string; dataset_name?: string };
  error?: { exceptions?: { message?: string }[] };
  details?: { flow_progress?: { status?: string } };
}

/** Copy every SQL file in the branch's pipelines folder to a folder named by their contents. */
async function uploadSources(ctx: EngineContext, ws: EngineWorkspace, issueKey: string): Promise<string[]> {
  const paths = (await ctx.files.listFiles(ctx.paths.pipelines)).filter((p) => p.endsWith(".sql")).toSorted();
  if (paths.length === 0)
    throw new Error(`There is no pipeline SQL in ${ctx.paths.pipelines}/ on the issue's branch.`);
  const files: { name: string; content: string }[] = [];
  const hash = createHash("sha256");
  for (const path of paths) {
    const content = await ctx.files.readFile(path);
    if (content === null) continue;
    const name = path.split("/").at(-1)!;
    files.push({ name, content });
    hash.update(name).update("\0").update(content).update("\0");
  }
  const folder = `${await homeFolder(ws)}/.grain/builds/${issueKey.toLowerCase()}/${hash.digest("hex").slice(0, 16)}`;
  await ws.call("POST", "/api/2.0/workspace/mkdirs", { path: folder });
  for (const f of files) {
    await ws.call("POST", "/api/2.0/workspace/import", {
      path: `${folder}/${f.name}`,
      format: "RAW",
      overwrite: true,
      content: Buffer.from(f.content, "utf8").toString("base64"),
    });
  }
  return files.map((f) => `${folder}/${f.name}`);
}

export function pipelineSpec(target: DevTarget, files: string[]) {
  return {
    name: devPipelineName(target.issueKey),
    serverless: true,
    catalog: target.catalog,
    schema: target.schema,
    channel: "CURRENT",
    continuous: false,
    development: true,
    libraries: files.map((path) => ({ file: { path } })),
  };
}

/** Find the issue's pipeline by its exact name, or create it. Points it at the new files either way. */
async function ensurePipeline(ws: EngineWorkspace, target: DevTarget, files: string[]): Promise<string> {
  const spec = pipelineSpec(target, files);
  const { statuses = [] } = await ws.call<{ statuses?: { pipeline_id: string; name: string }[] }>(
    "GET",
    `/api/2.0/pipelines?filter=${encodeURIComponent(`name LIKE '${spec.name}'`)}&max_results=10`,
  );
  const existing = statuses.find((s) => s.name === spec.name);
  if (existing) {
    await ws.call("PUT", `/api/2.0/pipelines/${existing.pipeline_id}`, { ...spec, id: existing.pipeline_id });
    return existing.pipeline_id;
  }
  const created = await ws.call<{ pipeline_id: string }>("POST", "/api/2.0/pipelines", spec);
  return created.pipeline_id;
}

async function startUpdate(
  ws: EngineWorkspace,
  sleep: (ms: number) => Promise<void>,
  pipelineId: string,
): Promise<string> {
  // A previous update of the same issue may still be running; wait for it rather than fail.
  for (let attempt = 0; ; attempt++) {
    try {
      const { update_id } = await ws.call<{ update_id: string }>(
        "POST",
        `/api/2.0/pipelines/${pipelineId}/updates`,
        {
          full_refresh: false,
        },
      );
      return update_id;
    } catch (err) {
      if (
        attempt >= 20 ||
        !/RESOURCE_CONFLICT|already running|active update/i.test(
          `${errorCode(err)} ${(err as Error).message}`,
        )
      )
        throw err;
      await sleep(15_000);
    }
  }
}

async function failures(
  ws: EngineWorkspace,
  pipelineId: string,
  updateId: string,
): Promise<Map<string, string>> {
  const { events = [] } = await ws.call<{ events?: PipelineEvent[] }>(
    "GET",
    `/api/2.0/pipelines/${pipelineId}/events?max_results=250&filter=${encodeURIComponent("level='ERROR'")}`,
  );
  const byModel = new Map<string, string>();
  for (const e of events) {
    if (e.origin?.update_id && e.origin.update_id !== updateId) continue;
    const name = (e.origin?.dataset_name ?? e.origin?.flow_name ?? "").split(".").at(-1)!.replace(/`/g, "");
    const message = e.error?.exceptions?.find((x) => x.message)?.message ?? e.message ?? "failed";
    if (!byModel.has(name)) byModel.set(name, message.split("\n")[0]!.slice(0, 1000));
  }
  return byModel;
}

export async function buildModels(
  ctx: EngineContext,
  target: DevTarget,
  assets: AssetRef[],
  timeoutMs = 45 * 60_000,
): Promise<BuildResult[]> {
  const { ws, sleep, progress } = platform(ctx, "build");
  const models = assets.filter((a) => a.kind === "model");
  await progress(`Copying the branch's pipeline SQL for ${target.issueKey}`);
  const files = await uploadSources(ctx, ws, target.issueKey);
  const pipelineId = await ensurePipeline(ws, target, files);
  await progress(
    `Building in ${target.catalog}.${target.schema} with pipeline ${devPipelineName(target.issueKey)}`,
  );
  const updateId = await startUpdate(ws, sleep, pipelineId);

  const started = Date.now();
  let state = "";
  while (!UPDATE_DONE.has(state)) {
    if (Date.now() - started > timeoutMs) {
      await ws.call("POST", `/api/2.0/pipelines/${pipelineId}/stop`).catch(() => undefined);
      return models.map((asset) => ({
        asset,
        ok: false,
        detail: `The build did not finish within ${timeoutMs / 60_000} minutes and was stopped.`,
      }));
    }
    await sleep(state ? 10_000 : 3_000);
    const { update } = await ws.call<{ update?: { state?: string } }>(
      "GET",
      `/api/2.0/pipelines/${pipelineId}/updates/${updateId}`,
    );
    const next = update?.state ?? "";
    if (next && next !== state) await progress(`Build ${next.toLowerCase().replace(/_/g, " ")}`);
    state = next;
  }

  if (state === "COMPLETED")
    return models.map((asset) => ({
      asset,
      ok: true,
      detail: `Built in ${target.catalog}.${target.schema}`,
    }));
  const errors = state === "FAILED" ? await failures(ws, pipelineId, updateId) : new Map<string, string>();
  const general = errors.get("") ?? [...errors.values()][0];
  return models.map((asset) => ({
    asset,
    ok: false,
    detail:
      errors.get(asset.name) ??
      (state === "CANCELED"
        ? "The build was cancelled."
        : `The build failed${general ? `: ${general}` : ""}.`),
  }));
}
