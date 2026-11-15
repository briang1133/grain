// Arguments a worker run receives from its job. Values come from job parameters, so they are
// validated here rather than trusted. Everything else about the run is read from Lakebase.

export interface WorkerArgs {
  /** The grain.agent_run row this job run executes. */
  runId: number;
}

export function parseWorkerArgs(argv: string[]): WorkerArgs {
  const values = new Map<string, string>();
  for (const arg of argv) {
    const match = /^--([a-z-]+)=(.*)$/.exec(arg);
    if (!match) throw new Error(`Unexpected argument "${arg}". Use --name=value.`);
    values.set(match[1]!, match[2]!);
  }
  const runId = values.get("run-id");
  if (!runId || !/^[1-9][0-9]{0,15}$/.test(runId)) throw new Error("Missing or invalid --run-id.");
  return { runId: Number(runId) };
}
