// The newest data diff on an issue (issue #31, decision 56): for each changed model, how the issue's
// version differs from main's, built at the same time. Rows first, then the columns that changed and
// how their totals moved, then the effect by period. For a metric view (M3), the measures comparison
// takes the place of the rows: each measure's totals, and its value by the TRD's compare_by
// dimensions, changed groups first. Shown once the data diff agent has run, on the issue page and on
// Verify.
import { useEffect, useState } from "react";
import { api, ApiError, type DiffResultView, type DiffView, type MetricViewDiffView } from "../api.ts";

const MAX_PERIODS = 24;
const fmt = (v: number | null) =>
  v === null ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
/** Totals differ by more than rounding to cents. */
const differs = (a: number | null, b: number | null) =>
  a === null || b === null ? a !== b : Math.abs(a - b) >= 0.005;
const change = (a: number | null, b: number | null) => {
  if (a === null || b === null) return "—";
  if (!differs(a, b)) return "none";
  const d = b - a;
  return `${d > 0 ? "+" : "−"}${fmt(Math.abs(d))}`;
};

function Tile({
  label,
  value,
  note,
  alert,
}: {
  label: string;
  value: string;
  note?: string;
  alert?: boolean;
}) {
  return (
    <div className="diff-tile">
      <div className="muted small">{label}</div>
      <div className={`diff-tile-value${alert ? " error" : ""}`}>{value}</div>
      {note && <div className="muted small">{note}</div>}
    </div>
  );
}

function Examples({ label, keys }: { label: string; keys: string[] }) {
  if (keys.length === 0) return null;
  return (
    <p className="small">
      <span className="muted">{label}: </span>
      {keys.map((k, n) => (
        <span key={k}>
          {n > 0 && "; "}
          <span className="mono">{k}</span>
        </span>
      ))}
    </p>
  );
}

function ModelDiff({ d }: { d: DiffResultView }) {
  const moved = d.columns.filter(
    (c) => (c.changed ?? 0) > 0 || c.on !== "both" || differs(c.baseTotal, c.issueTotal),
  );
  const still = d.columns.length - moved.length;
  const periodColumns = moved
    .filter((c) => c.on === "both" && differs(c.baseTotal, c.issueTotal))
    .map((c) => c.name);
  const periods = d.periods.filter((p) =>
    p.totals.some((t) => periodColumns.includes(t.column) && differs(t.base, t.issue)),
  );
  const tag =
    d.status === "compared"
      ? d.changed + d.added + d.removed === 0 && moved.length === 0
        ? "No difference"
        : "Changed"
      : d.status === "new"
        ? "New model"
        : d.status === "duplicate_keys"
          ? "Keys not unique"
          : "Failed";

  return (
    <li className="diff-model">
      <div className="row">
        <strong className="mono">{d.asset.name}</strong>
        <span className={`tag${d.status === "failed" || d.status === "duplicate_keys" ? " risk-high" : ""}`}>
          {tag}
        </span>
      </div>
      <p>{d.summary}</p>
      {(d.status === "compared" || d.status === "duplicate_keys") && (
        <div className="diff-tiles">
          <Tile label="Rows on main" value={fmt(d.baseRows)} />
          <Tile label="Rows in the issue" value={fmt(d.issueRows)} />
          {d.status === "compared" && (
            <>
              <Tile label="Rows added" value={fmt(d.added)} />
              <Tile label="Rows removed" value={fmt(d.removed)} />
              <Tile label="Rows with changed values" value={fmt(d.changed)} />
            </>
          )}
          <Tile
            label={`Key unique (${d.keys.join(", ")})`}
            value={d.duplicateKeys.issue > 0 ? "No" : "Yes"}
            alert={d.duplicateKeys.issue > 0}
            note={
              d.duplicateKeys.base > 0
                ? `not unique on main: ${fmt(d.duplicateKeys.base)} repeated`
                : undefined
            }
          />
        </div>
      )}
      {moved.length > 0 && (
        <div className="table-scroll">
          <table className="diff-table">
            <thead>
              <tr>
                <th>Column</th>
                <th>Rows changed</th>
                <th>Total on main</th>
                <th>Total in the issue</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {moved.map((c) => (
                <tr key={c.name}>
                  <td className="mono">{c.name}</td>
                  <td>
                    {c.on === "issue" ? "new column" : c.on === "base" ? "column removed" : fmt(c.changed)}
                  </td>
                  <td>{fmt(c.baseTotal)}</td>
                  <td>{fmt(c.issueTotal)}</td>
                  <td>{change(c.baseTotal, c.issueTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {still > 0 && d.status === "compared" && (
        <p className="muted small">
          {still} other {still === 1 ? "column is" : "columns are"} the same in every matched row.
        </p>
      )}
      {d.periodColumn && periods.length > 0 && (
        <>
          <h3 className="diff-subhead">Effect on reported numbers, by {d.periodColumn}</h3>
          <div className="table-scroll">
            <table className="diff-table">
              <thead>
                <tr>
                  <th>{d.periodColumn}</th>
                  {periodColumns.map((c) => (
                    <th key={c} colSpan={3} className="mono">
                      {c}
                    </th>
                  ))}
                </tr>
                <tr>
                  <th />
                  {periodColumns.map((c) => (
                    <Sub key={c} />
                  ))}
                </tr>
              </thead>
              <tbody>
                {periods.slice(-MAX_PERIODS).map((p) => (
                  <tr key={p.period}>
                    <td className="mono">{p.period}</td>
                    {periodColumns.map((c) => {
                      const t = p.totals.find((x) => x.column === c);
                      return <Cells key={c} base={t?.base ?? null} issue={t?.issue ?? null} />;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            {periods.length > MAX_PERIODS
              ? `The latest ${MAX_PERIODS} of ${periods.length} periods that changed. `
              : ""}
            {d.periods.length - periods.length > 0
              ? `${d.periods.length - periods.length} ${d.periods.length - periods.length === 1 ? "period is" : "periods are"} unchanged.`
              : ""}
          </p>
        </>
      )}
      <Examples label="Examples of rows added" keys={d.examples.added} />
      <Examples label="Examples of rows removed" keys={d.examples.removed} />
      <Examples label="Examples of rows changed" keys={d.examples.changed} />
      <Examples label="Repeated keys" keys={d.examples.duplicate} />
    </li>
  );
}

const Sub = () => (
  <>
    <th className="small">Main</th>
    <th className="small">Issue</th>
    <th className="small">Change</th>
  </>
);
const Cells = ({ base, issue }: { base: number | null; issue: number | null }) => (
  <>
    <td>{fmt(base)}</td>
    <td>{fmt(issue)}</td>
    <td>{change(base, issue)}</td>
  </>
);

/** A measure's value as the warehouse gave it: a number when it is one. */
const asNumber = (v: string | null) =>
  v === null || v.trim() === "" || Number.isNaN(Number(v)) ? null : Number(v);
const shown = (v: string | null) => {
  const n = asNumber(v);
  return n === null ? (v ?? "—") : fmt(n);
};
const moved = (base: string | null, issue: string | null) => {
  const a = asNumber(base);
  const b = asNumber(issue);
  if (a === null || b === null) return base === issue ? "none" : "—";
  return change(a, b);
};

const MEASURE_STATUS: Record<string, string> = {
  new: "New measure: main's version does not have it.",
  removed: "Removed: only main's version has it.",
};

/** One metric view's measures comparison (M3). */
function MetricViewDiff({ d }: { d: MetricViewDiffView }) {
  return (
    <li className="diff-model">
      <div className="row gate-head">
        <span className="tag">Metric view</span>
        <span className="mono">{d.asset.path}</span>
      </div>
      <p className={d.status === "failed" ? "error small" : "small"}>{d.summary}</p>
      {d.measures.map((m) => {
        const changedRows = m.rows.filter((r) => r.changed);
        return (
          <div key={m.measure} className="measure-diff">
            <h3 className="diff-subhead mono">{m.measure}</h3>
            {m.status === "compared" ? (
              <>
                <div className="diff-tiles">
                  <Tile label="Main" value={shown(m.baseTotal)} note="over the whole view" />
                  <Tile label="Issue" value={shown(m.issueTotal)} note="over the whole view" />
                  <Tile
                    label="Groups changed"
                    value={`${fmt(m.changed)} of ${fmt(m.groups)}`}
                    note={d.compareBy.length > 0 ? `by ${d.compareBy.join(", ")}` : "in total"}
                    alert={(m.changed ?? 0) > 0}
                  />
                </div>
                {m.rows.length > 0 && (
                  <details open={changedRows.length > 0}>
                    <summary className="small">
                      {changedRows.length > 0
                        ? `The ${(m.changed ?? 0) > changedRows.length ? "first " : ""}${changedRows.length} changed ${changedRows.length === 1 ? "group" : "groups"}`
                        : `No group changed; showing ${m.rows.length}`}
                    </summary>
                    <div className="table-scroll">
                      <table className="diff-table">
                        <thead>
                          <tr>
                            {d.compareBy.map((c) => (
                              <th key={c} className="mono">
                                {c}
                              </th>
                            ))}
                            <Sub />
                          </tr>
                        </thead>
                        <tbody>
                          {(changedRows.length > 0 ? changedRows : m.rows).map((r, n) => (
                            <tr key={n}>
                              {d.compareBy.map((c) => (
                                <td key={c} className="mono">
                                  {r.dims[c] ?? "NULL"}
                                </td>
                              ))}
                              <td>{shown(r.base)}</td>
                              <td>{shown(r.issue)}</td>
                              <td>{moved(r.base, r.issue)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}
              </>
            ) : (
              <p className={m.status === "failed" ? "error small" : "small muted"}>
                {MEASURE_STATUS[m.status] ?? `Not compared: ${m.detail ?? "no reason given"}`}
              </p>
            )}
          </div>
        );
      })}
    </li>
  );
}

/** One data diff run's results. */
export function DiffResults({ run }: { run: NonNullable<DiffView["run"]> }) {
  return (
    <section className="panel diff-panel" aria-labelledby="diff-heading">
      <div className="row gate-head">
        <h2 id="diff-heading" style={{ fontSize: 15, margin: 0 }}>
          Data diff
        </h2>
      </div>
      <p className="muted small">
        <span className="mono">{run.target}</span> compared with main's version built at the same time in{" "}
        <span className="mono">{run.baseTarget}</span>, {new Date(run.at).toLocaleString()}.
        {run.results.length > 0 && " Rows are matched by each model's keys."}
        {(run.measures?.length ?? 0) > 0 &&
          " Metric view measures are compared by the dimensions the TRD names."}
      </p>
      <ul className="diff-models">
        {run.results.map((d) => (
          <ModelDiff key={d.asset.name} d={d} />
        ))}
        {run.measures?.map((d) => (
          <MetricViewDiff key={d.asset.name} d={d} />
        ))}
      </ul>
    </section>
  );
}

export default function DiffPanel({ issueKey, refresh }: { issueKey: string; refresh?: unknown }) {
  const [view, setView] = useState<DiffView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .diff(issueKey)
      .then((v) => {
        setView(v);
        setError(null);
      })
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Loading the data diff failed."),
      );
  }, [issueKey, refresh]);

  if (error)
    return (
      <section className="panel diff-panel">
        <p role="alert" className="error">
          {error}
        </p>
      </section>
    );
  if (!view?.run) return null;
  return <DiffResults run={view.run} />;
}
