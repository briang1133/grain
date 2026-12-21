// Spec document drafts (issues #16 and #18). A draft is the Markdown a person is working on; Git
// holds what was committed. Committing records which draft version reached Git and the blob it
// became, which the next commit must replace.
import { actorTypeOf, checkActor as checkPersonOrGrain } from "./actors.ts";
import type { SqlClient } from "./runner.ts";

export type DocType = "prd" | "trd";

/** Largest draft accepted, in bytes of UTF-8. Matches the table's check. */
export const MAX_DRAFT_BYTES = 200_000;

export interface Draft {
  docType: DocType;
  content: string;
  /** The Git blob the draft is based on; null when the file did not exist in Git. */
  baseBlobSha: string | null;
  updatedBy: string;
  updatedAt: string;
  version: number;
  /** The draft version last committed, or null if never. */
  committedVersion: number | null;
  committedCommitSha: string | null;
  committedBy: string | null;
  committedAt: string | null;
}

interface DraftRow {
  doc_type: DocType;
  content: string;
  base_blob_sha: string | null;
  updated_by: string;
  updated_at: Date | string;
  version: number;
  committed_version: number | null;
  committed_commit_sha: string | null;
  committed_by: string | null;
  committed_at: Date | string | null;
}

const iso = (value: Date | string) => (value instanceof Date ? value : new Date(value)).toISOString();

const toDraft = (row: DraftRow): Draft => ({
  docType: row.doc_type,
  content: row.content,
  baseBlobSha: row.base_blob_sha,
  updatedBy: row.updated_by,
  updatedAt: iso(row.updated_at),
  version: Number(row.version),
  committedVersion: row.committed_version === null ? null : Number(row.committed_version),
  committedCommitSha: row.committed_commit_sha,
  committedBy: row.committed_by,
  committedAt: row.committed_at === null ? null : iso(row.committed_at),
});

/** Who changes a draft: a signed-in person, or an agent as `agent:<name>` (issue #26). */
export const agentAuthor = (agent: string) => `agent:${agent}`;

/** Only people commit and rebase. */
const checkPerson = (actor: string) => {
  if (!/^[^\s@]+@[^\s@]+$/.test(actor)) throw new Error("A signed-in workspace identity is required.");
};

const checkActor = (actor: string) => {
  if (!/^[^\s@]+@[^\s@]+$/.test(actor) && !/^agent:[a-z0-9][a-z0-9-]{0,62}$/.test(actor)) {
    throw new Error("A signed-in workspace identity or an agent is required.");
  }
};

export async function getDraft(client: SqlClient, issueId: number, docType: DocType): Promise<Draft | null> {
  const { rows } = await client.query<DraftRow>(
    "select * from grain.document_draft where issue_id = $1 and doc_type = $2",
    [issueId, docType],
  );
  return rows[0] ? toDraft(rows[0]) : null;
}

export type SaveDraftResult = { state: "saved"; draft: Draft } | { state: "conflict"; draft: Draft | null };

/**
 * Save a draft made against `version` (0 when there was no draft). A stale save writes nothing
 * and returns the draft as it is now, so the person's work is not silently overwritten.
 */
export async function saveDraft(
  client: SqlClient,
  actor: string,
  issueId: number,
  docType: DocType,
  version: number,
  content: string,
  /** For a new draft: the Git blob it was started from, if the file exists in Git. */
  baseBlobSha: string | null = null,
): Promise<SaveDraftResult> {
  checkActor(actor);
  if (Buffer.byteLength(content, "utf8") > MAX_DRAFT_BYTES) throw new Error("The document is too large.");
  const { rows } =
    version === 0
      ? await client.query<DraftRow>(
          `insert into grain.document_draft (issue_id, doc_type, content, updated_by, base_blob_sha)
           values ($1, $2, $3, $4, $5)
           on conflict (issue_id, doc_type) do nothing
           returning *`,
          [issueId, docType, content, actor, baseBlobSha],
        )
      : await client.query<DraftRow>(
          `update grain.document_draft
           set content = $3, updated_by = $4, updated_at = now(), version = version + 1
           where issue_id = $1 and doc_type = $2 and version = $5
           returning *`,
          [issueId, docType, content, actor, version],
        );
  if (rows[0]) return { state: "saved", draft: toDraft(rows[0]) };
  return { state: "conflict", draft: await getDraft(client, issueId, docType) };
}

export interface CommitRecord {
  /** The draft version that was committed. */
  version: number;
  commitSha: string;
  blobSha: string;
  branch: string;
  path: string;
  /** True when this commit created the issue's branch. */
  branchCreated: boolean;
}

/**
 * Record that a draft version reached Git: the draft is now based on the new blob, the issue
 * knows its branch, and the audit log has the commit. One statement, so none of it can be lost.
 */
export async function recordCommit(
  client: SqlClient,
  actor: string,
  issueId: number,
  docType: DocType,
  commit: CommitRecord,
): Promise<Draft> {
  checkPersonOrGrain(actor);
  const { rows } = await client.query<DraftRow>(
    `with d as (
       update grain.document_draft
       set base_blob_sha = $4, committed_version = $3, committed_commit_sha = $5,
           committed_by = $6, committed_at = now()
       where issue_id = $1 and doc_type = $2
       returning *
     ), i as (
       update grain.issue set branch = $7 where id = $1 and branch is distinct from $7 returning id
     ), ev as (
       insert into grain.event (issue_id, actor_type, actor, type, payload)
       select $1, $10, $6, 'document.committed',
              jsonb_build_object('doc', $2::text, 'path', $8::text, 'branch', $7::text, 'commit', $5::text,
                                 'draft_version', $3::int, 'branch_created', $9::boolean)
       from d
     )
     select * from d`,
    [
      issueId,
      docType,
      commit.version,
      commit.blobSha,
      commit.commitSha,
      actor,
      commit.branch,
      commit.path,
      commit.branchCreated,
      actorTypeOf(actor),
    ],
  );
  if (!rows[0]) throw new Error("The draft to record a commit for does not exist.");
  return toDraft(rows[0]);
}

/**
 * Settle a draft whose file changed in Git since it began. `git` replaces the draft with the Git
 * file; `mine` keeps the draft and bases it on the Git file, so the next commit replaces it.
 * Either is a decision about someone else's work, so it is logged.
 */
export async function rebaseDraft(
  client: SqlClient,
  actor: string,
  issueId: number,
  docType: DocType,
  version: number,
  keep: "git" | "mine",
  git: { content: string; sha: string } | null,
): Promise<SaveDraftResult> {
  checkPerson(actor);
  const { rows } = await client.query<DraftRow>(
    `with d as (
       update grain.document_draft
       set content = case when $4 = 'git' then $5 else content end,
           base_blob_sha = $6, version = version + 1, updated_by = $7, updated_at = now()
       where issue_id = $1 and doc_type = $2 and version = $3
       returning *
     ), ev as (
       insert into grain.event (issue_id, actor_type, actor, type, payload)
       select $1, 'user', $7, 'document.rebased',
              jsonb_build_object('doc', $2::text, 'kept', $4::text, 'git_blob', $6::text)
       from d
     )
     select * from d`,
    [issueId, docType, version, keep, git?.content ?? "", git?.sha ?? null, actor],
  );
  if (rows[0]) return { state: "saved", draft: toDraft(rows[0]) };
  return { state: "conflict", draft: await getDraft(client, issueId, docType) };
}
