import { useEffect, useState } from "react";
import {
  api,
  type ConfigStatus,
  type Hello,
  type Me,
  type PolicyGateName,
  type PolicyStatus,
} from "../api.ts";
import StarterForm from "../components/StarterForm.tsx";

type Row = { label: string; ok: boolean; detail: string };

export default function Setup() {
  const [me, setMe] = useState<Me | null>(null);
  const [hello, setHello] = useState<Hello | null>(null);
  const [config, setConfig] = useState<ConfigStatus | null>(null);
  const [checks, setChecks] = useState<Row[] | null>(null);

  useEffect(() => {
    api
      .me()
      .then(setMe)
      .catch(() => setMe(null));
    api
      .hello()
      .then(setHello)
      .catch(() => setHello(null));
    api
      .config()
      .then(setConfig)
      .catch(() => setConfig(null));
    // The workspace checks call Databricks, so they arrive after the rest.
    api
      .setupChecks()
      .then((r) => setChecks([{ label: "Agent runner", ...r.runner }, ...r.checks]))
      .catch(() => setChecks([]));
  }, []);

  const rows: Row[] = [
    { label: "Signed in", ok: Boolean(me), detail: me ? me.email : "Not signed in through the workspace" },
    {
      label: "App database",
      ok: hello?.database.state === "ready",
      detail:
        hello?.database.state === "ready"
          ? `Lakebase, schema version ${hello.database.version}`
          : hello?.database.state === "failed"
            ? `Migration failed: ${hello.database.error}`
            : "Checking…",
    },
    {
      label: "Analytics repo",
      ok: config?.state === "valid",
      detail: !config
        ? "Checking…"
        : config.state === "valid"
          ? `${config.repo}: .grain/grain.yml is valid`
          : config.state === "not_configured"
            ? `Not configured: set ${config.missing.join(", ")}`
            : config.state === "unreachable"
              ? `${config.repo}: ${config.error}`
              : `${config.repo}: ${config.issues.map((i) => (i.path ? `${i.path} ${i.message}` : i.message)).join("; ")}`,
    },
    {
      label: "Environments",
      ok: config?.state === "valid",
      detail:
        config?.state === "valid"
          ? `dev ${config.config.analytical.environments.dev.catalog}.${config.config.analytical.environments.dev.schema_prefix}_<issue>, prod ${config.config.analytical.environments.prod.catalog}${config.config.analytical.environments.prod.schema ? `.${config.config.analytical.environments.prod.schema}` : ""}`
          : "From .grain/grain.yml",
    },
    {
      label: "Risk policy",
      ok: config?.state === "valid" && config.policy.ok,
      detail: config?.state === "valid" ? policyDetail(config.policy) : "From .grain/policy.yml",
    },
    {
      label: "Engine",
      ok: Boolean(hello),
      detail: hello ? hello.engines.join(", ") : "Checking…",
    },
    ...(checks ?? [{ label: "Workspace", ok: false, detail: "Checking the warehouse, catalogs and model…" }]),
  ];

  return (
    <main className="page">
      <h1 style={{ fontSize: 20 }}>Setup</h1>
      <div className="panel">
        <ul className="connections">
          {rows.map((row) => (
            <li key={row.label}>
              <span className="chip">
                <span className={`dot ${row.ok ? "ok" : "waiting"}`} aria-hidden="true" />
                {row.label}
              </span>
              <span>
                <strong>{row.ok ? "Connected" : "Needs attention"}.</strong>{" "}
                <span className="mono">{row.detail}</span>
              </span>
            </li>
          ))}
        </ul>
        {hello && <p className="muted mono">Commit {hello.commit.slice(0, 12)}</p>}
      </div>
      {config?.state === "not_found" && <StarterForm repo={config.repo} />}
    </main>
  );
}

const GATE_WORDS: Record<PolicyGateName, string> = {
  approve_design: "design approval",
  accept_evidence: "evidence acceptance",
  approve_pull_request: "pull request approval",
};

/** One line on the policy: the gates each tier asks for, or why every issue is treated as high risk. */
function policyDetail(policy: PolicyStatus): string {
  if (!policy.ok) {
    const why =
      policy.reason === "not_found"
        ? "not found"
        : policy.issues.map((i) => (i.path ? `${i.path} ${i.message}` : i.message)).join("; ");
    return `.grain/policy.yml ${policy.reason === "not_found" ? "is" : "has problems:"} ${why}. Until it is fixed, every issue is treated as high risk and needs every gate.`;
  }
  const tiers = (["high", "medium", "low"] as const).map((tier) => {
    const gates = policy.policy.gates[tier];
    return `${tier}: ${gates.length > 0 ? gates.map((g) => GATE_WORDS[g]).join(", ") : "no gates"}`;
  });
  return `.grain/policy.yml is valid. ${tiers.join("; ")}.`;
}
