// First-run setup (decision 67): the analytics repo has no .grain/grain.yml yet, so Grain offers to
// propose its starter .grain/ folder by pull request, with grain.yml written from these answers.
import { Fragment, useState } from "react";
import { api, ApiError } from "../api.ts";

const FIELDS = [
  [
    "warehouse",
    "SQL warehouse",
    "Its name or id. Agents run tests and the data diff on it.",
    "Serverless Starter Warehouse",
  ],
  [
    "devCatalog",
    "Dev catalog",
    "Agents build each issue in their own schema here: grain_dev_<issue>.",
    "workspace",
  ],
  [
    "prodCatalog",
    "Prod catalog",
    "Where the team's production tables are. Agents can only read it.",
    "workspace",
  ],
  [
    "prodSchema",
    "Prod schema",
    "Required when dev and prod share a catalog. Leave empty if prod spans the catalog.",
    "",
  ],
  [
    "defaultBranch",
    "Default branch",
    "The analytics repo's main branch. The pull request goes into it.",
    "main",
  ],
  ["secretScope", "Secret scope", "The Databricks secret scope from the install guide, step 3.", "grain"],
  [
    "githubAppKey",
    "GitHub App key secret",
    "The name of the secret in that scope that holds the GitHub App key.",
    "github-app-private-key",
  ],
] as const;

export default function StarterForm({ repo }: { repo: string }) {
  const [answers, setAnswers] = useState<Record<string, string>>(
    Object.fromEntries(FIELDS.map(([key, , , value]) => [key, value])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [done, setDone] = useState<{ number: number; url: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      setDone((await api.proposeStarter(answers)).pullRequest);
      setError(null);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? { message: err.message, field: err.field }
          : { message: "That did not work." },
      );
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <section className="panel">
        <h2 style={{ fontSize: 15, margin: 0 }}>Starter folder proposed</h2>
        <p>
          Grain opened{" "}
          <a href={done.url} target="_blank" rel="noreferrer">
            pull request #{done.number}
          </a>{" "}
          on <span className="mono">{repo}</span>. <span className="human-text">Review and merge it</span>,
          then reload this page: Grain reads <span className="mono">.grain/</span> from the default branch.
        </p>
      </section>
    );

  return (
    <form className="panel" onSubmit={(e) => void submit(e)}>
      <h2 style={{ fontSize: 15, margin: 0 }}>Add Grain to the analytics repo</h2>
      <p className="muted small">
        <span className="mono">{repo}</span> has no <span className="mono">.grain/grain.yml</span> yet. Grain
        can propose its starter <span className="mono">.grain/</span> folder by pull request: a config written
        from these answers, a definition for every agent, starter skills and a policy. Nothing changes until a
        person merges it.
      </p>
      <div className="form-grid">
        {FIELDS.map(([key, label, help]) => (
          <Fragment key={key}>
            <label htmlFor={`starter-${key}`}>{label}</label>
            <div>
              <input
                id={`starter-${key}`}
                className="field mono"
                style={{ width: "100%" }}
                value={answers[key]}
                aria-invalid={error?.field === key}
                onChange={(e) => setAnswers({ ...answers, [key]: e.target.value })}
              />
              <p className="help muted">{help}</p>
            </div>
          </Fragment>
        ))}
      </div>
      {error && (
        <p role="alert" className="error">
          {error.message}
        </p>
      )}
      <div className="row actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Opening…" : "Open a pull request"}
        </button>
      </div>
    </form>
  );
}
