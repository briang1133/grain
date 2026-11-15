import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { getDraft, MAX_DRAFT_BYTES, saveDraft } from "./documents.ts";
import { createIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, type SqlClient } from "./runner.ts";

const ANA = "ana@example.com";
const BEN = "ben@example.com";
let client: SqlClient;
let issueId: number;

beforeEach(async () => {
  const db = new PGlite();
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
