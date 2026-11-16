// The PRD screen (issue #16): edit each section in place; drafts save themselves to Lakebase and
// are committed to the issue's branch on request (issue #18).
import {
  nextRequirementId,
  PRD_PROSE_HINTS,
  PRD_SECTIONS,
  renderPrd,
  type Prd as PrdData,
  type Requirement,
} from "@grain/core/documents";
import { useCallback, useState } from "react";
import { useParams } from "react-router";
import GatesPanel from "../components/GatesPanel.tsx";
import RequirementsAgentPanel from "../components/RequirementsAgentPanel.tsx";
import { api, type PrdView } from "../api.ts";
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

export default function Prd() {
  const { key = "" } = useParams();
  // IDs ever shown in this session, so a removed requirement's ID is not handed out again.
  const [seenIds, setSeenIds] = useState<string[]>([]);
  const state = useDraftDocument<PrdView, PrdData>({
    type: "prd",
    key,
    load: api.prd,
    store: api.savePrd,
    pick: (v) => v.prd,
    render: renderPrd,
    onLoaded: (v) => setSeenIds(v.prd.requirements.map((r) => r.id)),
  });
  const { issue, view, doc: prd, setDoc: setPrd, problemsAt, reload } = state;
  const onDrafted = useCallback(() => void reload(), [reload]);

  if (state.error && !view) return <LoadFailed error={state.error} />;
  if (!issue || !view || !prd) return <main className="page muted">Loading…</main>;

  const setRequirement = (index: number, patch: Partial<Requirement>) =>
    setPrd({ ...prd, requirements: prd.requirements.map((r, i) => (i === index ? { ...r, ...patch } : r)) });
  const addRequirement = () => {
    const id = nextRequirementId([...prd.requirements, ...seenIds.map((s) => ({ id: s }))]);
    setSeenIds([...seenIds, id]);
    setPrd({ ...prd, requirements: [...prd.requirements, { id, text: "", acceptance: "", notes: "" }] });
  };

  return (
    <DocumentPage
      issue={issue}
      label="PRD"
      side={
        <>
          <RequirementsAgentPanel
            issueKey={issue.key}
            blocked={state.dirty || state.saving ? "Wait for your changes to save." : null}
            onDrafted={onDrafted}
          />
          <ProblemsPanel
            view={view}
            gate="sign-off"
            ready="Every section is filled in and every requirement has an acceptance check."
          />
          <GatesPanel
            issueKey={issue.key}
            only={["prd_signoff"]}
            refresh={view.draft ? `${view.draft.version}:${view.commit.lastCommit?.sha}` : view.source}
          />
          <CoveragePanel issueKey={issue.key} version={view.draft?.version} showTrdLink={true} />
        </>
      }
    >
      <DraftBar state={state} name="PRD" />
      {PRD_SECTIONS.map(({ key: k, heading }) =>
        k === "requirements" ? (
          <section key={k} className="doc-section" aria-labelledby="sec-requirements">
            <h2 id="sec-requirements">{heading}</h2>
            <p className="muted small">
              Each requirement has an ID. The TRD must cover every ID, and every test points back to one. IDs
              are never reused.
            </p>
            <ol className="requirements">
              {prd.requirements.map((r, i) => (
                <li key={r.id} className="requirement">
                  <span className="req-id mono">{r.id}</span>
                  <div className="req-fields">
                    <label className="sr-only" htmlFor={`req-${r.id}-text`}>
                      {r.id} requirement
                    </label>
                    <input
                      id={`req-${r.id}-text`}
                      className="field"
                      placeholder="What must be true"
                      value={r.text}
                      maxLength={1000}
                      onChange={(e) => setRequirement(i, { text: e.target.value })}
                    />
                    <label className="small muted" htmlFor={`req-${r.id}-acceptance`}>
                      Accepted when
                    </label>
                    <input
                      id={`req-${r.id}-acceptance`}
                      className="field"
                      placeholder="How a person or a test can tell it is met"
                      value={r.acceptance}
                      maxLength={2000}
                      onChange={(e) => setRequirement(i, { acceptance: e.target.value })}
                    />
                    {r.notes && <p className="small muted notes">{r.notes}</p>}
                    {problemsAt.get(r.id)?.map((m) => (
                      <p key={m} className="small problem">
                        {m}
                      </p>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="button"
                    aria-label={`Remove ${r.id}`}
                    onClick={() =>
                      setPrd({ ...prd, requirements: prd.requirements.filter((_, j) => j !== i) })
                    }
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ol>
            <button type="button" className="button" onClick={addRequirement}>
              Add requirement
            </button>
          </section>
        ) : (
          <ProseSection
            key={k}
            id={k}
            heading={heading}
            hint={PRD_PROSE_HINTS[k]}
            value={prd[k]}
            onRevise={(instruction, text) => state.revise(k, instruction, text)}
            onChange={(value) => setPrd({ ...prd, [k]: value })}
          />
        ),
      )}
      <ExtraSections name="PRD" extra={prd.extra} onChange={(extra) => setPrd({ ...prd, extra })} />
    </DocumentPage>
  );
}
