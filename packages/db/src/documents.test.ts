import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { getDraft, MAX_DRAFT_BYTES, rebaseDraft, recordCommit, saveDraft } from "./documents.ts";
import { getIssue } from "./issues.ts";
import { createIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, type SqlClient } from "./runner.ts";

const ANA = "ana@example.com";
const BEN = "ben@example.com";
let client: SqlClient;
let db: PGlite;
let issueId: number;

beforeEach(async () => {
  db = new PGlite();
  client = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      return { rows: (await db.query<T>(text, params)).rows };
    },
  };
  await runMigrations(client, MIGRATIONS);
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Mart", kind: "model" })).id;
});

describe("document drafts", () => {
  it("has no draft until one is saved", async () => {
    expect(await getDraft(client, issueId, "prd")).toBeNull();
  });

  it("creates, then updates, bumping the version and recording who saved", async () => {
    const first = await saveDraft(client, ANA, issueId, "prd", 0, "# one");
    expect(first).toMatchObject({ state: "saved", draft: { content: "# one", version: 1, updatedBy: ANA } });
    const second = await saveDraft(client, BEN, issueId, "prd", 1, "# two");
    expect(second).toMatchObject({ state: "saved", draft: { content: "# two", version: 2, updatedBy: BEN } });
    expect((await getDraft(client, issueId, "prd"))!.content).toBe("# two");
  });

  it("refuses a stale save and returns the current draft", async () => {
    await saveDraft(client, ANA, issueId, "prd", 0, "# one");
    await saveDraft(client, ANA, issueId, "prd", 1, "# two");
    expect(await saveDraft(client, BEN, issueId, "prd", 1, "# mine")).toMatchObject({
      state: "conflict",
      draft: { content: "# two", version: 2 },
    });
    expect(await saveDraft(client, BEN, issueId, "prd", 0, "# also mine")).toMatchObject({
      state: "conflict",
    });
  });

  it("keeps PRD and TRD drafts apart", async () => {
    await saveDraft(client, ANA, issueId, "prd", 0, "prd");
    await saveDraft(client, ANA, issueId, "trd", 0, "trd");
    expect((await getDraft(client, issueId, "trd"))!.content).toBe("trd");
  });

  it("refuses documents over the size limit", async () => {
    await expect(saveDraft(client, ANA, issueId, "prd", 0, "x".repeat(MAX_DRAFT_BYTES + 1))).rejects.toThrow(
      /too large/,
    );
  });
});

describe("committing drafts", () => {
  const commit = {
    version: 1,
    commitSha: "c1",
    blobSha: "b1",
    branch: "grain/gr-1",
    path: "specs/GR-1/prd.md",
    branchCreated: true,
  };

  it("starts a draft from the Git blob it was loaded from", async () => {
    const saved = await saveDraft(client, ANA, issueId, "prd", 0, "# from git", "b0");
    expect(saved).toMatchObject({ draft: { baseBlobSha: "b0", committedVersion: null } });
  });

  it("records the commit, the issue's branch and an audit event together", async () => {
    await saveDraft(client, ANA, issueId, "prd", 0, "# one");
    const draft = await recordCommit(client, ANA, issueId, "prd", commit);
    expect(draft).toMatchObject({
      baseBlobSha: "b1",
      committedVersion: 1,
      committedCommitSha: "c1",
      committedBy: ANA,
    });
    expect((await getIssue(client, issueId))!).toMatchObject({ branch: "grain/gr-1", version: 1 });
    const { rows } = await db.query<{ type: string; payload: Record<string, unknown> }>(
      "select type, payload from grain.event where type = 'document.committed'",
    );
    expect(rows).toEqual([
      {
        type: "document.committed",
        payload: {
          doc: "prd",
          path: "specs/GR-1/prd.md",
          branch: "grain/gr-1",
          commit: "c1",
          draft_version: 1,
          branch_created: true,
        },
      },
    ]);
  });

  it("shows edits made after the commit as uncommitted", async () => {
    await saveDraft(client, ANA, issueId, "prd", 0, "# one");
    await recordCommit(client, ANA, issueId, "prd", commit);
    const after = await saveDraft(client, ANA, issueId, "prd", 1, "# two");
    expect(after).toMatchObject({ draft: { version: 2, committedVersion: 1 } });
  });

  it("settles a clash with Git either way and logs the choice", async () => {
    await saveDraft(client, ANA, issueId, "prd", 0, "# mine", "b0");
    const kept = await rebaseDraft(client, ANA, issueId, "prd", 1, "mine", {
      content: "# theirs",
      sha: "b9",
    });
    expect(kept).toMatchObject({
      state: "saved",
      draft: { content: "# mine", baseBlobSha: "b9", version: 2 },
    });
    const taken = await rebaseDraft(client, BEN, issueId, "prd", 2, "git", {
      content: "# theirs",
      sha: "b9",
    });
    expect(taken).toMatchObject({ state: "saved", draft: { content: "# theirs", version: 3 } });
    expect((await rebaseDraft(client, BEN, issueId, "prd", 2, "git", null)).state).toBe("conflict");
    const { rows } = await db.query(
      "select actor, payload from grain.event where type = 'document.rebased' order by id",
    );
    expect(rows).toEqual([
      { actor: ANA, payload: { doc: "prd", kept: "mine", git_blob: "b9" } },
      { actor: BEN, payload: { doc: "prd", kept: "git", git_blob: "b9" } },
    ]);
  });
});
