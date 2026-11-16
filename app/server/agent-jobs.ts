// The agent runner's job (issue #24, decisions 19, 23 and 44). At startup the app uploads the
// worker to its own workspace folder and creates or updates one job, "grain-agent-run", so the job
// is owned by and runs as the app's service principal. Starting a run records it in Lakebase,
// then starts the job with the run's id. A reconciler marks runs failed when their job ended
// without the worker reporting a result.
import { createHash } from "node:crypto";
import {
  listActiveRuns,
  getRun,
  requestRun,
  runLost,
  runQueued,
  type AgentRun,
  type SqlClient,
} from "@grain/db";
import type { WorkspaceRequest } from "./model.ts";

export const JOB_NAME = "grain-agent-run";

/** A call to the workspace REST API as the app. Throws ApiError on any non-2xx answer. */
export type Api = <T>(method: string, path: string, body?: unknown) => Promise<T>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function workspaceApi(request: WorkspaceRequest): Api {
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let res: Response;
    try {
      res = await request({
        method,
        path,
        headers: new Headers({ "Content-Type": "application/json" }),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      // AppKit's client throws on error answers; keep the status and the workspace's message.
      const e = err as { statusCode?: number; status?: number; errorCode?: string; message?: string };
      throw new ApiError(e.statusCode ?? e.status ?? 0, e.errorCode ?? "", `${method} ${path}: ${e.message}`);
    }
    const text = await res.text();
    if (!res.ok) {
      let code = "";
      let message = text.slice(0, 500);
      try {
        const parsed = JSON.parse(text) as { error_code?: string; message?: string };
        code = parsed.error_code ?? "";
        message = parsed.message ?? message;
      } catch {
        // Not JSON; keep the text.
      }
      throw new ApiError(res.status, code, `${method} ${path}: HTTP ${res.status} ${code} ${message}`.trim());
    }
    return (text ? JSON.parse(text) : {}) as T;
  };
}

/** What run.py needs besides the run id. None of it is secret: the key is named, not included. */
export interface JobSettingsInput {
  workerDir: string;
  lakebaseEndpoint: string;
  pgHost: string;
  pgDatabase: string;
  analyticsRepo: string;
  githubClientId: string;
  githubInstallationId: string;
  secretScope: string;
  githubKeySecret: string;
  /** The serving endpoint agents call, or "" when none (decision 36). Not secret. */
  modelEndpoint: string;
}

export const RUNNER_ENV = {
  lakebaseEndpoint: "LAKEBASE_ENDPOINT",
  pgHost: "PGHOST",
  pgDatabase: "PGDATABASE",
  analyticsRepo: "GRAIN_ANALYTICS_REPO",
  githubClientId: "GRAIN_GITHUB_APP_CLIENT_ID",
  githubInstallationId: "GRAIN_GITHUB_APP_INSTALLATION_ID",
} as const;

export type RunnerSettings =
  | { ok: true; settings: Omit<JobSettingsInput, "workerDir"> }
  | { ok: false; missing: string[] };

export function readRunnerSettings(env: Record<string, string | undefined>): RunnerSettings {
  const missing = Object.values(RUNNER_ENV).filter((name) => !env[name]?.trim());
  if (missing.length > 0) return { ok: false, missing };
  const get = (key: keyof typeof RUNNER_ENV) => env[RUNNER_ENV[key]]!.trim();
  return {
    ok: true,
    settings: {
      lakebaseEndpoint: get("lakebaseEndpoint"),
      pgHost: get("pgHost"),
      pgDatabase: get("pgDatabase"),
      analyticsRepo: get("analyticsRepo"),
      githubClientId: get("githubClientId"),
      githubInstallationId: get("githubInstallationId"),
      secretScope: env.GRAIN_SECRET_SCOPE?.trim() || "grain",
      githubKeySecret: env.GRAIN_GITHUB_APP_KEY_SECRET?.trim() || "github-app-private-key",
      modelEndpoint: env.GRAIN_MODEL_ENDPOINT?.trim() || "",
    },
  };
}

/** The job's full definition. jobs/reset replaces settings wholesale, so this is all of it. */
export function jobSettings(input: JobSettingsInput) {
  return {
    name: JOB_NAME,
    description:
      "Grain agent runs. Managed by the Grain app; changes made here are overwritten at its next start.",
    // Free Edition allows 5 concurrent job tasks per account (decision 16); leave room for pipelines.
    max_concurrent_runs: 3,
    queue: { enabled: true },
    timeout_seconds: 3600,
    parameters: [{ name: "run_id", default: "0" }],
    environments: [{ environment_key: "default", spec: { environment_version: "4" } }],
    tasks: [
      {
        task_key: "agent",
        environment_key: "default",
        spark_python_task: {
          python_file: `${input.workerDir}/run.py`,
          parameters: [
            "{{job.parameters.run_id}}",
            input.lakebaseEndpoint,
            input.pgHost,
            input.pgDatabase,
            input.analyticsRepo,
            input.githubClientId,
            input.githubInstallationId,
            input.secretScope,
            input.githubKeySecret,
            input.modelEndpoint,
          ],
        },
      },
    ],
  };
}

export interface WorkerFile {
  name: string;
  content: Buffer;
}

/** The folder name for a set of worker files: a hash of their contents, so a redeploy never changes files a running job uses. */
export function workerVersion(files: WorkerFile[]): string {
  const hash = createHash("sha256");
  for (const f of files.toSorted((a, b) => a.name.localeCompare(b.name))) {
    hash.update(f.name).update("\0").update(f.content).update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/**
 * Upload the worker into the app's own workspace folder and create or update the job. Returns the
 * job's id. Safe to call at every start: the upload is idempotent and the job is found by name.
 */
export async function ensureAgentJob(
  api: Api,
  files: WorkerFile[],
  settings: Omit<JobSettingsInput, "workerDir">,
): Promise<{ jobId: number; workerDir: string }> {
  const me = await api<{ userName?: string }>("GET", "/api/2.0/preview/scim/v2/Me");
  if (!me.userName) throw new Error("The workspace did not say who the app's identity is.");
  const workerDir = `/Workspace/Users/${me.userName}/.grain/worker/${workerVersion(files)}`;
  await api("POST", "/api/2.0/workspace/mkdirs", { path: workerDir });
  for (const file of files) {
    // RAW imports a plain workspace file, not a notebook (checked on the dev workspace).
    await api("POST", "/api/2.0/workspace/import", {
      path: `${workerDir}/${file.name}`,
      format: "RAW",
      overwrite: true,
      content: file.content.toString("base64"),
    });
  }

  const definition = jobSettings({ ...settings, workerDir });
  // The name filter is an exact, case-insensitive match.
  const list = await api<{ jobs?: { job_id: number }[] }>(
    "GET",
    `/api/2.2/jobs/list?name=${encodeURIComponent(JOB_NAME)}`,
  );
  const existing = list.jobs?.[0]?.job_id;
  if (existing) {
    await api("POST", "/api/2.2/jobs/reset", { job_id: existing, new_settings: definition });
    return { jobId: existing, workerDir };
  }
  const created = await api<{ job_id: number }>("POST", "/api/2.2/jobs/create", definition);
  return { jobId: created.job_id, workerDir };
}

/** Record a run, start its job, and record the job run. If the job cannot start, the run fails with the reason. */
export async function startAgentRun(
  db: SqlClient,
  api: Api,
  jobId: number,
  input: { issueId: number; agent: string; requestedBy: string },
): Promise<AgentRun> {
  const run = await requestRun(db, input);
  try {
    const started = await api<{ run_id: number }>("POST", "/api/2.2/jobs/run-now", {
      job_id: jobId,
      job_parameters: { run_id: String(run.id) },
    });
    return (await runQueued(db, run.id, started.run_id)) ?? (await getRun(db, run.id))!;
  } catch (err) {
    return (
      (await runLost(db, run.id, `The agent runner's job could not be started: ${(err as Error).message}`)) ??
      (await getRun(db, run.id))!
    );
  }
}

interface JobRun {
  status?: { state?: string; termination_details?: { code?: string; message?: string } };
}

/** A run with no job run after this long never reached the job. */
const START_GRACE_MS = 5 * 60_000;

/**
 * Fail active runs whose job is gone or ended without the worker reporting. The worker reports
 * its result before its job ends, so a run still active after its job terminated was lost.
 */
export async function reconcileRuns(db: SqlClient, api: Api, now = Date.now()): Promise<number[]> {
  const lost: number[] = [];
  for (const run of await listActiveRuns(db)) {
    if (run.jobRunId === null) {
      if (now - Date.parse(run.requestedAt) > START_GRACE_MS) {
        await runLost(db, run.id, "The agent runner's job never started this run.");
        lost.push(run.id);
      }
      continue;
    }
    let reason: string | null = null;
    try {
      const job = await api<JobRun>("GET", `/api/2.2/jobs/runs/get?run_id=${run.jobRunId}`);
      if (job.status?.state === "TERMINATED") {
        const t = job.status.termination_details;
        reason = `The job run ${run.jobRunId} ended (${t?.code ?? "unknown"}${t?.message ? `: ${t.message}` : ""}) without the worker reporting a result. The job run's output in the workspace shows why.`;
      }
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.code === "INVALID_PARAMETER_VALUE" &&
        /does not exist/.test(err.message)
      ) {
        reason = `The job run ${run.jobRunId} no longer exists.`;
      } else {
        continue; // The workspace could not be asked; try again next time.
      }
    }
    if (reason && (await runLost(db, run.id, reason))) lost.push(run.id);
  }
  return lost;
}
