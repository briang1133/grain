// What reads what, for scoring risk (M5 task 2). Built from the analytics repo's files, so it works
// before anything is deployed; Unity Catalog lineage can add readers the repo does not hold.
import { parseDocument } from "yaml";
import type { AssetKind, Engine, EngineContext } from "../engine.ts";
import { datasetReads, parseDashboard } from "../models/dashboard.ts";

/** An asset and the tables, views and metric views it reads, by bare lowercase name. */
export interface LineageNode {
  kind: AssetKind;
  name: string;
  reads: string[];
}

/** `catalog.schema.name`, `schema.name` or `name`, as the bare lowercase name. */
export const bareName = (name: string): string =>
  name.replace(/`/g, "").split(".").at(-1)!.trim().toLowerCase();

/** A metric view's YAML in the repo: its `source` and the source of each join. */
export function metricViewNode(name: string, yamlText: string): LineageNode {
  const reads: string[] = [];
  try {
    const data = parseDocument(yamlText, { schema: "core" }).toJS({ maxAliasCount: 50 }) as {
      source?: unknown;
      joins?: { source?: unknown }[];
    } | null;
    for (const source of [
      data?.source,
      ...(Array.isArray(data?.joins) ? data.joins.map((j) => j?.source) : []),
    ]) {
      // A source can be a query; only a plain table name is a read we can name.
      if (typeof source === "string" && /^[`\w.]+$/.test(source.trim())) reads.push(bareName(source));
    }
  } catch {
    // An unreadable file reads nothing we know of; the build agent reports it.
  }
  return { kind: "metric_view", name: bareName(name), reads: unique(reads) };
}

/** A dashboard file: the metric views and tables its datasets read. */
export function dashboardNode(name: string, text: string): LineageNode {
  const { dashboard } = parseDashboard(text);
  if (!dashboard) return { kind: "dashboard", name, reads: [] };
  const { metricViews, tables } = datasetReads(dashboard);
  return { kind: "dashboard", name, reads: unique([...metricViews, ...tables].map(bareName)) };
}

/**
 * Everything that reads the named assets, directly or through others, without the assets
 * themselves. `nodes` may hold an asset more than once (repo and Unity Catalog); reads are merged.
 */
export function downstreamOf(nodes: readonly LineageNode[], names: readonly string[]): LineageNode[] {
  const changed = new Set(names.map(bareName));
  const byKey = new Map<string, LineageNode>();
  for (const n of nodes) {
    const key = `${n.kind}:${n.name}`;
    const known = byKey.get(key);
    byKey.set(key, known ? { ...known, reads: unique([...known.reads, ...n.reads]) } : n);
  }
  const found = new Map<string, LineageNode>();
  let frontier = new Set(changed);
  while (frontier.size > 0) {
    const next = new Set<string>();
    for (const [key, node] of byKey) {
      if (found.has(key) || changed.has(node.name)) continue;
      if (node.reads.some((r) => frontier.has(r))) {
        found.set(key, node);
        next.add(node.name);
      }
    }
    frontier = next;
  }
  return [...found.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

/**
 * The repo's lineage: every model the engine finds and what it reads, every metric view YAML in
 * `metricViews` and every `.lvdash.json` in `dashboards` (folders from `paths` in grain.yml).
 */
export async function repoLineage(
  engine: Pick<Engine, "lineage">,
  ctx: EngineContext,
  folders: { metricViews: string; dashboards: string },
): Promise<LineageNode[]> {
  const nodes: LineageNode[] = (await engine.lineage(ctx)).map((m) => ({
    kind: "model",
    name: bareName(m.asset.name),
    reads: unique(m.reads.map(bareName)),
  }));
  for (const path of await ctx.files.listFiles(folders.metricViews)) {
    const name = /([^/]+)\.ya?ml$/.exec(path)?.[1];
    const text = name ? await ctx.files.readFile(path) : null;
    if (name && text !== null) nodes.push(metricViewNode(name, text));
  }
  for (const path of await ctx.files.listFiles(folders.dashboards)) {
    const name = /([^/]+)\.lvdash\.json$/.exec(path)?.[1];
    const text = name ? await ctx.files.readFile(path) : null;
    if (name && text !== null) nodes.push(dashboardNode(name, text));
  }
  return nodes;
}

const unique = (values: string[]) => [...new Set(values)];
