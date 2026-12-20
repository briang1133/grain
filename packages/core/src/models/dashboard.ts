// AI/BI dashboard files (`.lvdash.json`) for M4 (decision 80, `docs/findings/m4-dashboard-docs.md`).
// The file's schema is not documented beyond an example, so Grain reads only what it needs and
// keeps every other key as it is. Nothing here touches the workspace: the checks that need a
// warehouse take the columns as input.

/** A dataset: a SQL query, or a metric view read through `config`. */
export interface DashboardDataset {
  name: string;
  label: string;
  kind: "sql" | "metric_view";
  /** The query, joined from `queryLines` (SQL datasets). */
  sql: string;
  /** The metric view the dataset reads (metric view datasets). */
  source: string;
  /** The fields a metric view dataset offers: its dimensions and measures. Empty for SQL. */
  fields: string[];
  filter: string;
  /** `catalog` and `schema` written on the dataset itself, which pin it to one environment. */
  pinned: string[];
}

export interface DashboardWidget {
  name: string;
  page: string;
  /** The frame's title, or the widget's name when it has none. */
  label: string;
  /** `counter`, `line`, `filter-multi-select`, …; `text` for a text box. */
  type: string;
  filter: boolean;
  /** A filter on the global filters page, which applies to every page. */
  global: boolean;
  /** Each query's name, its dataset, its fields' names and expressions, and the columns they use. */
  queries: { name: string; dataset: string; fields: string[]; expressions: string[]; columns: string[] }[];
  /** What the widget's encodings point at: a field's name, and the query it is in when named. */
  encodings: { field: string; query: string }[];
  /** The widget as written, without its position, for comparing two versions. */
  body: string;
  position: string;
}

export interface DashboardPage {
  name: string;
  label: string;
  global: boolean;
  widgets: DashboardWidget[];
}

export interface Dashboard {
  datasets: DashboardDataset[];
  pages: DashboardPage[];
}

export interface DashboardProblem {
  at: string;
  message: string;
}

/** The field every filter widget queries to link filters together; it is not a column. */
const FILTER_PREDICATE = "associative_filter_predicate_group";
const GLOBAL_FILTERS = "PAGE_TYPE_GLOBAL_FILTERS";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The backtick-quoted names an expression uses, such as `payer_name` in MEASURE(`payer_name`). */
export function expressionColumns(expression: string): string[] {
  const names = [...expression.matchAll(/`((?:[^`]|``)+)`/g)].map((m) => m[1]!.replaceAll("``", "`"));
  return [...new Set(names.filter((n) => n !== FILTER_PREDICATE))];
}

function readDataset(raw: unknown): DashboardDataset {
  const d = obj(raw);
  const config = obj(d.config);
  const metricView = d.config !== undefined;
  return {
    name: str(d.name),
    label: str(d.displayName) || str(d.name),
    kind: metricView ? "metric_view" : "sql",
    sql: metricView ? "" : arr(d.queryLines).length > 0 ? arr(d.queryLines).map(str).join("") : str(d.query),
    source: str(config.source),
    fields: metricView
      ? [...arr(config.dimensions), ...arr(config.measures)].map((f) => str(obj(f).name)).filter(Boolean)
      : [],
    filter: str(config.filter),
    pinned: ["catalog", "schema"].filter((k) => d[k] !== undefined),
  };
}

/** Every `fieldName` an encoding names, anywhere under `encodings`, with its `queryName` if any. */
function encodingRefs(v: unknown): { field: string; query: string }[] {
  if (Array.isArray(v)) return v.flatMap(encodingRefs);
  if (!v || typeof v !== "object") return [];
  const o = v as Json;
  const here = typeof o.fieldName === "string" ? [{ field: o.fieldName, query: str(o.queryName) }] : [];
  return [...here, ...Object.values(o).flatMap(encodingRefs)];
}

function readWidget(raw: unknown, page: string, global: boolean): DashboardWidget | null {
  const entry = obj(raw);
  const w = obj(entry.widget);
  if (!w.name) return null;
  const spec = obj(w.spec);
  const type = w.multilineTextboxSpec !== undefined ? "text" : str(spec.widgetType) || "unknown";
  const queries = arr(w.queries).map((q) => {
    const query = obj(obj(q).query);
    const expressions = arr(query.fields).map((f) => str(obj(f).expression));
    return {
      name: str(obj(q).name),
      dataset: str(query.datasetName),
      fields: arr(query.fields).map((f) => str(obj(f).name)),
      expressions,
      columns: [...new Set(expressions.flatMap(expressionColumns))],
    };
  });
  return {
    name: str(w.name),
    page,
    label: str(obj(spec.frame).title) || str(w.name),
    type,
    filter: type.startsWith("filter-"),
    global,
    queries,
    encodings: encodingRefs(spec.encodings),
    body: stable(w),
    position: stable(entry.position),
  };
}

/** JSON with sorted keys, so two versions compare equal whatever order the editor wrote. */
function stable(v: unknown): string {
  const sort = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(sort)
      : x && typeof x === "object"
        ? Object.fromEntries(
            Object.keys(x as Json)
              .toSorted()
              .map((k) => [k, sort((x as Json)[k])]),
          )
        : x;
  return JSON.stringify(sort(v ?? null));
}

/** A dashboard file, read. Never throws. */
export function parseDashboard(text: string): { dashboard: Dashboard | null; problems: DashboardProblem[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return {
      dashboard: null,
      problems: [{ at: "file", message: `is not valid JSON: ${(err as Error).message}` }],
    };
  }
  const doc = obj(raw);
  if (!Array.isArray(doc.datasets) || !Array.isArray(doc.pages))
    return { dashboard: null, problems: [{ at: "file", message: "has no datasets or pages" }] };
  const pages = doc.pages.map((p): DashboardPage => {
    const page = obj(p);
    const label = str(page.displayName) || str(page.name);
    const global = page.pageType === GLOBAL_FILTERS;
    return {
      name: str(page.name),
      label,
      global,
      widgets: arr(page.layout)
        .map((l) => readWidget(l, label, global))
        .filter((w): w is DashboardWidget => w !== null),
    };
  });
  return { dashboard: { datasets: doc.datasets.map(readDataset), pages }, problems: [] };
}

/** SQL without comments and string literals, so names inside them are not read as tables. */
export function bareSql(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "''");
}

const NAME = String.raw`(?:\x60(?:[^\x60]|\x60\x60)+\x60|[A-Za-z_][\w$]*)`;
const QUALIFIED = new RegExp(String.raw`\b(?:FROM|JOIN)\s+(${NAME}(?:\s*\.\s*${NAME})+)`, "gi");

/** Tables a query names with a schema or catalog, which would read the same object in dev and prod. */
export function qualifiedNames(sql: string): string[] {
  return [...bareSql(sql).matchAll(QUALIFIED)].map((m) => m[1]!.replace(/\s+/g, ""));
}

const UNQUALIFIED = new RegExp(String.raw`\b(?:FROM|JOIN)\s+(${NAME})(?![\w$\x60]|\s*\.)`, "gi");
const CTE = new RegExp(String.raw`(?:\bWITH|,)\s*(${NAME})\s+AS\s*\(`, "gi");
const unquote = (n: string) =>
  (n.startsWith("\x60") ? n.slice(1, -1).replaceAll("\x60\x60", "\x60") : n).toLowerCase();

/**
 * The tables and metric views a dashboard reads by bare name: each metric view dataset's source and
 * each name after FROM or JOIN in a SQL dataset, without the query's own WITH names. The build
 * makes each one that the issue does not build exist in the dev schema (decision 80).
 */
export function datasetReads(d: Dashboard): { metricViews: string[]; tables: string[] } {
  const metricViews = new Set<string>();
  const tables = new Set<string>();
  for (const ds of d.datasets) {
    if (ds.kind === "metric_view") {
      if (ds.source && !ds.source.includes(".")) metricViews.add(ds.source.toLowerCase());
      continue;
    }
    const sql = bareSql(ds.sql);
    const ctes = new Set([...sql.matchAll(CTE)].map((m) => unquote(m[1]!)));
    for (const m of sql.matchAll(UNQUALIFIED)) {
      const name = unquote(m[1]!);
      if (!ctes.has(name) && !/^(select|lateral|unnest|values|table|json_table)$/.test(name))
        tables.add(name);
    }
  }
  return { metricViews: [...metricViews], tables: [...tables] };
}

/**
 * What stops a dashboard from running unchanged in dev and prod, or from running at all, found
 * without a warehouse. Datasets must name tables and metric views without catalog or schema, and
 * must not pin a catalog or schema of their own (decision 80).
 */
export function dashboardProblems(d: Dashboard): DashboardProblem[] {
  const problems: DashboardProblem[] = [];
  const byName = new Map(d.datasets.map((ds) => [ds.name, ds]));
  const seen = new Set<string>();
  for (const ds of d.datasets) {
    const at = `dataset ${ds.label}`;
    if (seen.has(ds.name)) problems.push({ at, message: `uses the name ${ds.name} twice` });
    seen.add(ds.name);
    if (ds.pinned.length > 0)
      problems.push({
        at,
        message: `sets its own ${ds.pinned.join(" and ")}, so it reads the same place in dev and prod; remove ${ds.pinned.length > 1 ? "them" : "it"}`,
      });
    if (ds.kind === "metric_view" && ds.source.includes("."))
      problems.push({ at, message: `reads ${ds.source}; name the metric view without catalog or schema` });
    if (ds.kind === "sql") {
      if (!ds.sql.trim()) problems.push({ at, message: "has no query" });
      for (const name of qualifiedNames(ds.sql))
        problems.push({ at, message: `reads ${name}; name the table without catalog or schema` });
      if (/\bUSE\s+(?:CATALOG|SCHEMA|DATABASE)\b/i.test(bareSql(ds.sql)))
        problems.push({ at, message: "switches catalog or schema with USE; leave that to the environment" });
    }
  }
  for (const page of d.pages)
    for (const w of page.widgets)
      for (const q of w.queries) {
        const at = `widget ${w.label} on ${page.label}`;
        const ds = byName.get(q.dataset);
        if (!ds) {
          problems.push({
            at,
            message: `reads the dataset ${q.dataset || "(none)"}, which the file does not have`,
          });
          continue;
        }
        if (ds.kind === "metric_view")
          for (const c of q.columns.filter((col) => !ds.fields.includes(col)))
            problems.push({ at, message: `uses ${c}, which ${ds.label} does not have` });
      }
  // A chart draws the fields its encodings name; one its queries do not return shows nothing.
  for (const page of d.pages)
    for (const w of page.widgets)
      for (const e of w.encodings) {
        const at = `widget ${w.label} on ${page.label}`;
        const queries = e.query ? w.queries.filter((q) => q.name === e.query) : w.queries;
        if (e.query && queries.length === 0)
          problems.push({ at, message: `draws from the query ${e.query}, which the widget does not have` });
        else if (!queries.some((q) => q.fields.includes(e.field)))
          problems.push({ at, message: `draws ${e.field}, which none of its queries returns` });
      }
  return problems;
}

/**
 * Widget fields that a SQL dataset's result does not have, given the columns each dataset's query
 * returned on the warehouse. Metric view datasets are checked by `dashboardProblems`.
 */
export function missingColumns(d: Dashboard, columns: Record<string, string[]>): DashboardProblem[] {
  const byName = new Map(d.datasets.map((ds) => [ds.name, ds]));
  const problems: DashboardProblem[] = [];
  for (const page of d.pages)
    for (const w of page.widgets)
      for (const q of w.queries) {
        const ds = byName.get(q.dataset);
        const have = columns[q.dataset];
        if (!ds || ds.kind !== "sql" || !have) continue;
        const lower = new Set(have.map((c) => c.toLowerCase()));
        for (const c of q.columns.filter((col) => !lower.has(col.toLowerCase())))
          problems.push({
            at: `widget ${w.label} on ${page.label}`,
            message: `uses ${c}, which ${ds.label} does not return`,
          });
      }
  return problems;
}

/**
 * The file as Grain writes it: per-dataset `catalog` and `schema` removed (the API adds them when it
 * stores a dashboard), two-space JSON, a final newline. Every other key is kept as it is.
 */
export function cleanDashboardFile(text: string): string {
  const doc = JSON.parse(text) as Json;
  if (Array.isArray(doc.datasets))
    doc.datasets = doc.datasets.map((ds) => {
      const { catalog: _catalog, schema: _schema, ...rest } = obj(ds);
      return rest;
    });
  return `${JSON.stringify(doc, null, 2)}\n`;
}

// ---- The change list (M4 task 6): what a reviewer reads on Verify.

export interface DashboardChange {
  change: "added" | "removed" | "changed";
  what: "page" | "dataset" | "widget" | "filter";
  /** The page's, widget's or dataset's name in the file, which stays when its title changes. */
  key: string;
  /** Its title or label, as a reader sees it. */
  name: string;
  text: string;
}

/** Widget types Grain knows, with how the change list names them. */
export const WIDGET_KINDS: Record<string, string> = {
  counter: "counter",
  line: "line chart",
  bar: "bar chart",
  area: "area chart",
  pie: "pie chart",
  scatter: "scatter chart",
  table: "table",
  pivot: "pivot table",
  text: "text box",
  "filter-multi-select": "multi-select filter",
  "filter-single-select": "single-select filter",
  "filter-date-range-picker": "date range filter",
  "filter-date-picker": "date filter",
  "filter-text-entry": "text filter",
  "range-slider": "range slider",
};
const kind = (type: string) => WIDGET_KINDS[type] ?? type.replace(/[-_]/g, " ");
const quoted = (s: string) => `“${s}”`;
const list = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
const same = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

function where(w: DashboardWidget): string {
  return w.global ? "on every page (global filters)" : `on page ${quoted(w.page)}`;
}

function widgetFields(w: DashboardWidget): string[] {
  return [...new Set(w.queries.flatMap((q) => q.columns))];
}

function describeWidget(w: DashboardWidget): string {
  const fields = widgetFields(w);
  const on = fields.length > 0 ? (w.filter ? ` on ${list(fields)}` : ` showing ${list(fields)}`) : "";
  return `${kind(w.type)} ${quoted(w.label)}${on} ${where(w)}`;
}

function widgetChange(a: DashboardWidget, b: DashboardWidget): string[] {
  const parts: string[] = [];
  if (a.label !== b.label) parts.push(`renamed from ${quoted(a.label)}`);
  if (a.type !== b.type) parts.push(`now a ${kind(b.type)}, was a ${kind(a.type)}`);
  if (a.page !== b.page) parts.push(`moved to page ${quoted(b.page)}`);
  const before = widgetFields(a);
  const after = widgetFields(b);
  const added = after.filter((f) => !before.includes(f));
  const removed = before.filter((f) => !after.includes(f));
  if (added.length > 0) parts.push(`adds ${list(added)}`);
  if (removed.length > 0) parts.push(`drops ${list(removed)}`);
  const datasetsBefore = a.queries.map((q) => q.dataset);
  const datasetsAfter = b.queries.map((q) => q.dataset);
  if (datasetsBefore.join() !== datasetsAfter.join())
    parts.push(`reads ${list(datasetsAfter.map(quoted))}, was ${list(datasetsBefore.map(quoted))}`);
  if (parts.length === 0 && a.body !== b.body) parts.push("settings changed");
  if (parts.length === 0 && a.position !== b.position && a.page === b.page) parts.push("moved or resized");
  return parts;
}

function datasetChange(a: DashboardDataset, b: DashboardDataset): string[] {
  const parts: string[] = [];
  if (a.label !== b.label) parts.push(`renamed from ${quoted(a.label)}`);
  if (a.kind !== b.kind) parts.push(b.kind === "sql" ? "now a SQL query" : "now reads a metric view");
  if (b.kind === "sql" && a.kind === "sql" && !same(a.sql, b.sql)) parts.push("query changed");
  if (b.kind === "metric_view" && a.kind === "metric_view") {
    if (a.source !== b.source) parts.push(`reads ${b.source}, was ${a.source}`);
    const added = b.fields.filter((f) => !a.fields.includes(f));
    const removed = a.fields.filter((f) => !b.fields.includes(f));
    if (added.length > 0) parts.push(`adds ${list(added)}`);
    if (removed.length > 0) parts.push(`drops ${list(removed)}`);
    if (!same(a.filter, b.filter))
      parts.push(
        b.filter ? (a.filter ? `filter now ${b.filter}` : `adds the filter ${b.filter}`) : "drops its filter",
      );
  }
  return parts;
}

const widgetsByName = (d: Dashboard) => new Map(d.pages.flatMap((p) => p.widgets).map((w) => [w.name, w]));
const what = (w: DashboardWidget) => (w.filter ? "filter" : "widget");

/**
 * The difference between main's dashboard and the issue's, in plain language, one entry per
 * page, dataset or widget. Widgets and datasets are matched by name; a filter is a widget whose
 * type starts with `filter-`. Pass `null` for main when the dashboard is new.
 */
export function dashboardChanges(main: Dashboard | null, issue: Dashboard): DashboardChange[] {
  const before = main ?? { datasets: [], pages: [] };
  const changes: DashboardChange[] = [];

  const pagesBefore = new Map(before.pages.map((p) => [p.name, p]));
  const pagesAfter = new Map(issue.pages.map((p) => [p.name, p]));
  for (const p of issue.pages) {
    const old = pagesBefore.get(p.name);
    if (!old)
      changes.push({
        change: "added",
        what: "page",
        key: p.name,
        name: p.label,
        text: `Added page ${quoted(p.label)}`,
      });
    else if (old.label !== p.label)
      changes.push({
        change: "changed",
        what: "page",
        key: p.name,
        name: p.label,
        text: `Renamed page ${quoted(old.label)} to ${quoted(p.label)}`,
      });
  }
  for (const p of before.pages)
    if (!pagesAfter.has(p.name))
      changes.push({
        change: "removed",
        what: "page",
        key: p.name,
        name: p.label,
        text: `Removed page ${quoted(p.label)}`,
      });

  const widgetsBefore = widgetsByName(before);
  const widgetsAfter = widgetsByName(issue);
  for (const w of widgetsAfter.values()) {
    const old = widgetsBefore.get(w.name);
    if (!old) {
      changes.push({
        change: "added",
        what: what(w),
        key: w.name,
        name: w.label,
        text: `Added ${describeWidget(w)}`,
      });
      continue;
    }
    const parts = widgetChange(old, w);
    if (parts.length > 0)
      changes.push({
        change: "changed",
        what: what(w),
        key: w.name,
        name: w.label,
        text: `Changed ${kind(w.type)} ${quoted(w.label)} ${where(w)}: ${parts.join("; ")}`,
      });
  }
  for (const w of widgetsBefore.values())
    if (!widgetsAfter.has(w.name))
      changes.push({
        change: "removed",
        what: what(w),
        key: w.name,
        name: w.label,
        text: `Removed ${describeWidget(w)}`,
      });

  const datasetsBefore = new Map(before.datasets.map((d) => [d.name, d]));
  const datasetsAfter = new Map(issue.datasets.map((d) => [d.name, d]));
  for (const d of issue.datasets) {
    const old = datasetsBefore.get(d.name);
    const reads = d.kind === "metric_view" ? `metric view ${d.source}` : "a SQL query";
    if (!old) {
      changes.push({
        change: "added",
        what: "dataset",
        key: d.name,
        name: d.label,
        text: `Added dataset ${quoted(d.label)} (${reads})`,
      });
      continue;
    }
    const parts = datasetChange(old, d);
    if (parts.length > 0)
      changes.push({
        change: "changed",
        what: "dataset",
        key: d.name,
        name: d.label,
        text: `Changed dataset ${quoted(d.label)}: ${parts.join("; ")}`,
      });
  }
  for (const d of before.datasets)
    if (!datasetsAfter.has(d.name))
      changes.push({
        change: "removed",
        what: "dataset",
        key: d.name,
        name: d.label,
        text: `Removed dataset ${quoted(d.label)}`,
      });

  return changes;
}
