// Arguments a stage run receives from its job. Values come from job parameters, so they are
// validated here rather than trusted.

export const STAGES = ["design", "build", "test", "data_diff", "review"] as const;
export type Stage = (typeof STAGES)[number];

export interface StageArgs {
  runId: string;
  issueId: string;
  stage: Stage;
}

export function parseStageArgs(argv: string[]): StageArgs {
  const values = new Map<string, string>();
  for (const arg of argv) {
    const match = /^--([a-z-]+)=(.*)$/.exec(arg);
    if (!match) throw new Error(`Unexpected argument "${arg}". Use --name=value.`);
    values.set(match[1]!, match[2]!);
  }
  const need = (name: string): string => {
    const value = values.get(name);
    if (!value) throw new Error(`Missing --${name}.`);
    return value;
  };
  const stage = need("stage");
  if (!(STAGES as readonly string[]).includes(stage)) {
    throw new Error(`Unknown stage "${stage}". Expected one of: ${STAGES.join(", ")}.`);
  }
  return { runId: need("run-id"), issueId: need("issue-id"), stage: stage as Stage };
}
