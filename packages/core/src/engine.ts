// The transformation-engine plug-in interface (docs/architecture.md, "Engine plug-in interface").
// The MVP has one implementation, Lakeflow pipelines. dbt and Snowflake must fit behind this
// interface later without changes to callers.
import type { ModelLayout } from "./models/layout.ts";

export type AssetKind = "model" | "metric_view" | "dashboard";

/** An asset in the analytics repo, identified by its kind and its path in the repo. */
export interface AssetRef {
  kind: AssetKind;
  path: string;
  name: string;
}

/** A schema in the warehouse. */
export interface SchemaTarget {
  catalog: string;
  schema: string;
}

/** Where a build runs: always the issue's own dev schema, never a shared one. */
export interface DevTarget extends SchemaTarget {
  /** The issue the schema belongs to, such as GR-12. */
  issueKey: string;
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

/** A test result, mapped back to the PRD requirement it proves. Every test names one (M2 criterion 3). */
export interface TestResult {
  name: string;
  asset: AssetRef;
  requirementId: string;
  passed: boolean;
  /** How many rows broke it, when it ran. */
  failingRows?: number;
  detail?: string;
}

/** A model to compare (decision 56): its keys and the columns its layout declares. */
export interface DiffModel {
  asset: AssetRef;
  keys: string[];
  columns: { name: string; type: string }[];
}

/** One column of a compared model. Totals are only for numeric columns; null on a side that lacks it. */
export interface ColumnDiff {
  name: string;
  /** Matched rows whose value differs. Null when the column is not on both sides. */
  changed: number | null;
  baseTotal: number | null;
  issueTotal: number | null;
  /** Whether the column is on main's version, the issue's, or both. */
  on: "both" | "base" | "issue";
}

/** Numeric totals for one period, when a key column is a date. */
export interface PeriodTotals {
  period: string;
  totals: { column: string; base: number | null; issue: number | null }[];
}

/**
 * How the issue's version of a model differs from main's, built at the same time (decision 56).
 * `compared`: rows matched by key. `new`: main has no such model. `duplicate_keys`: a key repeats on
 * a side, so rows were not matched and only totals are given. `failed`: the comparison could not run.
 */
export interface DiffResult {
  asset: AssetRef;
  status: "compared" | "new" | "duplicate_keys" | "failed";
  keys: string[];
  baseRows: number | null;
  issueRows: number | null;
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  duplicateKeys: { base: number; issue: number };
  columns: ColumnDiff[];
  /** The date key the totals are broken down by, if any. */
  periodColumn: string | null;
  periods: PeriodTotals[];
  /** Up to five keys of each kind, as `key=value, key=value`. */
  examples: { added: string[]; removed: string[]; changed: string[]; duplicate: string[] };
  detail?: string;
}

export interface ColumnDescription {
  name: string;
  type: string;
  description: string;
}

export interface AssetDescription {
  asset: AssetRef;
  description: string;
  columns: ColumnDescription[];
  keys: string[];
  /** Tables and models it reads. Repo models are AssetRefs; other tables are full names. */
  upstream: (AssetRef | string)[];
  /** Repo models that read it. */
  downstream: AssetRef[];
}

/** Where an engine finds and writes files in the analytics repo (`paths` in `.grain/grain.yml`). */
export interface EnginePaths {
  pipelines: string;
  modelTests: string;
  resources: string;
}

/** The analytics repo, as an engine sees it: on the issue's branch when there is one. */
export interface EngineFiles {
  readFile(path: string): Promise<string | null>;
  /** Paths of the files directly in a directory. */
  listFiles(dir: string): Promise<string[]>;
}

/** A call to the platform's REST API as the agents' identity. Throws on a non-2xx answer. */
export interface EngineWorkspace {
  call<T>(method: string, path: string, body?: unknown): Promise<T>;
}

/**
 * What an engine is given for each operation. build and test also need the platform: the
 * workspace API and the SQL warehouse from `.grain/grain.yml`. The engine reaches nothing else.
 */
export interface EngineContext {
  paths: EnginePaths;
  files: EngineFiles;
  progress?: (message: string) => Promise<void>;
  workspace?: EngineWorkspace;
  /** The SQL warehouse tests run on, by name or id (`analytical.warehouse`). */
  warehouse?: string;
  /** How the engine waits between checks on long work. Tests pass one that does not wait. */
  sleep?: (ms: number) => Promise<void>;
}

export interface Engine {
  readonly id: string;
  /** Turn a TRD model layout into source files: the model and its tests. */
  scaffold(ctx: EngineContext, layout: ModelLayout): Promise<GeneratedFile[]>;
  /** Build changed assets into the issue's dev schema. */
  build(ctx: EngineContext, target: DevTarget, assets: AssetRef[]): Promise<BuildResult[]>;
  /** Run the assets' tests in a schema; every result names its requirement. */
  test(ctx: EngineContext, target: SchemaTarget, assets: AssetRef[]): Promise<TestResult[]>;
  /**
   * Compare each model in `issue` with the same model in `base`, by its keys, in the warehouse
   * (decision 56). Never changes either schema.
   */
  diff(
    ctx: EngineContext,
    base: SchemaTarget,
    issue: SchemaTarget,
    models: DiffModel[],
  ): Promise<DiffResult[]>;
  /** Columns, keys, upstream and downstream assets, from the repo's files. */
  describe(ctx: EngineContext, asset: AssetRef): Promise<AssetDescription>;
  /**
   * Every model in the repo and the tables and models it reads, by bare lowercase name, from the
   * repo's files (M5 risk scoring). Reads nothing in the warehouse.
   */
  lineage(ctx: EngineContext): Promise<{ asset: AssetRef; reads: string[] }[]>;
  /**
   * Remove what `build` made for a dev target: its pipeline, its uploaded sources and its schema with
   * every table in it (decisions 42 and 64). Only ever given a per-issue dev schema. Something already
   * gone is not an error, so it can run again. Says what it removed.
   */
  teardown(ctx: EngineContext, target: DevTarget): Promise<string[]>;
  /** Bundle resource definitions that deploy the assets to prod. */
  deployResources(ctx: EngineContext, prod: SchemaTarget, assets: AssetRef[]): Promise<GeneratedFile[]>;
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
