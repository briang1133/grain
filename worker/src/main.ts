// Worker entry point. A job run starts it through run.py with --run-id=<grain.agent_run id>; it
// runs as the app's service principal and reports everything to Lakebase (issue #24).
import { createEngineRegistry } from "@grain/core";
import type { SqlClient } from "@grain/db";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import {
  githubFileSource,
  githubMergeGuard,
  githubPullRequests,
  githubSpecRepo,
  InstallationTokens,
} from "@grain/github";
import pg from "pg";
import { AGENTS } from "./agents/index.ts";
import { parseWorkerArgs } from "./args.ts";
import { readWorkerEnv } from "./env.ts";
import { runAgent } from "./runner.ts";
import { workerModel } from "./model.ts";
import { workspaceClient } from "./workspace.ts";

const args = parseWorkerArgs(process.argv.slice(2));
const env = readWorkerEnv(process.env);
const pool = new pg.Pool({ ...env.pg, ssl: { rejectUnauthorized: true }, max: 2 });
const db: SqlClient = {
  query: async <T>(text: string, params?: unknown[]) => ({
    rows: (await pool.query(text, params)).rows as T[],
  }),
};
const tokens = new InstallationTokens(env.github);
const workspace = workspaceClient(env.databricksHost, env.databricksAuth);

try {
  const result = await runAgent(
    {
      db,
      repo: githubFileSource(tokens, { repo: env.github.repo }),
      workspace,
      model: env.modelEndpoint ? workerModel(workspace, env.modelEndpoint) : null,
      specs: githubSpecRepo(tokens, env.github.repo),
      mergeGuard: githubMergeGuard(tokens, env.github.repo),
      pullRequests: githubPullRequests(tokens, env.github.repo),
      agents: AGENTS,
      engines: createEngineRegistry([lakeflowEngine]),
    },
    args.runId,
  );
  console.log(
    JSON.stringify({
      event: result.ok ? "run_succeeded" : "run_failed",
      runId: args.runId,
      message: result.message,
    }),
  );
  process.exitCode = result.ok ? 0 : 1;
} finally {
  await pool.end();
}
