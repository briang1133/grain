// Small typed wrappers over Grain's own API.
import type { Criterion, Prd, PrdProblem, RequirementCoverage, Trd } from "@grain/core/documents";
import type { AuditEvent, IssueKind, RiskTier, Stage, StageMove } from "@grain/core/issues";
import type { ThemePreference } from "./theme.ts";

export interface Me {
  email: string;
  theme: ThemePreference;
  saved: boolean;
}

export interface Hello {
  user: string | null;
  commit: string;
  engines: string[];
  lakebase: { ok: boolean; role?: string; error?: string };
  database: { state: "pending" | "ready" | "failed"; version?: number; error?: string };
}

export type PolicyGateName = "approve_design" | "accept_evidence" | "approve_pull_request";

/** `.grain/policy.yml` as the app read it. */
export type PolicyStatus =
  | {
      ok: true;
      policy: {
        gates: Record<"high" | "medium" | "low", PolicyGateName[]>;
        approvers: Partial<Record<PolicyGateName | "prd_signoff", string[]>>;
      };
    }
  | { ok: false; reason: "not_found" | "invalid"; issues: { path: string; message: string }[] };

export type ConfigStatus =
  | { state: "not_configured"; missing: string[] }
  | {
      state: "valid";
      repo: string;
      config: {
        engine: string;
        paths?: { pipelines: string; metric_views?: string };
        analytical: {
          warehouse: string;
          environments: {
            dev: { catalog: string; schema_prefix: string };
            prod: { catalog: string; schema?: string };
          };
        };
      };
      policy: PolicyStatus;
    }
  | { state: "not_found" | "invalid"; repo: string; issues: { path: string; message: string }[] }
  | { state: "unreachable"; repo: string; error: string };

export interface Issue {
  id: number;
  key: string;
  title: string;
  kind: IssueKind;
  stage: Stage;
  riskTier: RiskTier;
  owner: string | null;
  epicId: number | null;
  epicTitle: string | null;
  description: string;
  analyticsRepo: string;
  branch: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  /** On the board list only: what an agent is doing on the issue, if one is running. */
  agentActivity?: string | null;
  /** On the board list only: the policy version its latest risk score used (M5 task 9), or null if never scored. */
  riskPolicy?: {
    path: string;
    sha: string | null;
    state: "valid" | "not_found" | "invalid";
    at: string;
  } | null;
}

export type AgentRunStatus = "requested" | "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface AgentRun {
  id: number;
  agent: string;
  status: AgentRunStatus;
  requestedBy: string;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  summary: string;
  error: string | null;
}

export interface AgentQuestion {
  id: number;
  agent: string;
  question: string;
  /** What the agent recommends, for a decision it could not make alone; null for a clarifying question. */
  recommendation: string | null;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
  settledByRunId: number | null;
  createdAt: string;
}

export type AgentRunner = { state: "starting" | "ready" } | { state: "unavailable"; reason: string };

/** One test the test agent ran (issue #30). */
export interface TestResultView {
  assetKind: string;
  assetName: string;
  name: string;
  /** Empty when the test names no requirement. */
  requirementId: string;
  passed: boolean;
  failingRows: number | null;
  detail: string;
}

/** How a test run covers the signed-off requirements, as the server computes it (TestCoverage in core). */
export interface TestCoverage {
  total: number;
  passed: number;
  requirements: { id: string; tests: number; passing: number }[];
  uncovered: string[];
  unmapped: { name: string; requirementId: string }[];
  ok: boolean;
}

/** The newest test run on an issue, and how it covers the signed-off requirements. */
export type TestsView =
  | { run: null; coverage: null }
  | {
      run: { agentRunId: number; target: string; at: string; results: TestResultView[] };
      coverage: TestCoverage;
    };

/** One model's comparison with main's version (issue #31, decision 56); mirrors DiffResult in core. */
export interface DiffResultView {
  asset: { kind: string; name: string; path: string };
  status: "compared" | "new" | "duplicate_keys" | "failed";
  keys: string[];
  baseRows: number | null;
  issueRows: number | null;
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  duplicateKeys: { base: number; issue: number };
  columns: {
    name: string;
    changed: number | null;
    baseTotal: number | null;
    issueTotal: number | null;
    on: "both" | "base" | "issue";
  }[];
  periodColumn: string | null;
  periods: { period: string; totals: { column: string; base: number | null; issue: number | null }[] }[];
  examples: { added: string[]; removed: string[]; changed: string[]; duplicate: string[] };
  detail?: string;
  /** The comparison in one plain sentence. */
  summary: string;
}

/** One metric view's comparison with main's version, measure by measure (M3); mirrors MetricViewDiff in core. */
export interface MetricViewDiffView {
  asset: { kind: string; name: string; path: string };
  status: "compared" | "new" | "failed";
  compareBy: string[];
  measures: {
    measure: string;
    status: "compared" | "new" | "removed" | "failed";
    groups: number | null;
    changed: number | null;
    baseTotal: string | null;
    issueTotal: string | null;
    rows: {
      dims: Record<string, string | null>;
      base: string | null;
      issue: string | null;
      changed: boolean;
    }[];
    detail?: string;
  }[];
  detail?: string;
  /** The comparison in one plain sentence. */
  summary: string;
}

/** The newest data diff, and why a new one cannot start (null when it can). */
/** A dashboard's change list compared with main, as the data diff recorded it (M4). */
export interface DashboardDiffView {
  asset: { kind: string; name: string; path: string };
  status: "compared" | "new" | "failed";
  changes: DashboardView["changes"];
  unmet: string[];
  detail?: string;
  summary: string;
}

export interface DiffView {
  blocked: string | null;
  run: {
    agentRunId: number;
    baseTarget: string;
    target: string;
    at: string;
    results: DiffResultView[];
    /** Metric views (M3); absent from runs recorded before them. */
    measures?: MetricViewDiffView[];
    /** Dashboards (M4); absent from runs recorded before them. */
    dashboards?: DashboardDiffView[];
  } | null;
}

/** One place where a model's code departs from a team standard (issue #32); mirrors StoredFinding in db. */
export interface FindingView {
  id: number;
  assetKind: string;
  assetName: string;
  path: string;
  line: number | null;
  /** `<skill>/<rule-id>`. */
  rule: string;
  quote: string;
  message: string;
  fix: string;
  /** What the fix agent did with it (decision 62), or null while it is open. */
  handled: {
    outcome: "applied" | "skipped";
    commitSha: string | null;
    detail: string;
    agentRunId: number;
  } | null;
}

/** The newest successful standards check, and why a new check or the fix agent cannot start (null when it can). */
export interface StandardsView {
  blocked: string | null;
  fixBlocked: string | null;
  run: { agentRunId: number; gate: string; at: string; findings: FindingView[] } | null;
}

/** The pull request Grain opened for an issue (issue #34). */
export interface IssuePullRequest {
  number: number;
  url: string;
  head: string;
  base: string;
  openedBy: string;
  evidenceCommit: string;
  publishedBy: string;
  createdAt: string;
  updatedAt: string;
}

/** A dashboard the TRD specifies: what the issue branch changes in it, and its dev dashboard (M4). */
export interface DashboardView {
  name: string;
  title: string;
  path: string;
  onBranch: boolean;
  onMain: boolean;
  changes: {
    change: "added" | "removed" | "changed";
    what: "page" | "dataset" | "widget" | "filter";
    key: string;
    name: string;
    text: string;
  }[];
  unmet: string[];
  problems: string[];
  dev: { id: string; name: string; url: string | null } | null;
  /** What the dev dashboard, as edited in the workspace, changes compared with the branch. */
  edited: DashboardView["changes"];
}

export interface DashboardsView {
  dashboards: DashboardView[];
  warning: string | null;
}

/** An issue's risk score (M5): the tier, why, and the gates the policy asked for at that tier. */
export interface RiskScoreView {
  id: number;
  tier: "low" | "medium" | "high";
  previousTier: "low" | "medium" | "high" | null;
  gates: PolicyGateName[];
  reasons: string[];
  policy: { path: string; sha: string | null; state: "valid" | "not_found" | "invalid" };
  trigger: "trd_committed" | "built" | "asked";
  /** The facts the tier came from; `readers` arrived with M5 task 8. */
  facts?: { readers?: { kind: "model" | "metric_view" | "dashboard"; name: string; via: string[] }[] };
  actorType: "user" | "agent" | "system";
  scoredBy: string;
  at: string;
}

/** What Grain does next on an issue when the policy lets it move work on by itself (decision 88). */
export type AdvanceStep =
  | { do: "move"; to: Stage }
  | { do: "run"; agent: string }
  | { do: "commit_trd" }
  | { do: "score" }
  | { do: "give_design" }
  | { do: "publish" }
  | { wait: string };

export interface AdvanceView {
  on: boolean;
  step: AdvanceStep;
}

export interface RiskView {
  tier: "low" | "medium" | "high";
  score: RiskScoreView | null;
}

/** The prod deployment of the issue's merged pull request (decision 69). */
export interface DeploymentView {
  pullRequest: { number: number; url: string } | null;
  merged: boolean | null;
  deployment: {
    pullRequest: number;
    mergeCommit: string;
    mergedBy: string;
    mergedAt: string;
    status: "waiting" | "running" | "succeeded" | "failed";
    conclusion: string | null;
    url: string | null;
    updatedAt: string;
  } | null;
  /** The deploy workflow job's name, as its check run shows it. */
  check: string;
  warning: string | null;
}

/** The evidence pack as it would be published now, and the pull request so far. */
export interface EvidenceView {
  /** Why there is no evidence to publish yet, or null when there is. */
  blocked: string | null;
  acceptance: { required: boolean; accepted: boolean };
  runs: { build: number; test: number; diff: number } | null;
  markdown: string | null;
  pullRequest: IssuePullRequest | null;
}

/** One agent in the catalog (M6): its definition from the analytics repo, or why it cannot run. */
export interface CatalogAgent {
  name: string;
  stage: string;
  state: "ready" | "missing" | "invalid";
  definition: {
    name: string;
    title: string;
    trigger: string;
    input: string;
    action: string;
    output: string;
    handoff: string;
    roles: string | null;
  } | null;
  problems: { at: string; message: string }[];
}

export type Catalog =
  | { state: "not_configured" }
  | { state: "unreachable"; source: string; error: string }
  | {
      state: "loaded";
      source: string;
      agents: CatalogAgent[];
      skills: { name: string; title: string; description: string; rules: { id: string; title: string }[] }[];
      skillProblems: { skill: string; message: string }[];
    };

/** What the Verify page's SQL box returns (decision 65). */
export interface SqlResult {
  target: "dev" | "prod";
  /** The catalog and schema the query ran in. */
  location: string;
  columns: string[];
  rows: (string | null)[][];
  /** More rows came back than are shown. */
  truncated: boolean;
  ms: number;
}

export interface Epic {
  id: number;
  title: string;
}

export interface NewIssue {
  title: string;
  kind: IssueKind;
  description?: string;
  owner?: string | null;
  epicId?: number | null;
}

export type IssueChanges = Partial<NewIssue>;

export interface DocumentView {
  path: string;
  source: "draft" | "git" | "new";
  markdown: string;
  problems: PrdProblem[];
  draft: { version: number; updatedBy: string; updatedAt: string } | null;
  baseBlobSha: string | null;
  commit: {
    branch: string;
    uncommitted: boolean;
    lastCommit: { sha: string; by: string; at: string } | null;
  };
}

export type DocType = "prd" | "trd";

export interface GateRecord {
  gate: string;
  decision: "approved" | "cleared";
  actorType: "user" | "system";
  decidedBy: string;
  reason: string;
  at: string;
}

export interface GateView {
  gate: "prd_signoff" | "approve_design" | "accept_evidence" | "approve_pull_request";
  label: string;
  required: boolean;
  /** The groups the policy lets give this gate, or null when anyone signed in may. */
  approvers: string[] | null;
  state: "approved" | "cleared" | "none";
  current: GateRecord | null;
  blockers: string[];
  changedSince: string[];
}

export interface Gates {
  gates: GateView[];
  history: GateRecord[];
}

export interface Coverage {
  signedOff: { by: string; at: string } | null;
  requirements: RequirementCoverage[];
}

export interface PrdView extends DocumentView {
  prd: Prd;
}

export interface TrdView extends DocumentView {
  trd: Trd;
  prdRequirements: Criterion[];
}

export interface Moves {
  version: number;
  stage: Stage;
  moves: StageMove[];
}

/** An API error. `field` names the bad input; `issue` is the current issue after a conflict. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly field?: string,
    readonly issue?: Issue,
    readonly current?: unknown,
    /** After a refused commit: the document as it now is in Git. */
    readonly git?: { markdown: string } | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    field?: string;
    issue?: Issue;
    current?: unknown;
    git?: { markdown: string } | null;
  };
  if (!res.ok)
    throw new ApiError(
      res.status,
      data.error ?? `${path}: HTTP ${res.status}`,
      data.field,
      data.issue,
      data.current,
      data.git,
    );
  return data as T;
}

const getJson = <T>(path: string) => send<T>("GET", path);

export const api = {
  me: () => getJson<Me>("/api/me"),
  hello: () => getJson<Hello>("/api/hello"),
  config: () => getJson<ConfigStatus>("/api/config"),
  issues: async () => (await getJson<{ issues: Issue[] }>("/api/issues")).issues,
  issue: (key: string) => getJson<Issue>(`/api/issues/${encodeURIComponent(key)}`),
  createIssue: (input: NewIssue) => send<Issue>("POST", "/api/issues", input),
  updateIssue: (key: string, version: number, changes: IssueChanges) =>
    send<Issue>("PATCH", `/api/issues/${encodeURIComponent(key)}`, { version, ...changes }),
  moves: (key: string) => getJson<Moves>(`/api/issues/${encodeURIComponent(key)}/moves`),
  moveIssue: (key: string, version: number, to: Stage) =>
    send<Issue>("POST", `/api/issues/${encodeURIComponent(key)}/stage`, { version, to }),
  prd: (key: string) => getJson<PrdView>(`/api/issues/${encodeURIComponent(key)}/prd`),
  savePrd: (key: string, version: number, prd: Prd, base: string | null) =>
    send<PrdView>("PUT", `/api/issues/${encodeURIComponent(key)}/prd`, { version, prd, base }),
  commitDocument: <V>(type: DocType, key: string, version: number) =>
    send<V & { commitUrl?: string }>("POST", `/api/issues/${encodeURIComponent(key)}/${type}/commit`, {
      version,
    }),
  events: (key: string, options: { before?: number; who?: "people" | "agents" } = {}) => {
    const q = new URLSearchParams();
    if (options.before) q.set("before", String(options.before));
    if (options.who) q.set("who", options.who);
    const qs = q.toString();
    return getJson<{ events: AuditEvent[]; more: boolean }>(
      `/api/issues/${encodeURIComponent(key)}/events${qs ? `?${qs}` : ""}`,
    );
  },
  gates: (key: string) => getJson<Gates>(`/api/issues/${encodeURIComponent(key)}/gates`),
  approveGate: (key: string, gate: string, reason: string) =>
    send<Gates>("POST", `/api/issues/${encodeURIComponent(key)}/gates/${gate}/approve`, { reason }),
  withdrawGate: (key: string, gate: string, reason: string) =>
    send<Gates>("POST", `/api/issues/${encodeURIComponent(key)}/gates/${gate}/withdraw`, { reason }),
  coverage: (key: string) => getJson<Coverage>(`/api/issues/${encodeURIComponent(key)}/coverage`),
  reviseSection: (type: DocType, key: string, section: string, instruction: string, text: string) =>
    send<{ section: string; text: string; model: string }>(
      "POST",
      `/api/issues/${encodeURIComponent(key)}/${type}/revise`,
      { section, instruction, text },
    ),
  rebaseDocument: <V>(type: DocType, key: string, version: number, keep: "git" | "mine") =>
    send<V>("POST", `/api/issues/${encodeURIComponent(key)}/${type}/rebase`, { version, keep }),
  trd: (key: string) => getJson<TrdView>(`/api/issues/${encodeURIComponent(key)}/trd`),
  saveTrd: (key: string, version: number, trd: Trd, base: string | null) =>
    send<TrdView>("PUT", `/api/issues/${encodeURIComponent(key)}/trd`, { version, trd, base }),
  agentRuns: (key: string) =>
    getJson<{ runner: AgentRunner; runs: AgentRun[] }>(`/api/issues/${encodeURIComponent(key)}/agents`),
  startAgent: (key: string, agent: string) =>
    send<AgentRun>("POST", `/api/issues/${encodeURIComponent(key)}/agents/${agent}/runs`),
  setupChecks: () =>
    getJson<{
      checks: { label: string; ok: boolean; detail: string }[];
      runner: { ok: boolean; detail: string };
    }>("/api/setup/checks"),
  proposeStarter: (answers: Record<string, string>) =>
    send<{ pullRequest: { number: number; url: string }; files: number }>(
      "POST",
      "/api/setup/starter",
      answers,
    ),
  catalog: () => getJson<Catalog>("/api/catalog"),
  sql: (key: string, target: "dev" | "prod", statement: string) =>
    send<SqlResult>("POST", `/api/issues/${encodeURIComponent(key)}/sql`, { target, statement }),
  advance: (key: string) => getJson<AdvanceView>(`/api/issues/${encodeURIComponent(key)}/advance`),
  risk: (key: string) => getJson<RiskView>(`/api/issues/${encodeURIComponent(key)}/risk`),
  scoreRisk: (key: string) => send<RiskView>("POST", `/api/issues/${encodeURIComponent(key)}/risk`),
  deployment: (key: string) => getJson<DeploymentView>(`/api/issues/${encodeURIComponent(key)}/deployment`),
  dashboards: (key: string) => getJson<DashboardsView>(`/api/issues/${encodeURIComponent(key)}/dashboards`),
  pullDashboard: (key: string, name: string) =>
    send<{ commit: string; url: string; changes: DashboardView["changes"] }>(
      "POST",
      `/api/issues/${encodeURIComponent(key)}/dashboards/${encodeURIComponent(name)}/pull`,
    ),
  evidence: (key: string) => getJson<EvidenceView>(`/api/issues/${encodeURIComponent(key)}/evidence`),
  publishEvidence: (key: string) =>
    send<{ pullRequest: IssuePullRequest; opened: boolean; path: string; commit: string | null }>(
      "POST",
      `/api/issues/${encodeURIComponent(key)}/evidence/publish`,
    ),
  diff: (key: string) => getJson<DiffView>(`/api/issues/${encodeURIComponent(key)}/diff`),
  tests: (key: string) => getJson<TestsView>(`/api/issues/${encodeURIComponent(key)}/tests`),
  standards: (key: string) => getJson<StandardsView>(`/api/issues/${encodeURIComponent(key)}/standards`),
  /** The newest sensitive data scan (M5 task 7), in the same shape as the standards check. */
  sensitiveData: (key: string) =>
    getJson<StandardsView>(`/api/issues/${encodeURIComponent(key)}/sensitive-data`),
  questions: async (key: string) =>
    (await getJson<{ questions: AgentQuestion[] }>(`/api/issues/${encodeURIComponent(key)}/questions`))
      .questions,
  answerQuestion: (key: string, id: number, answer: string) =>
    send<AgentQuestion>("PUT", `/api/issues/${encodeURIComponent(key)}/questions/${id}`, { answer }),
  epics: async () => (await getJson<{ epics: Epic[] }>("/api/epics")).epics,
  createEpic: (title: string) => send<Epic>("POST", "/api/epics", { title }),
  async saveTheme(theme: ThemePreference): Promise<Me> {
    const res = await fetch("/api/me/theme", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme }),
    });
    if (!res.ok) throw new Error(`Saving the theme failed: HTTP ${res.status}`);
    return (await res.json()) as Me;
  },
};
