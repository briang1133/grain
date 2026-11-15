// Issues and epics (issue #13). Every change writes its audit event in the same SQL statement,
// so a change and its record of who made it cannot be separated.
import { isIssueKind, issueKey, type IssueKind, type RiskTier, type Stage } from "@grain/core/issues";
import type { SqlClient } from "./runner.ts";

export interface Epic {
  id: number;
  title: string;
  createdBy: string;
  createdAt: string;
}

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
}

/** A request that names bad input. The message is safe to show to the person who sent it. */
export class InputError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(`${field}: ${message}`);
    this.name = "InputError";
  }
}

export interface NewIssue {
  title: string;
  kind: IssueKind;
  description?: string;
  owner?: string | null;
  epicId?: number | null;
}

/** The fields a person may edit. Stage moves through transitions; risk is computed. */
export type IssueChanges = Partial<Pick<NewIssue, "title" | "kind" | "description" | "owner" | "epicId">>;

const EMAIL = /^[^\s@]+@[^\s@]+$/;

const actorEmail = (actor: string) => {
  if (!EMAIL.test(actor) || actor.length > 320)
    throw new Error("A signed-in workspace identity is required.");
  return actor;
};

function title(value: unknown, max: number): string {
  if (typeof value !== "string") throw new InputError("title", "is required");
  const text = value.trim();
  if (text.length < 1) throw new InputError("title", "is required");
  if (text.length > max) throw new InputError("title", `must be at most ${max} characters`);
  return text;
}

function owner(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !EMAIL.test(value.trim()) || value.length > 320) {
    throw new InputError("owner", "must be a workspace user's email address");
  }
  return value.trim().toLowerCase();
}

function description(value: unknown): string {
  if (typeof value !== "string") throw new InputError("description", "must be text");
  if (value.length > 20_000) throw new InputError("description", "must be at most 20000 characters");
  return value;
}

function epicId(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new InputError("epicId", "must be an epic id or null");
  }
  return value;
}

function kind(value: unknown): IssueKind {
  if (!isIssueKind(value)) throw new InputError("kind", "must be model, metric_view, dashboard or fix");
  return value;
}

/** Validate a create request from the browser. Unknown fields are errors. */
export function parseNewIssue(body: unknown): NewIssue {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new InputError("body", "must be an object");
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (!["title", "kind", "description", "owner", "epicId"].includes(key)) {
      throw new InputError(key, "is not a field of an issue");
    }
  }
  return {
    title: title(b.title, 300),
    kind: kind(b.kind),
    description: b.description === undefined ? "" : description(b.description),
    owner: b.owner === undefined ? null : owner(b.owner),
    epicId: b.epicId === undefined ? null : epicId(b.epicId),
  };
}

/** Validate an edit request: the version it was made against plus the fields that change. */
export function parseIssueChanges(body: unknown): { version: number; changes: IssueChanges } {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new InputError("body", "must be an object");
  const b = body as Record<string, unknown>;
  const changes: IssueChanges = {};
  for (const [key, value] of Object.entries(b)) {
    if (key === "version") continue;
    if (key === "title") changes.title = title(value, 300);
    else if (key === "kind") changes.kind = kind(value);
    else if (key === "description") changes.description = description(value);
    else if (key === "owner") changes.owner = owner(value);
    else if (key === "epicId") changes.epicId = epicId(value);
    else throw new InputError(key, "cannot be edited");
  }
  if (typeof b.version !== "number" || !Number.isSafeInteger(b.version) || b.version < 1) {
    throw new InputError("version", "is required: the version of the issue the edit was made against");
  }
  return { version: b.version, changes };
}

interface IssueRow {
  id: string | number;
  title: string;
  kind: IssueKind;
  stage: Stage;
  risk_tier: RiskTier;
  owner: string | null;
  epic_id: string | number | null;
  epic_title: string | null;
  description: string;
  analytics_repo: string;
  branch: string | null;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
}

const iso = (value: Date | string) => (value instanceof Date ? value : new Date(value)).toISOString();

function toIssue(row: IssueRow): Issue {
  const id = Number(row.id);
  return {
    id,
    key: issueKey(id),
    title: row.title,
    kind: row.kind,
    stage: row.stage,
    riskTier: row.risk_tier,
    owner: row.owner,
    epicId: row.epic_id === null ? null : Number(row.epic_id),
    epicTitle: row.epic_title,
    description: row.description,
    analyticsRepo: row.analytics_repo,
    branch: row.branch,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    version: Number(row.version),
  };
}

const ISSUE_COLUMNS = `i.id, i.title, i.kind, i.stage, i.risk_tier, i.owner, i.epic_id, e.title as epic_title,
  i.description, i.analytics_repo, i.branch, i.created_by, i.created_at, i.updated_at, i.version`;

async function checkEpic(client: SqlClient, id: number | null | undefined) {
  if (id === null || id === undefined) return;
  const { rows } = await client.query("select 1 from grain.epic where id = $1", [id]);
  if (rows.length === 0) throw new InputError("epicId", `epic ${id} does not exist`);
}

export async function createIssue(
  client: SqlClient,
  actor: string,
  analyticsRepo: string,
  input: NewIssue,
): Promise<Issue> {
  actorEmail(actor);
  await checkEpic(client, input.epicId);
  const { rows } = await client.query<IssueRow>(
    `with i as (
       insert into grain.issue (title, kind, description, owner, epic_id, analytics_repo, created_by)
       values ($1, $2, $3, $4, $5, $6, $7)
       returning *
     ), ev as (
       insert into grain.event (issue_id, actor_type, actor, type, payload)
       select i.id, 'user', $7, 'issue.created',
              jsonb_build_object('title', i.title, 'kind', i.kind, 'owner', i.owner, 'epic_id', i.epic_id)
       from i
     )
     select ${ISSUE_COLUMNS} from i left join grain.epic e on e.id = i.epic_id`,
    [
      input.title,
      input.kind,
      input.description ?? "",
      input.owner ?? null,
      input.epicId ?? null,
      analyticsRepo,
      actor,
    ],
  );
  return toIssue(rows[0]!);
}

export async function getIssue(client: SqlClient, id: number): Promise<Issue | null> {
  const { rows } = await client.query<IssueRow>(
    `select ${ISSUE_COLUMNS} from grain.issue i left join grain.epic e on e.id = i.epic_id where i.id = $1`,
    [id],
  );
  return rows[0] ? toIssue(rows[0]) : null;
}

export async function listIssues(client: SqlClient): Promise<Issue[]> {
  const { rows } = await client.query<IssueRow>(
    `select ${ISSUE_COLUMNS} from grain.issue i left join grain.epic e on e.id = i.epic_id order by i.id`,
  );
  return rows.map(toIssue);
}

export type UpdateResult =
  | { state: "updated"; issue: Issue }
  | { state: "unchanged"; issue: Issue }
  | { state: "conflict"; issue: Issue }
  | { state: "not_found" };

const COLUMN: Record<keyof IssueChanges, keyof IssueRow> = {
  title: "title",
  kind: "kind",
  description: "description",
  owner: "owner",
  epicId: "epic_id",
};

/**
 * Apply an edit made against `version`. If someone else changed the issue since, nothing is
 * written and the current issue is returned so the person can see what changed.
 */
export async function updateIssue(
  client: SqlClient,
  actor: string,
  id: number,
  version: number,
  changes: IssueChanges,
): Promise<UpdateResult> {
  actorEmail(actor);
  const current = await getIssue(client, id);
  if (!current) return { state: "not_found" };
  if (current.version !== version) return { state: "conflict", issue: current };

  const diff: Record<string, { from: unknown; to: unknown }> = {};
  const sets: string[] = [];
  const params: unknown[] = [id, version, actor];
  for (const [field, to] of Object.entries(changes) as [keyof IssueChanges, unknown][]) {
    const from = current[field];
    if (to === undefined || to === from) continue;
    diff[field] = { from, to };
    params.push(to);
    sets.push(`${COLUMN[field]} = $${params.length}`);
  }
  if (sets.length === 0) return { state: "unchanged", issue: current };
  if ("epicId" in diff) await checkEpic(client, changes.epicId);
  params.push(JSON.stringify({ changes: diff }));

  const { rows } = await client.query<IssueRow>(
    `with i as (
       update grain.issue set ${sets.join(", ")}, version = version + 1, updated_at = now()
       where id = $1 and version = $2
       returning *
     ), ev as (
       insert into grain.event (issue_id, actor_type, actor, type, payload)
       select i.id, 'user', $3, 'issue.updated', $${params.length}::jsonb from i
     )
     select ${ISSUE_COLUMNS} from i left join grain.epic e on e.id = i.epic_id`,
    params,
  );
  if (!rows[0]) {
    // Someone else's edit landed between the read and the write.
    const latest = await getIssue(client, id);
    return latest ? { state: "conflict", issue: latest } : { state: "not_found" };
  }
  return { state: "updated", issue: toIssue(rows[0]) };
}

interface EpicRow {
  id: string | number;
  title: string;
  created_by: string;
  created_at: Date | string;
}

const toEpic = (row: EpicRow): Epic => ({
  id: Number(row.id),
  title: row.title,
  createdBy: row.created_by,
  createdAt: iso(row.created_at),
});

export function parseNewEpic(body: unknown): { title: string } {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new InputError("body", "must be an object");
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b))
    if (key !== "title") throw new InputError(key, "is not a field of an epic");
  return { title: title(b.title, 200) };
}

export async function createEpic(client: SqlClient, actor: string, epicTitle: string): Promise<Epic> {
  actorEmail(actor);
  const text = title(epicTitle, 200);
  const existing = await client.query("select 1 from grain.epic where lower(title) = lower($1)", [text]);
  if (existing.rows.length > 0) throw new InputError("title", "an epic with this title already exists");
  const { rows } = await client.query<EpicRow>(
    `with ep as (
       insert into grain.epic (title, created_by) values ($1, $2) returning *
     ), ev as (
       insert into grain.event (actor_type, actor, type, payload)
       select 'user', $2, 'epic.created', jsonb_build_object('epic_id', ep.id, 'title', ep.title) from ep
     )
     select * from ep`,
    [text, actor],
  );
  return toEpic(rows[0]!);
}

export async function listEpics(client: SqlClient): Promise<Epic[]> {
  const { rows } = await client.query<EpicRow>("select * from grain.epic order by lower(title)");
  return rows.map(toEpic);
}
