// What build and test need from the context, checked once.
import type { EngineContext, EngineWorkspace } from "@grain/core";

export interface Platform {
  ws: EngineWorkspace;
  sleep: (ms: number) => Promise<void>;
  progress: (message: string) => Promise<void>;
}

export function platform(ctx: EngineContext, operation: string): Platform {
  if (!ctx.workspace)
    throw new Error(`The Lakeflow engine's ${operation} needs workspace access, and none was given.`);
  return {
    ws: ctx.workspace,
    sleep: ctx.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    progress: ctx.progress ?? (async () => undefined),
  };
}

/** The error code a platform error carries, if any (`error_code` in Databricks answers). */
export const errorCode = (err: unknown) => (err as { code?: string }).code ?? "";

/** The workspace folder that is the identity's own: `/Workspace/Users/<userName>`. */
export async function homeFolder(ws: EngineWorkspace): Promise<string> {
  const me = await ws.call<{ userName?: string }>("GET", "/api/2.0/preview/scim/v2/Me");
  if (!me.userName) throw new Error("The workspace did not say who the agents' identity is.");
  return `/Workspace/Users/${me.userName}`;
}
