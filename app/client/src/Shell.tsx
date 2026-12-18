import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router";
import { api, type ConfigStatus, type Me } from "./api.ts";
import { useTheme } from "./useTheme.ts";

export default function Shell() {
  const [me, setMe] = useState<Me | null>(null);
  // null while the analytics repo's config is being read; "failed" if the app could not answer.
  const [config, setConfig] = useState<ConfigStatus | "failed" | null>(null);
  const { resolved, toggle, error } = useTheme(me?.theme);

  useEffect(() => {
    api
      .me()
      .then(setMe)
      .catch(() => setMe(null));
    api
      .config()
      .then(setConfig)
      .catch(() => setConfig("failed"));
  }, []);

  const status = config === null || config === "failed" ? null : config;
  const repoOk = status?.state === "valid";
  const repo = status && "repo" in status ? status.repo : null;
  const environments = status?.state === "valid" ? status.config.analytical.environments : null;
  // Say "checking" while the config is read, rather than flash "not configured".
  const repoText =
    config === null
      ? "checking…"
      : config === "failed"
        ? "status unavailable"
        : status?.state === "not_configured"
          ? "not configured"
          : (repo ?? "not configured");

  return (
    <>
      <header className="shell-header">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </div>
          <div style={{ fontWeight: 600, fontSize: 15 }}>Grain</div>
          {repo && <div className="muted">{repo.split("/")[1]}</div>}
        </div>
        <nav className="shell-nav" aria-label="Views">
          <NavLink to="/" end>
            Board
          </NavLink>
          <NavLink to="/agents">Agents</NavLink>
          <NavLink to="/setup">Setup</NavLink>
        </nav>
        <div className="shell-status">
          <div className="chip">
            <span className={`dot ${repoOk ? "ok" : config === null ? "" : "waiting"}`} aria-hidden="true" />
            <span className="mono">github: {repoText}</span>
            <span className="sr-only">
              {repoOk ? "connected" : config === null ? "checking" : "needs attention"}
            </span>
          </div>
          {environments && (
            <div className="chip">
              <span className="dot ok" aria-hidden="true" />
              <span className="mono">
                databricks: {environments.dev.catalog}
                {environments.prod.schema
                  ? `, ${environments.prod.catalog}.${environments.prod.schema}`
                  : `, ${environments.prod.catalog}`}
              </span>
            </div>
          )}
          {me && <span className="muted">{me.email}</span>}
          <button
            type="button"
            className="theme-toggle"
            onClick={toggle}
            aria-label="Switch between light and dark mode"
          >
            {resolved === "dark" ? "Light mode" : "Dark mode"}
          </button>
          {error && (
            <span role="status" className="muted">
              {error}
            </span>
          )}
        </div>
      </header>
      <Outlet />
    </>
  );
}
