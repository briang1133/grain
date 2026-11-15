// The transformation-engine plug-in interface (docs/architecture.md, "Engine plug-in interface").
// The MVP has one implementation, Lakeflow pipelines. dbt and Snowflake must fit behind this
// interface later without changes to callers.

export type AssetKind = "model" | "metric_view" | "dashboard";

/** An asset in the analytics repo, identified by its kind and its path in the repo. */
export interface AssetRef {
  kind: AssetKind;
  path: string;
  name: string;
}

/** Where a build runs: always a per-issue dev schema, never a shared one. */
export interface DevTarget {
  issueId: string;
  catalog: string;
  schema: string;
}

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface BuildResult {
  asset: AssetRef;
  ok: boolean;
  detail?: string;
}

/** A test result, mapped back to the PRD requirement it proves when there is one. */
export interface TestResult {
  name: string;
  requirementId: string | null;
  passed: boolean;
  detail?: string;
}

export interface ColumnDescription {
  name: string;
  type: string;
}

export interface AssetDescription {
  asset: AssetRef;
  columns: ColumnDescription[];
  keys: string[];
  upstream: AssetRef[];
  downstream: AssetRef[];
}

/** A model layout from a TRD. Its shape is settled when TRDs are designed (M1/M2). */
export type ModelLayout = Record<string, unknown>;

export interface Engine {
  readonly id: string;
  /** Turn a TRD model layout into source files. */
  scaffold(layout: ModelLayout): Promise<GeneratedFile[]>;
  /** Build changed assets into a per-issue dev schema. */
  build(target: DevTarget, assets: AssetRef[]): Promise<BuildResult[]>;
  /** Run tests and return results mapped to requirement IDs. */
  test(target: DevTarget, assets: AssetRef[]): Promise<TestResult[]>;
  /** Columns, keys, upstream and downstream assets. */
  describe(asset: AssetRef): Promise<AssetDescription>;
  /** Bundle resource definitions for the changed assets. */
  deployResources(assets: AssetRef[]): Promise<GeneratedFile[]>;
}

export class UnknownEngineError extends Error {
  constructor(id: string, known: string[]) {
    super(`Unknown engine "${id}". Known engines: ${known.join(", ") || "none"}.`);
    this.name = "UnknownEngineError";
  }
}

export interface EngineRegistry {
  ids(): string[];
  get(id: string): Engine;
}

export function createEngineRegistry(engines: Engine[]): EngineRegistry {
  const byId = new Map<string, Engine>();
  for (const engine of engines) {
    if (byId.has(engine.id)) throw new Error(`Engine "${engine.id}" is registered twice.`);
    byId.set(engine.id, engine);
  }
  return {
    ids: () => [...byId.keys()],
    get(id) {
      const engine = byId.get(id);
      if (!engine) throw new UnknownEngineError(id, [...byId.keys()]);
      return engine;
    },
  };
}
