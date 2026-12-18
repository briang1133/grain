// "Check it yourself" on the Verify page (decision 65): one read-only query on the SQL warehouse,
// against the issue's dev schema or prod. Table names can be left unqualified: they resolve in the
// chosen schema. Every query is in the issue's audit log.
import { useState } from "react";
import { api, ApiError, type SqlResult } from "../api.ts";

export default function SqlBox({ issueKey, initial }: { issueKey: string; initial: string }) {
  const [statement, setStatement] = useState(initial);
  const [result, setResult] = useState<SqlResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<"dev" | "prod" | null>(null);

  const run = async (target: "dev" | "prod") => {
    setRunning(target);
    setError(null);
    try {
      setResult(await api.sql(issueKey, target, statement));
    } catch (err) {
      setResult(null);
      setError(err instanceof ApiError ? err.message : "The query failed.");
    } finally {
      setRunning(null);
    }
  };

  return (
    <section className="panel sql-box">
      <h2 style={{ fontSize: 15, margin: 0 }}>Check it yourself</h2>
      <p className="muted small">
        Runs one read-only query on the SQL warehouse, in the issue's dev schema or in prod. Unqualified table
        names resolve there. Up to 200 rows are shown, and the query is recorded on the issue.
      </p>
      <label className="sr-only" htmlFor="sql-statement">
        Query
      </label>
      <textarea
        id="sql-statement"
        className="mono sql-input"
        rows={6}
        spellCheck={false}
        value={statement}
        onChange={(e) => setStatement(e.target.value)}
      />
      <div className="row actions">
        <button
          type="button"
          className="button primary"
          disabled={running !== null || !statement.trim()}
          onClick={() => void run("dev")}
        >
          {running === "dev" ? "Running…" : "Run on dev"}
        </button>
        <button
          type="button"
          className="button"
          disabled={running !== null || !statement.trim()}
          onClick={() => void run("prod")}
        >
          {running === "prod" ? "Running…" : "Run on prod"}
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {result && (
        <>
          <p className="muted small">
            {result.rows.length} {result.rows.length === 1 ? "row" : "rows"}
            {result.truncated ? " shown (more were returned)" : ""} from{" "}
            <span className="mono">{result.location}</span> in {(result.ms / 1000).toFixed(1)} s.
          </p>
          <div className="table-scroll">
            <table className="diff-table sql-result">
              <thead>
                <tr>
                  {result.columns.map((c) => (
                    <th key={c} className="mono">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, i) => (
                  <tr key={i}>
                    {row.map((v, j) => (
                      <td key={j} className="mono">
                        {v ?? <span className="muted">NULL</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
