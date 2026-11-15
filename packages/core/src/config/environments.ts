// Resolve where an issue's work is built (dev) and where production lives.
import type { Environments } from "./schema.ts";

export interface SchemaLocation {
  catalog: string;
  schema: string;
}

/** Longest issue part of a dev schema name; keeps names readable and well under UC's 255. */
const MAX_ISSUE_PART = 40;

/**
 * The per-issue dev schema for an issue, for example GR-12 → `workspace.grain_dev_gr_12`.
 * The issue id is reduced to lowercase letters, digits and underscores, so text from an issue
 * can never inject anything into a schema name.
 */
export function devSchemaFor(environments: Environments, issueId: string): SchemaLocation {
  const part = issueId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_ISSUE_PART)
    .replace(/_+$/, "");
  if (!part) throw new Error(`Issue id "${issueId}" has no letters or digits to name a dev schema with.`);
  return { catalog: environments.dev.catalog, schema: `${environments.dev.schema_prefix}_${part}` };
}

/** True when a schema in the dev catalog is a per-issue dev schema that Grain owns. */
export function isDevSchema(environments: Environments, location: SchemaLocation): boolean {
  return (
    location.catalog === environments.dev.catalog &&
    location.schema.startsWith(`${environments.dev.schema_prefix}_`)
  );
}

/** Production: a catalog, and a schema when prod assets live in one. */
export function prodLocation(environments: Environments): { catalog: string; schema: string | null } {
  return { catalog: environments.prod.catalog, schema: environments.prod.schema ?? null };
}
