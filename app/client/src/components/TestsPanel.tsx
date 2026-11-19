// The newest test run on an issue (issue #30): each signed-off requirement with its tests, failures
// first with the rows that break them, and anything that stops the tests covering the PRD. Shown
// once the test agent has run. The Verify page will show the same results among its gates.
import { useEffect, useState } from "react";
import { api, ApiError, type TestResultView, type TestsView } from "../api.ts";

// Failures first in each group, so what needs a person is at the top.
const order = (a: TestResultView, b: TestResultView) => Number(a.passed) - Number(b.passed);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function TestRow({ test }: { test: TestResultView }) {
  return (
    <li className="test-result" data-passed={test.passed}>
      <div className="row">
        <span className={`dot ${test.passed ? "ok" : "failed"}`} aria-hidden="true" />
        <span className="mono">{test.name}</span>
        <span className={test.passed ? "ok-text small" : "error small"}>
          {test.passed ? "Passed" : "Failed"}
        </span>
      </div>
      {test.detail && <p className={test.passed ? "muted small" : "small"}>{test.detail}</p>}
    </li>
  );
}

export default function TestsPanel({ issueKey, refresh }: { issueKey: string; refresh?: unknown }) {
  const [view, setView] = useState<TestsView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .tests(issueKey)
      .then((v) => {
        setView(v);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Loading the tests failed."));
  }, [issueKey, refresh]);

  if (error)
    return (
      <section className="panel tests-panel">
        <p role="alert" className="error">
          {error}
        </p>
      </section>
    );
  if (!view?.run) return null;
  return <TestResults run={view.run} coverage={view.coverage} />;
}

/** One test run's results by requirement. */
export function TestResults({ run, coverage }: Extract<TestsView, { run: object }>) {
  const failed = run.results.filter((t) => !t.passed);
  const known = new Set(coverage.requirements.map((r) => r.id));

  return (
    <section className="panel tests-panel" aria-labelledby="tests-heading">
      <div className="row gate-head">
        <h2 id="tests-heading" style={{ fontSize: 15, margin: 0 }}>
          Tests
        </h2>
        <span className={coverage.ok ? "ok-text" : "error"}>
          {failed.length === 0
            ? `${coverage.passed} of ${coverage.total} passing`
            : `${plural(failed.length, "test", "tests")} failing`}
        </span>
      </div>
      <p className="muted small">
        Run in <span className="mono">{run.target}</span>, {new Date(run.at).toLocaleString()}. Each test
        names the requirement it proves, as the PRD was signed off.
      </p>
      {coverage.uncovered.length > 0 && (
        <p role="alert" className="error">
          {coverage.uncovered.join(", ")} {coverage.uncovered.length === 1 ? "has" : "have"} no test.
        </p>
      )}
      <ul className="test-requirements">
        {coverage.requirements.map((r) => {
          const tests = run.results.filter((t) => t.requirementId === r.id).toSorted(order);
          return (
            <li key={r.id}>
              <div className="row">
                <strong className="mono">{r.id}</strong>
                <span className={r.tests === 0 || r.passing < r.tests ? "error small" : "muted small"}>
                  {r.tests === 0 ? "No test" : `${r.passing} of ${plural(r.tests, "test", "tests")} passing`}
                </span>
              </div>
              {tests.length > 0 && (
                <ul className="test-results">
                  {tests.map((t) => (
                    <TestRow key={`${t.assetName}:${t.name}`} test={t} />
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {coverage.unmapped.length > 0 && (
          <li>
            <div className="row">
              <strong>Not mapped to a signed-off requirement</strong>
            </div>
            <ul className="test-results">
              {run.results
                .filter((t) => !known.has(t.requirementId))
                .toSorted(order)
                .map((t) => (
                  <TestRow
                    key={`${t.assetName}:${t.name}`}
                    test={{
                      ...t,
                      detail: `${t.requirementId ? `Names ${t.requirementId}, which the signed-off PRD does not have.` : "Names no requirement."} ${t.detail}`,
                    }}
                  />
                ))}
            </ul>
          </li>
        )}
      </ul>
    </section>
  );
}
