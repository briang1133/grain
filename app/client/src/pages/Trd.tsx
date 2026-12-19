// The TRD screen (issue #17): acceptance criteria carried from the PRD by ID, then the design.
import {
  carryCriteria,
  renderTrd,
  TRD_PROSE_HINTS,
  TRD_SECTIONS,
  type Trd as TrdData,
} from "@grain/core/documents";
import { devSchemaFor } from "@grain/core/environments";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router";
import DesignAgentPanel from "../components/DesignAgentPanel.tsx";
import { ProposedChanges, type LayoutTargets } from "../components/ModelLayouts.tsx";
import GatesPanel from "../components/GatesPanel.tsx";
import { api, type ConfigStatus, type TrdView } from "../api.ts";
import {
  DocumentPage,
  CoveragePanel,
  DraftBar,
  ExtraSections,
  LoadFailed,
  ProblemsPanel,
  ProseSection,
  useDraftDocument,
} from "../components/DocumentEditor.tsx";

export default function Trd() {
  const { key = "" } = useParams();
  const state = useDraftDocument<TrdView, TrdData>({
    type: "trd",
    key,
    load: api.trd,
    store: api.saveTrd,
    pick: (v) => v.trd,
    render: renderTrd,
  });
  const { issue, view, doc: trd, setDoc: setTrd, problemsAt, reload } = state;
  const onDrafted = useCallback(() => void reload(), [reload]);
  const [config, setConfig] = useState<ConfigStatus | null>(null);
  useEffect(() => {
    api
      .config()
      .then(setConfig)
      .catch(() => setConfig(null));
  }, []);

  if (state.error && !view) return <LoadFailed error={state.error} />;
  if (!issue || !view || !trd) return <main className="page muted">Loading…</main>;

  const env = config?.state === "valid" ? config.config.analytical.environments : null;
  const dev = env ? devSchemaFor(env as never, issue.key) : null;
  const targets: LayoutTargets = {
    prod: env ? (env.prod.schema ? `${env.prod.catalog}.${env.prod.schema}` : env.prod.catalog) : null,
    dev: dev ? `${dev.catalog}.${dev.schema}` : null,
  };
  const pipelinesDir =
    config?.state === "valid" ? (config.config.paths?.pipelines ?? "pipelines") : "pipelines";
  const metricViewsDir =
    config?.state === "valid" ? (config.config.paths?.metric_views ?? "metric_views") : "metric_views";
  const prose = (k: "changes", value: string, onChange: (v: string) => void) => (
    <ProseSection
      key={k}
      id={k}
      heading="Proposed changes"
      hint={TRD_PROSE_HINTS[k]}
      value={value}
      onRevise={(instruction, text) => state.revise(k, instruction, text)}
      onChange={onChange}
    />
  );

  const carried = carryCriteria(view.prdRequirements.map((r) => ({ ...r, notes: "" })));
  const inSync = JSON.stringify(carried) === JSON.stringify(trd.criteria);

  return (
    <DocumentPage
      issue={issue}
      label="TRD"
      side={
        <>
          <DesignAgentPanel
            issueKey={issue.key}
            blocked={state.dirty || state.saving ? "Wait for your changes to save." : null}
            onDrafted={onDrafted}
            refresh={view.draft ? `${view.draft.version}:${view.commit.lastCommit?.sha}` : view.source}
          />
          <ProblemsPanel
            view={view}
            gate="design approval"
            ready="Every section is filled in and the criteria match the PRD."
          />
          <GatesPanel
            issueKey={issue.key}
            only={["approve_design"]}
            refresh={view.draft ? `${view.draft.version}:${view.commit.lastCommit?.sha}` : view.source}
          />
          <CoveragePanel issueKey={issue.key} version={view.draft?.version} showTrdLink={false} />
        </>
      }
    >
      <DraftBar state={state} name="TRD" />
      {TRD_SECTIONS.map(({ key: k, heading }) =>
        k === "criteria" ? (
          <section key={k} className="doc-section" aria-labelledby="sec-criteria">
            <h2 id="sec-criteria">{heading}</h2>
            <p className="muted small">
              Carried from the PRD by ID. Change them in the PRD, then carry them again.
            </p>
            {trd.criteria.length > 0 ? (
              <ul className="criteria">
                {trd.criteria.map((c) => (
                  <li key={c.id}>
                    <span className="req-id mono">{c.id}</span>
                    <div>
                      <div>{c.text}</div>
                      {c.acceptance && <div className="small muted">Accepted when: {c.acceptance}</div>}
                      {problemsAt.get(c.id)?.map((m) => (
                        <p key={m} className="small problem">
                          {m}
                        </p>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">None carried yet.</p>
            )}
            {view.prdRequirements.length === 0 ? (
              <p className="small muted">The PRD has no requirements yet.</p>
            ) : (
              <button
                type="button"
                className="button"
                disabled={inSync}
                onClick={() => setTrd({ ...trd, criteria: carried })}
              >
                {inSync
                  ? "Matches the PRD"
                  : trd.criteria.length === 0
                    ? "Carry from the PRD"
                    : "Carry again from the PRD"}
              </button>
            )}
          </section>
        ) : k === "changes" ? (
          <section key={k} className="doc-section-group">
            <ProposedChanges
              value={trd.changes}
              onChange={(changes) => setTrd({ ...trd, changes })}
              prose={(text, onText) => prose("changes", text, onText)}
              targets={targets}
              requirementIds={view.prdRequirements.map((r) => r.id)}
              pipelinesDir={pipelinesDir}
              metricViewsDir={metricViewsDir}
            />
          </section>
        ) : (
          <ProseSection
            key={k}
            id={k}
            heading={heading}
            hint={TRD_PROSE_HINTS[k]}
            value={trd[k]}
            onRevise={(instruction, text) => state.revise(k, instruction, text)}
            onChange={(value) => setTrd({ ...trd, [k]: value })}
          />
        ),
      )}
      <ExtraSections name="TRD" extra={trd.extra} onChange={(extra) => setTrd({ ...trd, extra })} />
    </DocumentPage>
  );
}
