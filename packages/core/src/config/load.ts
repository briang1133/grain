// Read and validate `.grain/grain.yml` from a team's analytics repo.
import { parseDocument } from "yaml";
import { grainConfigSchema, type GrainConfig } from "./schema.ts";

export const GRAIN_CONFIG_PATH = ".grain/grain.yml";
/** Larger files are rejected before parsing; the real file is a few hundred bytes. */
export const MAX_CONFIG_BYTES = 64 * 1024;

export interface ConfigIssue {
  /** Dotted path to the field, or "" for the whole file. */
  path: string;
  message: string;
}

export type ConfigResult =
  | { ok: true; config: GrainConfig }
  | { ok: false; reason: "not_found" | "invalid"; issues: ConfigIssue[] };

/** Somewhere a file can be read from: the analytics repo on GitHub, or a folder in tests. */
export interface ConfigSource {
  /** Describes the source in messages, for example "acme/analytics@main". */
  readonly label: string;
  /** Returns the file's text, or null when it does not exist. */
  readFile(path: string): Promise<string | null>;
  /** Paths of the folders directly in a folder; empty when it does not exist. Needed to load skills. */
  listFolders?(dir: string): Promise<string[]>;
}

export interface ParseOptions {
  /** Engine ids Grain has installed; the config must name one of them. */
  knownEngines: string[];
}

export function parseGrainConfig(text: string, options: ParseOptions): ConfigResult {
  if (Buffer.byteLength(text, "utf8") > MAX_CONFIG_BYTES) {
    return invalid([{ path: "", message: `is larger than ${MAX_CONFIG_BYTES} bytes` }]);
  }
  // Plain YAML only: no custom tags, a bounded number of aliases.
  const doc = parseDocument(text, { schema: "core", uniqueKeys: true });
  if (doc.errors.length > 0) {
    return invalid(
      doc.errors.map((e) => ({ path: "", message: `is not valid YAML: ${e.message.split("\n")[0]}` })),
    );
  }
  let data: unknown;
  try {
    data = doc.toJS({ maxAliasCount: 50 });
  } catch (err) {
    // The yaml library throws when aliases expand too far (a resource exhaustion attempt).
    return invalid([{ path: "", message: `could not be read: ${(err as Error).message}` }]);
  }
  const parsed = grainConfigSchema.safeParse(data);
  if (!parsed.success) {
    return invalid(
      parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message:
          issue.code === "unrecognized_keys"
            ? `has unknown field(s): ${issue.keys.join(", ")}`
            : issue.message,
      })),
    );
  }
  if (!options.knownEngines.includes(parsed.data.engine)) {
    return invalid([
      {
        path: "engine",
        message: `"${parsed.data.engine}" is not an installed engine; expected one of: ${options.knownEngines.join(", ")}`,
      },
    ]);
  }
  return { ok: true, config: parsed.data };
}

export async function loadGrainConfig(source: ConfigSource, options: ParseOptions): Promise<ConfigResult> {
  const text = await source.readFile(GRAIN_CONFIG_PATH);
  if (text === null) {
    return {
      ok: false,
      reason: "not_found",
      issues: [{ path: "", message: `${GRAIN_CONFIG_PATH} not found in ${source.label}` }],
    };
  }
  return parseGrainConfig(text, options);
}

const invalid = (issues: ConfigIssue[]): ConfigResult => ({ ok: false, reason: "invalid", issues });
