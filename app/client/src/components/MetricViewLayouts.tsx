// Metric view layouts in the TRD (M3, decision 71). Each one is a card beside the model layouts,
// read-only by default and editable as a form or as YAML. Both write the same YAML block back,
// through the same strict checks, and the card shows the file the analytics repo will keep.
import {
  metricViewPath,
  metricViewYaml,
  parseMetricViewLayout,
  type MetricViewLayout,
  type MetricViewLayoutInput,
} from "@grain/core/metric-views";
import { metricViewEntry, metricViewEntryFor, type MetricViewEntry } from "@grain/core/documents";
import { useState } from "react";
import { YamlEditor, field, list, type LayoutTargets } from "./LayoutParts.tsx";

/** The layout, read-only. */
function MetricViewView({
  layout,
  targets,
  metricViewsDir,
}: {
  layout: MetricViewLayout;
  targets: LayoutTargets;
  metricViewsDir: string;
}) {
  const facts: [string, string][] = [
    ["Source", layout.source],
    ["Filter", layout.filter ?? "—"],
    ["Compared with prod by", layout.compare_by.join(", ") || "—"],
    ["Target", targets.prod ? `${targets.prod}.${layout.name}` : "prod, from .grain/grain.yml"],
  ];
  return (
    <div className="layout-view">
      <h4>Metric view definition</h4>
      <p>{layout.description}</p>
      <dl className="layout-facts">
        {facts.map(([k, v]) => (
          <div key={k} className="fact">
            <dt>{k}</dt>
            <dd className={k === "Compared with prod by" ? undefined : "mono"}>{v}</dd>
          </div>
        ))}
      </dl>
      {targets.dev && <p className="small muted">Builds for this issue go to {targets.dev}.</p>}
      {layout.joins.length > 0 && (
        <>
          <h4>Joins</h4>
          <ul className="plain">
            {layout.joins.map((j) => (
              <li key={j.name}>
                <span className="mono">{j.name}</span> <span className="muted">from</span>{" "}
                <span className="mono">{j.source}</span> <span className="muted">on</span>{" "}
                <span className="mono">{j.on}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <h4>Dimensions</h4>
      <div className="table-scroll">
        <table className="layout-columns">
          <thead>
            <tr>
              <th>Dimension</th>
              <th>Expression</th>
              <th>Description</th>
            </tr>
          </thead>
          <tbody>
            {layout.dimensions.map((d) => (
              <tr key={d.name}>
                <td className="mono">{d.name}</td>
                <td className="mono small">{d.expr}</td>
                <td>{d.description || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h4>Measures</h4>
      <div className="table-scroll">
        <table className="layout-columns">
          <thead>
            <tr>
              <th>Measure</th>
              <th>Expression</th>
              <th>Description</th>
              <th>Req</th>
            </tr>
          </thead>
          <tbody>
            {layout.measures.map((m) => (
              <tr key={m.name}>
                <td className="mono">{m.name}</td>
                <td className="mono small">{m.expr}</td>
                <td>{m.description}</td>
                <td className="mono small">{m.requirements.join(" ") || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary className="small">
          The file in the analytics repo:{" "}
          <span className="mono">{metricViewPath(metricViewsDir, layout.name)}</span>
        </summary>
        <pre className="mono small">{metricViewYaml(layout)}</pre>
      </details>
    </div>
  );
}

type Draft = Omit<MetricViewLayout, "measures" | "compare_by" | "filter"> & {
  filter: string;
  compareText: string;
  measures: (MetricViewLayout["measures"][number] & { requirementsText: string })[];
};

const toDraft = (l: MetricViewLayout): Draft => ({
  ...l,
  filter: l.filter ?? "",
  compareText: l.compare_by.join(", "),
  measures: l.measures.map((m) => ({ ...m, requirementsText: m.requirements.join(", ") })),
});

function fromDraft(d: Draft): MetricViewLayoutInput {
  return {
    name: d.name.trim(),
    description: d.description,
    source: d.source.trim(),
    ...(d.filter.trim() ? { filter: d.filter.trim() } : {}),
    joins: d.joins.map((j) => ({ name: j.name.trim(), source: j.source.trim(), on: j.on.trim() })),
    dimensions: d.dimensions.map((x) => ({
      name: x.name.trim(),
      expr: x.expr.trim(),
      description: x.description,
    })),
    measures: d.measures.map((m) => ({
      name: m.name.trim(),
      expr: m.expr.trim(),
      description: m.description,
      requirements: list(m.requirementsText),
    })),
    compare_by: list(d.compareText),
  };
}

const remove = <T,>(items: T[], i: number) => items.filter((_, j) => j !== i);
const replace = <T,>(items: T[], i: number, patch: Partial<T>) =>
  items.map((x, j) => (j === i ? { ...x, ...patch } : x));

/** A text input for one field of the form. */
const input = (value: string, onChange: (v: string) => void, mono = true) => (
  <input className={mono ? "field mono" : "field"} value={value} onChange={(e) => onChange(e.target.value)} />
);

/** The layout as a form. Nothing reaches the TRD until it passes the layout's checks. */
function MetricViewForm({
  layout,
  onSave,
  onCancel,
}: {
  layout: MetricViewLayout;
  onSave: (layout: MetricViewLayout) => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState(() => toDraft(layout));
  const [problems, setProblems] = useState<string[]>([]);
  const set = (patch: Partial<Draft>) => setD({ ...d, ...patch });

  const save = () => {
    const parsed = parseMetricViewLayout(fromDraft(d));
    if (!parsed.layout) {
      setProblems(parsed.problems.map((p) => `${p.at}: ${p.message}`));
      return;
    }
    onSave(parsed.layout);
  };

  return (
    <div className="layout-form">
      <div className="layout-grid">
        {field(
          "Name",
          input(d.name, (v) => set({ name: v })),
        )}
        {field(
          "Source, catalog.schema.table",
          input(d.source, (v) => set({ source: v })),
        )}
        {field(
          "Filter, as SQL (optional)",
          input(d.filter, (v) => set({ filter: v })),
        )}
        {field(
          "Compare with prod by, comma separated dimensions",
          input(d.compareText, (v) => set({ compareText: v })),
        )}
      </div>
      {field(
        "Description",
        <textarea
          className="field"
          rows={2}
          value={d.description}
          onChange={(e) => set({ description: e.target.value })}
        />,
      )}

      <h4>Joins</h4>
      {d.joins.map((j, i) => (
        <div key={i} className="row layout-test">
          {field(
            "Name",
            input(j.name, (v) => set({ joins: replace(d.joins, i, { name: v }) })),
          )}
          {field(
            "Table",
            input(j.source, (v) => set({ joins: replace(d.joins, i, { source: v }) })),
          )}
          {field(
            "On",
            input(j.on, (v) => set({ joins: replace(d.joins, i, { on: v }) })),
          )}
          <button type="button" className="link-button" onClick={() => set({ joins: remove(d.joins, i) })}>
            Remove join
          </button>
        </div>
      ))}
      <button
        type="button"
        className="link-button"
        onClick={() => set({ joins: [...d.joins, { name: "", source: "", on: "" }] })}
      >
        Add join
      </button>

      <h4>Dimensions</h4>
      {d.dimensions.map((x, i) => (
        <fieldset key={i} className="layout-column">
          <legend className="mono">{x.name || `dimension ${i + 1}`}</legend>
          <div className="layout-grid">
            {field(
              "Name",
              input(x.name, (v) => set({ dimensions: replace(d.dimensions, i, { name: v }) })),
            )}
            {field(
              "Expression",
              input(x.expr, (v) => set({ dimensions: replace(d.dimensions, i, { expr: v }) })),
            )}
          </div>
          {field(
            "Description",
            input(
              x.description,
              (v) => set({ dimensions: replace(d.dimensions, i, { description: v }) }),
              false,
            ),
          )}
          <button
            type="button"
            className="link-button"
            onClick={() => set({ dimensions: remove(d.dimensions, i) })}
          >
            Remove dimension
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        className="button"
        onClick={() => set({ dimensions: [...d.dimensions, { name: "", expr: "", description: "" }] })}
      >
        Add dimension
      </button>

      <h4>Measures</h4>
      {d.measures.map((m, i) => (
        <fieldset key={i} className="layout-column">
          <legend className="mono">{m.name || `measure ${i + 1}`}</legend>
          <div className="layout-grid">
            {field(
              "Name",
              input(m.name, (v) => set({ measures: replace(d.measures, i, { name: v }) })),
            )}
            {field(
              "Aggregate expression",
              input(m.expr, (v) => set({ measures: replace(d.measures, i, { expr: v }) })),
            )}
            {field(
              "Requirements",
              input(m.requirementsText, (v) =>
                set({ measures: replace(d.measures, i, { requirementsText: v }) }),
              ),
            )}
          </div>
          {field(
            "Description",
            input(m.description, (v) => set({ measures: replace(d.measures, i, { description: v }) }), false),
          )}
          <button
            type="button"
            className="link-button"
            onClick={() => set({ measures: remove(d.measures, i) })}
          >
            Remove measure
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        className="button"
        onClick={() =>
          set({
            measures: [
              ...d.measures,
              { name: "", expr: "", description: "", requirements: [], requirementsText: "" },
            ],
          })
        }
      >
        Add measure
      </button>

      {problems.length > 0 && (
        <ul role="alert" className="error small">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="row actions">
        <button type="button" className="button primary" onClick={save}>
          Save layout
        </button>
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function MetricViewCard({
  entry,
  index,
  targets,
  metricViewsDir,
  onChange,
  onRemove,
}: {
  entry: MetricViewEntry;
  index: number;
  targets: LayoutTargets;
  metricViewsDir: string;
  onChange: (e: MetricViewEntry) => void;
  onRemove: () => void;
}) {
  const [mode, setMode] = useState<"closed" | "view" | "form" | "yaml">(entry.layout ? "closed" : "yaml");
  const name = entry.layout?.name ?? `metric view layout ${index + 1}`;
  return (
    <li className="layout-card">
      <div className="row layout-head">
        <span className="tag">Metric view</span>
        <span className="mono">
          {entry.layout ? metricViewPath(metricViewsDir, entry.layout.name) : name}
        </span>
        {!entry.layout && <span className="tag risk-high">Layout has problems</span>}
        {entry.layout && (
          <button
            type="button"
            className="link-button"
            aria-expanded={mode !== "closed"}
            onClick={() => setMode(mode === "closed" ? "view" : "closed")}
          >
            {mode === "closed" ? "Show metric view layout" : "Hide metric view layout"}
          </button>
        )}
      </div>
      {entry.layout && mode === "closed" && <p className="small muted">{entry.layout.description}</p>}
      {mode === "view" && entry.layout && (
        <>
          <MetricViewView layout={entry.layout} targets={targets} metricViewsDir={metricViewsDir} />
          <div className="row actions">
            <button type="button" className="button" onClick={() => setMode("form")}>
              Edit
            </button>
            <button type="button" className="button" onClick={() => setMode("yaml")}>
              Edit as YAML
            </button>
            <button type="button" className="button" onClick={onRemove}>
              Remove metric view
            </button>
          </div>
        </>
      )}
      {mode === "form" && entry.layout && (
        <MetricViewForm
          layout={entry.layout}
          onSave={(l) => {
            onChange(metricViewEntryFor(l));
            setMode("view");
          }}
          onCancel={() => setMode("view")}
        />
      )}
      {mode === "yaml" && (
        <YamlEditor
          entry={entry}
          check={metricViewEntry}
          label="Metric view layout as YAML"
          onSave={(e) => {
            onChange(e);
            setMode(e.layout ? "view" : "yaml");
          }}
          onCancel={() => setMode(entry.layout ? "view" : "yaml")}
        />
      )}
    </li>
  );
}

/** A starting point for a new metric view layout, valid once its names and expressions are filled in. */
export const blankMetricView = (requirement: string): string =>
  [
    "name: new_metric_view",
    "description: What the measures are for.",
    "source: catalog.schema.table",
    "dimensions:",
    "  - name: month",
    "    expr: DATE_TRUNC('MONTH', source.event_date)",
    "measures:",
    "  - name: row_count",
    "    expr: COUNT(1)",
    "    description: Rows.",
    "    requirements:",
    `      - ${requirement}`,
  ].join("\n");
