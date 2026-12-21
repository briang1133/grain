// The audit log in plain words (issue #22). Payloads hold text people and agents wrote; it is shown
// as text, never interpreted.
import { PRD_SECTIONS } from "../documents/prd.ts";
import { TRD_SECTIONS } from "../documents/trd.ts";
import { GATE_LABELS, isGateType } from "./transitions.ts";
import { STAGE_LABELS, STAGES, KIND_LABELS, isIssueKind, type Stage } from "./index.ts";

export interface AuditEvent {
  id: number;
  actorType: "user" | "agent" | "system";
  actor: string;
  type: string;
  payload: Record<string, unknown>;
  at: string;
}

const str = (v: unknown): string =>
  typeof v === "string" ? v : v === null || v === undefined ? "" : JSON.stringify(v);
const stage = (v: unknown) =>
  typeof v === "string" && (STAGES as readonly string[]).includes(v) ? STAGE_LABELS[v as Stage] : str(v);
const gate = (v: unknown) => (isGateType(v) ? GATE_LABELS[v] : str(v));
const doc = (v: unknown) => (v === "prd" ? "PRD" : v === "trd" ? "TRD" : str(v));
/** A section key such as `businessCase` as its heading, "Business case". */
const section = (docType: unknown, key: unknown) =>
  [...(docType === "trd" ? TRD_SECTIONS : PRD_SECTIONS)].find((x) => x.key === key)?.heading ?? str(key);
const list = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const FIELD_LABELS: Record<string, string> = {
  title: "title",
  kind: "kind",
  description: "description",
  owner: "owner",
  epicId: "epic",
};

function describeChange(field: string, change: unknown): string {
  const { from, to } = (change ?? {}) as { from?: unknown; to?: unknown };
  const label = FIELD_LABELS[field] ?? field;
  if (field === "description") return "changed the description";
  if (field === "owner") return to ? `assigned it to ${str(to)}` : "unassigned it";
  if (field === "kind") return `changed the kind to ${isIssueKind(to) ? KIND_LABELS[to] : str(to)}`;
  if (field === "epicId") return to === null ? "removed it from its epic" : "moved it to another epic";
  return `changed the ${label} from "${str(from)}" to "${str(to)}"`;
}

/** What happened, as a sentence without its subject: "signed off the PRD". */
export function describeEvent(event: Pick<AuditEvent, "type" | "payload">): string {
  const p = event.payload ?? {};
  switch (event.type) {
    case "issue.created":
      return `created the issue "${str(p.title)}"`;
    case "issue.updated": {
      const changes = Object.entries((p.changes ?? {}) as Record<string, unknown>);
      return changes.length ? list(changes.map(([f, c]) => describeChange(f, c))) : "edited the issue";
    }
    case "issue.stage_changed": {
      const cleared = Array.isArray(p.cleared_gates) ? (p.cleared_gates as unknown[]).map(gate) : [];
      const moved = `moved it from ${stage(p.from)} to ${stage(p.to)}`;
      return cleared.length ? `${moved}, which cleared ${list(cleared)}` : moved;
    }
    case "document.committed":
      return `committed the ${doc(p.doc)} to ${str(p.branch)}${p.branch_created ? " (new branch)" : ""}`;
    case "document.rebased":
      return p.kept === "git"
        ? `replaced the ${doc(p.doc)} draft with the version in Git`
        : `kept their ${doc(p.doc)} draft over a change made in Git`;
    case "gate.approved":
      return p.gate === "prd_signoff" ? "signed off the PRD" : `gave ${gate(p.gate)}`;
    case "gates.cleared": {
      const gates = Array.isArray(p.gates) ? (p.gates as unknown[]).map(gate) : [];
      return `cleared ${list(gates)}`;
    }
    case "agent.revised_section":
      return `revised the ${doc(p.doc)} section "${section(p.doc, p.section)}" for ${str(p.requested_by)}`;
    case "agent.revise_failed":
      return `could not revise the ${doc(p.doc)} section "${section(p.doc, p.section)}" for ${str(p.requested_by)}`;
    case "agent.run_requested":
      return `asked the ${str(p.agent)} agent to run`;
    case "agent.run_queued":
      return `started a job for the ${str(p.agent)} agent`;
    case "agent.run_started":
      return "started work";
    case "agent.progress":
      return str(p.message);
    case "agent.run_succeeded":
      return `finished: ${str(p.summary)}`;
    case "agent.run_failed":
      return `failed: ${str(p.error)}`;
    case "agent.asked": {
      const n = Array.isArray(p.questions) ? p.questions.length : 0;
      return `asked ${n === 1 ? "a question" : `${n} questions`}`;
    }
    case "question.answered":
      return `answered "${str(p.question)}"`;
    default:
      return event.type;
  }
}

/** Extra detail worth showing under the sentence: a note, a reason, an instruction, a commit. */
export function eventDetail(event: Pick<AuditEvent, "type" | "payload">): string | null {
  const p = event.payload ?? {};
  if (event.type === "gate.approved" || event.type === "gates.cleared") return str(p.reason) || null;
  if (event.type === "agent.revised_section") return `Instruction: ${str(p.instruction)} (${str(p.model)})`;
  if (event.type === "agent.revise_failed") return `${str(p.error)} Instruction: ${str(p.instruction)}`;
  if (event.type === "agent.asked" && Array.isArray(p.questions)) {
    const recs = Array.isArray(p.recommendations) ? (p.recommendations as unknown[]) : [];
    return (p.questions as unknown[])
      .map((q, i) => (recs[i] ? `${str(q)} (recommends: ${str(recs[i])})` : str(q)))
      .join(" ");
  }
  if (event.type === "question.answered") return str(p.answer);
  if (event.type === "document.committed") return `${str(p.path)} at ${str(p.commit).slice(0, 12)}`;
  if (
    event.type === "issue.updated" &&
    p.changes &&
    typeof p.changes === "object" &&
    "description" in p.changes
  ) {
    return null;
  }
  return null;
}
