// Spec document drafts (issue #16). A draft is the Markdown a person is working on; Git holds
// what was committed (issue #18).
import type { SqlClient } from "./runner.ts";

export type DocType = "prd" | "trd";

/** Largest draft accepted, in bytes of UTF-8. Matches the table's check. */
export const MAX_DRAFT_BYTES = 200_000;

export interface Draft {
  docType: DocType;
  content: string;
  baseCommit: string | null;
  updatedBy: string;
  updatedAt: string;
  version: number;
}

interface DraftRow {
  doc_type: DocType;
  content: string;
  base_commit: string | null;
  updated_by: string;
  updated_at: Date | string;
  version: number;
}

const toDraft = (row: DraftRow): Draft => ({
  docType: row.doc_type,
  content: row.content,
  baseCommit: row.base_commit,
  updatedBy: row.updated_by,
  updatedAt: (row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at)).toISOString(),
  version: Number(row.version),
});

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
): Promise<SaveDraftResult> {
  if (!/^[^\s@]+@[^\s@]+$/.test(actor)) throw new Error("A signed-in workspace identity is required.");
  if (Buffer.byteLength(content, "utf8") > MAX_DRAFT_BYTES) throw new Error("The document is too large.");
  const { rows } =
    version === 0
      ? await client.query<DraftRow>(
          `insert into grain.document_draft (issue_id, doc_type, content, updated_by)
           values ($1, $2, $3, $4)
           on conflict (issue_id, doc_type) do nothing
           returning *`,
          [issueId, docType, content, actor],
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
