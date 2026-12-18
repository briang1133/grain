// Agents and skills (M6, docs/design Catalog): what is in the analytics repo's `.grain/` folder on its
// default branch. Each agent's five parts and who does what, by lifecycle stage, and each skill's
// rules. Read only: the files change by pull request in the analytics repo.
import { useEffect, useState } from "react";
import { api, ApiError, type Catalog as CatalogData, type CatalogAgent } from "../api.ts";

const STAGES = ["Plan", "Develop", "Verify", "Review and ship", "Housekeeping"];
const PARTS = [
  ["trigger", "Trigger"],
  ["input", "Input"],
  ["action", "Action"],
  ["output", "Output"],
  ["handoff", "Handoff"],
] as const;

function AgentCard({ agent }: { agent: CatalogAgent }) {
  const d = agent.definition;
  return (
    <details className="layout-card catalog-agent" data-state={agent.state}>
      <summary className="row">
        <strong>{d?.title ?? agent.name}</strong>
        <span className="mono muted small">.grain/agents/{agent.name}.md</span>
        {agent.state === "ready" ? (
          <span className="ok-text small">
            <span className="dot ok" aria-hidden="true" /> Ready
          </span>
        ) : (
          <span className="human-text small">
            <span className="dot waiting" aria-hidden="true" />{" "}
            {agent.state === "missing" ? "Not in the analytics repo" : "Cannot be used"}
          </span>
        )}
      </summary>
      {d ? (
        <dl className="facts">
          {PARTS.map(([key, label]) => (
            <div key={key} style={{ display: "contents" }}>
              <dt>{label}</dt>
              <dd>{d[key]}</dd>
            </div>
          ))}
          {d.roles && (
            <>
              <dt>Who does what</dt>
              <dd style={{ whiteSpace: "pre-line" }}>{d.roles.replace(/^- /gm, "")}</dd>
            </>
          )}
        </dl>
      ) : (
        <p className="small">
          {agent.problems.map((p) => p.message).join(" ")}{" "}
          {agent.state === "missing" && (
            <>
              Copy <span className="mono">examples/analytics-repo/.grain/agents/{agent.name}.md</span> from
              Grain into the analytics repo's default branch.
            </>
          )}
        </p>
      )}
      {d && agent.problems.length > 0 && (
        <p className="muted small">{agent.problems.map((p) => p.message).join(" ")}</p>
      )}
    </details>
  );
}

export default function Catalog() {
  const [catalog, setCatalog] = useState<CatalogData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .catalog()
      .then(setCatalog)
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Loading the catalog failed."),
      );
  }, []);

  if (error)
    return (
      <main className="page">
        <p role="alert" className="error">
          {error}
        </p>
      </main>
    );
  if (!catalog) return <main className="page muted">Loading…</main>;
  if (catalog.state === "not_configured")
    return (
      <main className="page">
        <h1 style={{ fontSize: 20 }}>Agents and skills</h1>
        <p className="muted">The analytics repo is not connected yet. Setup shows what is missing.</p>
      </main>
    );
  if (catalog.state === "unreachable")
    return (
      <main className="page">
        <h1 style={{ fontSize: 20 }}>Agents and skills</h1>
        <p role="alert" className="error">
          Grain could not read {catalog.source}: {catalog.error}
        </p>
      </main>
    );

  const missing = catalog.agents.filter((a) => a.state !== "ready").length;
  return (
    <main className="page">
      <h1 style={{ fontSize: 20 }}>Agents and skills</h1>
      <p className="muted">
        What is in <span className="mono">.grain/</span> on <span className="mono">{catalog.source}</span>.
        Change these files by pull request in the analytics repo; agents always read them from the default
        branch.
      </p>
      {missing > 0 && (
        <p className="human-text">
          {missing} {missing === 1 ? "agent cannot" : "agents cannot"} run until{" "}
          {missing === 1 ? "its" : "their"} definition is fixed or added.
        </p>
      )}
      {STAGES.map((stage) => {
        const agents = catalog.agents.filter((a) => a.stage === stage);
        if (agents.length === 0) return null;
        return (
          <section key={stage} className="panel">
            <h2 style={{ fontSize: 15, margin: "0 0 8px" }}>{stage}</h2>
            <div className="layout-list">
              {agents.map((a) => (
                <AgentCard key={a.name} agent={a} />
              ))}
            </div>
          </section>
        );
      })}
      <section className="panel">
        <h2 style={{ fontSize: 15, margin: "0 0 8px" }}>Skills</h2>
        <p className="muted small">
          The team's standards, in <span className="mono">.grain/skills/&lt;name&gt;/SKILL.md</span>. The
          standards agent checks changed models against every rule.
        </p>
        {catalog.skills.length === 0 && <p className="muted">No skills yet.</p>}
        {catalog.skills.map((s) => (
          <details key={s.name} className="layout-card">
            <summary className="row">
              <strong>{s.title}</strong>
              <span className="mono muted small">{s.name}</span>
              <span className="muted small">
                {s.rules.length} {s.rules.length === 1 ? "rule" : "rules"}
              </span>
            </summary>
            <p className="small">{s.description}</p>
            <ul className="small">
              {s.rules.map((r) => (
                <li key={r.id}>
                  <span className="mono">{r.id}</span>: {r.title}
                </li>
              ))}
            </ul>
          </details>
        ))}
        {catalog.skillProblems.map((p) => (
          <p key={p.skill} className="human-text small">
            {p.skill}: {p.message}
          </p>
        ))}
      </section>
    </main>
  );
}
