// Model layouts in the TRD (issue #28, decision 51). "Proposed changes" holds prose and one YAML
// block per model; this shows the prose as text and each layout as an expandable card, editable as
// a form or as YAML. Both write the same YAML block back, through the same strict checks.
import {
  COLUMN_TESTS,
  parseModelLayout,
  type ColumnTest,
  type ModelLayout,
  type ModelLayoutInput,
} from "@grain/core/models";
import { entryFor, joinChanges, layoutEntry, splitChanges, type LayoutEntry } from "@grain/core/documents";
import { useEffect, useMemo, useState } from "react";

export interface LayoutTargets {
  /** Where the model lands in prod, without its name: `catalog.schema`. */
  prod: string | null;
  /** The issue's dev schema: `catalog.schema`. */
  dev: string | null;
}

const LAYERS = ["staging", "intermediate", "mart"] as const;
const SENSITIVITY = ["public", "internal", "confidential", "restricted"] as const;
const list = (text: string) =>
  text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function testLabel(t: ColumnTest): string {
  switch (t.type) {
    case "accepted_values":
      return `one of ${t.values.join(", ")}`;
    case "range":
      return [t.min !== undefined ? `≥ ${t.min}` : "", t.max !== undefined ? `≤ ${t.max}` : ""]
        .filter(Boolean)
        .join(" and ");
    case "relationship":
      return `in ${t.to}.${t.column}`;
    default:
      return t.type.replace("_", " ");
  }
}

/** The layout, read-only, in the shape of the design reference. */
function LayoutView({ layout, targets }: { layout: ModelLayout; targets: LayoutTargets }) {
  const fks = layout.columns.flatMap((c) =>
    c.tests
      .filter((t) => t.type === "relationship")
      .map((t) => ({ column: c.name, to: `${t.to}.${t.column}` })),
  );
  const facts: [string, string][] = [
    ["Layer", layout.layer],
    ["Materialization", layout.materialization.replace("_", " ")],
    ["Grain", layout.grain],
    ["Schedule", layout.schedule || "—"],
    ["Owner", layout.owner || "—"],
    ["Sensitivity", layout.sensitivity],
    ["Tags", layout.tags.join(", ") || "—"],
    ["Target", targets.prod ? `${targets.prod}.${layout.name}` : "prod, from .grain/grain.yml"],
  ];
  return (
    <div className="layout-view">
      <h4>Model definition</h4>
      <p>{layout.description}</p>
      <dl className="layout-facts">
        {facts.map(([k, v]) => (
          <div key={k} className="fact">
            <dt>{k}</dt>
            <dd className={k === "Target" ? "mono" : undefined}>{v}</dd>
          </div>
        ))}
      </dl>
      {targets.dev && <p className="small muted">Builds for this issue go to {targets.dev}.</p>}
      <h4>Keys and relationships</h4>
      <ul className="plain">
        <li>
          <span className="tag">PK</span> <span className="mono">{layout.keys.primary.join(", ")}</span>{" "}
          <span className="req-id mono">{layout.keys.requirement}</span>
        </li>
        {fks.map((f) => (
          <li key={`${f.column}-${f.to}`}>
            <span className="tag">FK</span>{" "}
            <span className="mono">
              {f.column} → {f.to}
            </span>
          </li>
        ))}
      </ul>
      <p className="small">
        <span className="muted">Reads from</span> <span className="mono">{layout.sources.join(", ")}</span>
      </p>
      <h4>Columns</h4>
      <div className="table-scroll">
        <table className="layout-columns">
          <thead>
            <tr>
              <th>Column</th>
              <th>Type</th>
              <th>Definition</th>
              <th>Tests</th>
              <th>Req</th>
            </tr>
          </thead>
          <tbody>
            {layout.columns.map((c) => (
              <tr key={c.name}>
                <td className="mono">{c.name}</td>
                <td className="mono">{c.type}</td>
                <td>
                  {c.description}
                  {c.definition && <div className="small muted">{c.definition}</div>}
                </td>
                <td className="small">
                  {c.tests.map((t) => `${testLabel(t)} (${t.requirement})`).join("; ") || "—"}
                </td>
                <td className="mono small">{c.requirements.join(" ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {layout.tests.length > 0 && (
        <>
          <h4>Model tests</h4>
          <ul className="plain">
            {layout.tests.map((t) => (
              <li key={t.name}>
                <span className="req-id mono">{t.requirement}</span> <span className="mono">{t.name}</span>:{" "}
                {t.description}
                {!t.sql && <span className="small muted"> (query not written yet)</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

type TestDraft = {
  type: ColumnTest["type"];
  requirement: string;
  values?: string;
  min?: string;
  max?: string;
  to?: string;
  column?: string;
};

const toDraftTest = (t: ColumnTest): TestDraft => ({
  type: t.type,
  requirement: t.requirement,
  ...(t.type === "accepted_values" ? { values: t.values.join(", ") } : {}),
  ...(t.type === "range" ? { min: t.min?.toString() ?? "", max: t.max?.toString() ?? "" } : {}),
  ...(t.type === "relationship" ? { to: t.to, column: t.column } : {}),
});

function fromDraftTest(t: TestDraft): Record<string, unknown> {
  const base = { type: t.type, requirement: t.requirement };
  if (t.type === "accepted_values") return { ...base, values: list(t.values ?? "") };
  if (t.type === "range") {
    return {
      ...base,
      ...(t.min?.trim() ? { min: Number(t.min) } : {}),
      ...(t.max?.trim() ? { max: Number(t.max) } : {}),
    };
  }
  if (t.type === "relationship") return { ...base, to: (t.to ?? "").trim(), column: (t.column ?? "").trim() };
  return base;
}

const field = (label: string, el: React.ReactNode) => (
  <label className="layout-field">
    <span className="small muted">{label}</span>
    {el}
  </label>
);

/** The layout as a form. Nothing reaches the TRD until it passes the layout's checks. */
function LayoutForm({
  layout,
  requirementIds,
  onSave,
  onCancel,
}: {
  layout: ModelLayout;
  requirementIds: string[];
  onSave: (layout: ModelLayout) => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState(() => ({
    ...layout,
    tagsText: layout.tags.join(", "),
    sourcesText: layout.sources.join(", "),
    keysText: layout.keys.primary.join(", "),
    columns: layout.columns.map((c) => ({
      ...c,
      requirementsText: c.requirements.join(", "),
      tests: c.tests.map(toDraftTest),
    })),
  }));
  const [problems, setProblems] = useState<string[]>([]);
  const set = (patch: Partial<typeof d>) => setD({ ...d, ...patch });
  const setColumn = (i: number, patch: Partial<(typeof d.columns)[number]>) =>
    set({ columns: d.columns.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const ids = requirementIds.length ? requirementIds : ["R1"];

  const save = () => {
    const input: ModelLayoutInput = {
      name: d.name.trim(),
      description: d.description,
      layer: d.layer,
      materialization: d.materialization,
      grain: d.grain,
      schedule: d.schedule,
      owner: d.owner,
      sensitivity: d.sensitivity,
      tags: list(d.tagsText),
      sources: list(d.sourcesText),
      keys: { primary: list(d.keysText), requirement: d.keys.requirement },
      columns: d.columns.map((c) => ({
        name: c.name.trim(),
        type: c.type.trim().toUpperCase(),
        description: c.description,
        definition: c.definition,
        requirements: list(c.requirementsText),
        tests: c.tests.map(fromDraftTest) as ModelLayoutInput["columns"][number]["tests"],
      })),
      tests: d.tests,
    };
    const parsed = parseModelLayout(input);
    if (!parsed.layout) {
      setProblems(parsed.problems.map((p) => `${p.at}: ${p.message}`));
      return;
    }
    onSave(parsed.layout);
  };

  const req = (value: string, onChange: (v: string) => void, label: string) => (
    <select className="field" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {[...new Set([...ids, value])].map((id) => (
        <option key={id}>{id}</option>
      ))}
    </select>
  );

  return (
    <div className="layout-form">
      <div className="layout-grid">
        {field(
          "Name",
          <input className="field mono" value={d.name} onChange={(e) => set({ name: e.target.value })} />,
        )}
        {field(
          "Layer",
          <select
            className="field"
            value={d.layer}
            onChange={(e) => set({ layer: e.target.value as ModelLayout["layer"] })}
          >
            {LAYERS.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>,
        )}
        {field(
          "Materialization",
          <select
            className="field"
            value={d.materialization}
            onChange={(e) => set({ materialization: e.target.value as ModelLayout["materialization"] })}
          >
            <option value="materialized_view">materialized view</option>
            <option value="streaming_table">streaming table</option>
          </select>,
        )}
        {field(
          "Sensitivity",
          <select
            className="field"
            value={d.sensitivity}
            onChange={(e) => set({ sensitivity: e.target.value as ModelLayout["sensitivity"] })}
          >
            {SENSITIVITY.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>,
        )}
        {field(
          "Grain",
          <input className="field" value={d.grain} onChange={(e) => set({ grain: e.target.value })} />,
        )}
        {field(
          "Schedule",
          <input className="field" value={d.schedule} onChange={(e) => set({ schedule: e.target.value })} />,
        )}
        {field(
          "Owner",
          <input className="field" value={d.owner} onChange={(e) => set({ owner: e.target.value })} />,
        )}
        {field(
          "Tags, comma separated",
          <input className="field" value={d.tagsText} onChange={(e) => set({ tagsText: e.target.value })} />,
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
      {field(
        "Reads from, comma separated",
        <input
          className="field mono"
          value={d.sourcesText}
          onChange={(e) => set({ sourcesText: e.target.value })}
        />,
      )}
      <div className="layout-grid">
        {field(
          "Primary key columns, comma separated",
          <input
            className="field mono"
            value={d.keysText}
            onChange={(e) => set({ keysText: e.target.value })}
          />,
        )}
        {field(
          "Key proves",
          req(
            d.keys.requirement,
            (v) => set({ keys: { ...d.keys, requirement: v } }),
            "Requirement the key proves",
          ),
        )}
      </div>

      <h4>Columns</h4>
      {d.columns.map((c, i) => (
        <fieldset key={i} className="layout-column">
          <legend className="mono">{c.name || `column ${i + 1}`}</legend>
          <div className="layout-grid">
            {field(
              "Name",
              <input
                className="field mono"
                value={c.name}
                onChange={(e) => setColumn(i, { name: e.target.value })}
              />,
            )}
            {field(
              "Type",
              <input
                className="field mono"
                value={c.type}
                onChange={(e) => setColumn(i, { type: e.target.value })}
              />,
            )}
            {field(
              "Requirements",
              <input
                className="field mono"
                value={c.requirementsText}
                onChange={(e) => setColumn(i, { requirementsText: e.target.value })}
              />,
            )}
          </div>
          {field(
            "Description",
            <input
              className="field"
              value={c.description}
              onChange={(e) => setColumn(i, { description: e.target.value })}
            />,
          )}
          {field(
            "Definition",
            <input
              className="field"
              value={c.definition}
              onChange={(e) => setColumn(i, { definition: e.target.value })}
            />,
          )}
          {c.tests.map((t, k) => {
            const setTest = (patch: Partial<TestDraft>) =>
              setColumn(i, { tests: c.tests.map((x, m) => (m === k ? { ...x, ...patch } : x)) });
            return (
              <div key={k} className="row layout-test">
                <select
                  className="field"
                  aria-label="Test"
                  value={t.type}
                  onChange={(e) => setTest({ type: e.target.value as TestDraft["type"] })}
                >
                  {COLUMN_TESTS.map((x) => (
                    <option key={x} value={x}>
                      {x.replace("_", " ")}
                    </option>
                  ))}
                </select>
                {req(t.requirement, (v) => setTest({ requirement: v }), "Requirement the test proves")}
                {t.type === "accepted_values" && (
                  <input
                    className="field"
                    aria-label="Values"
                    placeholder="values, comma separated"
                    value={t.values ?? ""}
                    onChange={(e) => setTest({ values: e.target.value })}
                  />
                )}
                {t.type === "range" && (
                  <>
                    <input
                      className="field"
                      aria-label="Minimum"
                      placeholder="min"
                      size={6}
                      value={t.min ?? ""}
                      onChange={(e) => setTest({ min: e.target.value })}
                    />
                    <input
                      className="field"
                      aria-label="Maximum"
                      placeholder="max"
                      size={6}
                      value={t.max ?? ""}
                      onChange={(e) => setTest({ max: e.target.value })}
                    />
                  </>
                )}
                {t.type === "relationship" && (
                  <>
                    <input
                      aria-label="Table"
                      className="field mono"
                      placeholder="catalog.schema.table"
                      value={t.to ?? ""}
                      onChange={(e) => setTest({ to: e.target.value })}
                    />
                    <input
                      aria-label="Column"
                      className="field mono"
                      placeholder="column"
                      size={12}
                      value={t.column ?? ""}
                      onChange={(e) => setTest({ column: e.target.value })}
                    />
                  </>
                )}
                <button
                  type="button"
                  className="link-button"
                  onClick={() => setColumn(i, { tests: c.tests.filter((_, m) => m !== k) })}
                >
                  Remove test
                </button>
              </div>
            );
          })}
          <div className="row">
            <button
              type="button"
              className="link-button"
              onClick={() =>
                setColumn(i, { tests: [...c.tests, { type: "not_null", requirement: ids[0]! }] })
              }
            >
              Add test
            </button>
            <button
              type="button"
              className="link-button"
              onClick={() => set({ columns: d.columns.filter((_, j) => j !== i) })}
            >
              Remove column
            </button>
          </div>
        </fieldset>
      ))}
      <button
        type="button"
        className="button"
        onClick={() =>
          set({
            columns: [
              ...d.columns,
              {
                name: "",
                type: "STRING",
                description: "",
                definition: "",
                requirements: [],
                requirementsText: "",
                tests: [],
              },
            ],
          })
        }
      >
        Add column
      </button>
      <p className="small muted">Model tests with their queries are edited as YAML.</p>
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

function YamlEditor({
  entry,
  onSave,
  onCancel,
}: {
  entry: LayoutEntry;
  onSave: (e: LayoutEntry) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(entry.yaml);
  const checked = useMemo(() => layoutEntry(text), [text]);
  return (
    <div className="layout-yaml">
      <label className="sr-only" htmlFor="layout-yaml">
        Model layout as YAML
      </label>
      <textarea
        id="layout-yaml"
        className="field mono"
        rows={Math.min(40, Math.max(10, text.split("\n").length + 1))}
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
      />
      {checked.problems.length > 0 ? (
        <ul className="small problem">
          {checked.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : (
        <p className="small ok-text">The layout is valid.</p>
      )}
      <div className="row actions">
        <button type="button" className="button primary" onClick={() => onSave(checked)}>
          {checked.layout ? "Save layout" : "Save with problems"}
        </button>
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function LayoutCard({
  entry,
  index,
  targets,
  requirementIds,
  pipelinesDir,
  onChange,
  onRemove,
}: {
  entry: LayoutEntry;
  index: number;
  targets: LayoutTargets;
  requirementIds: string[];
  pipelinesDir: string;
  onChange: (e: LayoutEntry) => void;
  onRemove: () => void;
}) {
  const [mode, setMode] = useState<"closed" | "view" | "form" | "yaml">(entry.layout ? "closed" : "yaml");
  const name = entry.layout?.name ?? `model layout ${index + 1}`;
  return (
    <li className="layout-card">
      <div className="row layout-head">
        <span className="mono">{entry.layout ? `${pipelinesDir}/${entry.layout.name}.sql` : name}</span>
        {!entry.layout && <span className="tag risk-high">Layout has problems</span>}
        {entry.layout && (
          <button
            type="button"
            className="link-button"
            aria-expanded={mode !== "closed"}
            onClick={() => setMode(mode === "closed" ? "view" : "closed")}
          >
            {mode === "closed" ? "Show model layout" : "Hide model layout"}
          </button>
        )}
      </div>
      {entry.layout && mode === "closed" && <p className="small muted">{entry.layout.description}</p>}
      {mode === "view" && entry.layout && (
        <>
          <LayoutView layout={entry.layout} targets={targets} />
          <div className="row actions">
            <button type="button" className="button" onClick={() => setMode("form")}>
              Edit
            </button>
            <button type="button" className="button" onClick={() => setMode("yaml")}>
              Edit as YAML
            </button>
            <button type="button" className="button" onClick={onRemove}>
              Remove model
            </button>
          </div>
        </>
      )}
      {mode === "form" && entry.layout && (
        <LayoutForm
          layout={entry.layout}
          requirementIds={requirementIds}
          onSave={(l) => {
            onChange(entryFor(l));
            setMode("view");
          }}
          onCancel={() => setMode("view")}
        />
      )}
      {mode === "yaml" && (
        <YamlEditor
          entry={entry}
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

/** A starting point for a new layout, valid once a name and a column are filled in. */
const blankLayout = (requirement: string): string =>
  [
    "name: new_model",
    "description: What the model is for.",
    "layer: mart",
    "materialization: materialized_view",
    "grain: one row per ...",
    "sources:",
    "  - catalog.schema.table",
    "keys:",
    "  primary:",
    "    - id",
    `  requirement: ${requirement}`,
    "columns:",
    "  - name: id",
    "    type: STRING",
    "    description: What a row is.",
  ].join("\n");

/** "Proposed changes": the prose as text, then each model layout as a card. */
export function ProposedChanges({
  value,
  onChange,
  prose,
  targets,
  requirementIds,
  pipelinesDir,
}: {
  value: string;
  onChange: (changes: string) => void;
  /** Renders the prose editor with its text and change handler. */
  prose: (text: string, onText: (text: string) => void) => React.ReactNode;
  targets: LayoutTargets;
  requirementIds: string[];
  pipelinesDir: string;
}) {
  const split = useMemo(() => splitChanges(value), [value]);
  // The prose keeps what is being typed, trailing newlines included; joining trims it.
  const [text, setText] = useState(split.prose);
  useEffect(() => {
    if (split.prose !== text.trim().replace(/\n{3,}/g, "\n\n")) setText(split.prose);
    // Only an outside change to the stored text resets what is being typed.
  }, [split.prose]);

  const setLayouts = (layouts: LayoutEntry[]) => onChange(joinChanges(text, layouts));
  return (
    <>
      {prose(text, (t) => {
        setText(t);
        onChange(joinChanges(t, split.layouts));
      })}
      <div className="layouts" aria-label="Model layouts">
        {split.layouts.length > 0 && (
          <ul className="layout-list">
            {split.layouts.map((e, i) => (
              <LayoutCard
                key={`${i}:${e.layout?.name ?? ""}`}
                entry={e}
                index={i}
                targets={targets}
                requirementIds={requirementIds}
                pipelinesDir={pipelinesDir}
                onChange={(next) => setLayouts(split.layouts.map((x, j) => (j === i ? next : x)))}
                onRemove={() => setLayouts(split.layouts.filter((_, j) => j !== i))}
              />
            ))}
          </ul>
        )}
        <button
          type="button"
          className="button"
          onClick={() => setLayouts([...split.layouts, layoutEntry(blankLayout(requirementIds[0] ?? "R1"))])}
        >
          Add model layout
        </button>
      </div>
    </>
  );
}
