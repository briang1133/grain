// Response for /api/hello: proves the app knows the signed-in user, reaches Lakebase and
// can use shared workspace packages (the engine registry).

export interface LakebaseCheck {
  ok: boolean;
  role?: string;
  error?: string;
}

/** Result of running Lakebase migrations at startup. */
export type DatabaseStatus =
  | { state: "pending" }
  | { state: "ready"; version: number }
  | { state: "failed"; error: string };

export interface Hello {
  app: "grain";
  user: string | null;
  commit: string;
  lakebase: LakebaseCheck;
  database: DatabaseStatus;
  engines: string[];
}

export function buildHello(input: {
  user: string | undefined;
  commit: string | undefined;
  lakebase: LakebaseCheck;
  database: DatabaseStatus;
  engines: string[];
}): Hello {
  return {
    app: "grain",
    user: input.user?.trim() || null,
    commit: input.commit || "local",
    lakebase: input.lakebase,
    database: input.database,
    engines: input.engines,
  };
}
