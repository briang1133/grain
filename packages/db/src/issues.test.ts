import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createEpic,
  createIssue,
  getIssue,
  InputError,
  listEpics,
  listIssues,
  parseIssueChanges,
  parseNewEpic,
  parseNewIssue,
  updateIssue,
} from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, type SqlClient } from "./runner.ts";

const ANA = "ana@example.com";
const BEN = "ben@example.com";
const REPO = "acme/analytics";

let client: SqlClient;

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
});

const events = async () =>
  (
    await client.query<{ issue_id: number | null; actor: string; type: string; payload: unknown }>(
      "select issue_id, actor, type, payload from grain.event order by id",
    )
  ).rows;

describe("creating issues", () => {
  it("creates an issue with a key and records who created it", async () => {
    const issue = await createIssue(client, ANA, REPO, { title: "Payer timeliness mart", kind: "model" });
    expect(issue).toMatchObject({
      id: 1,
      key: "GR-1",
      title: "Payer timeliness mart",
      kind: "model",
      stage: "inbox",
      riskTier: "high",
      owner: null,
      epicId: null,
      createdBy: ANA,
      analyticsRepo: REPO,
      version: 1,
    });
    expect(await events()).toEqual([
      {
        issue_id: 1,
        actor: ANA,
        type: "issue.created",
        payload: { title: "Payer timeliness mart", kind: "model", owner: null, epic_id: null },
      },
    ]);
  });

  it("accepts every kind, including fix", async () => {
    for (const kind of ["model", "metric_view", "dashboard", "fix"] as const) {
      expect((await createIssue(client, ANA, REPO, { title: kind, kind })).kind).toBe(kind);
    }
  });

  it("groups an issue under an existing epic only", async () => {
    const epic = await createEpic(client, ANA, "Payer payment timeliness");
    const issue = await createIssue(client, ANA, REPO, { title: "t", kind: "model", epicId: epic.id });
    expect(issue.epicTitle).toBe("Payer payment timeliness");
    await expect(createIssue(client, ANA, REPO, { title: "t", kind: "model", epicId: 99 })).rejects.toThrow(
      InputError,
    );
  });

  it("refuses a create without a signed-in identity", async () => {
    await expect(createIssue(client, "", REPO, { title: "t", kind: "model" })).rejects.toThrow(/identity/);
  });
});

describe("editing issues", () => {
  it("edits fields, bumps the version and logs what changed", async () => {
    const { id } = await createIssue(client, ANA, REPO, { title: "Old", kind: "model" });
    const result = await updateIssue(client, BEN, id, 1, {
      title: "New",
      owner: "ana@example.com",
      kind: "fix",
    });
    expect(result.state).toBe("updated");
    const issue = (await getIssue(client, id))!;
    expect(issue).toMatchObject({ title: "New", owner: ANA, kind: "fix", version: 2 });
    expect((await events())[1]).toEqual({
      issue_id: id,
      actor: BEN,
      type: "issue.updated",
      payload: {
        changes: {
          title: { from: "Old", to: "New" },
          owner: { from: null, to: ANA },
          kind: { from: "model", to: "fix" },
        },
      },
    });
  });

  it("refuses an edit made against an old version and writes nothing", async () => {
    const { id } = await createIssue(client, ANA, REPO, { title: "A", kind: "model" });
    await updateIssue(client, ANA, id, 1, { title: "B" });
    const stale = await updateIssue(client, BEN, id, 1, { title: "C" });
    expect(stale).toMatchObject({ state: "conflict", issue: { title: "B", version: 2 } });
    expect((await events()).filter((e) => e.type === "issue.updated")).toHaveLength(1);
  });

  it("writes nothing when nothing changes", async () => {
    const { id } = await createIssue(client, ANA, REPO, { title: "A", kind: "model" });
    expect((await updateIssue(client, ANA, id, 1, { title: "A" })).state).toBe("unchanged");
    expect(await events()).toHaveLength(1);
  });

  it("moves an issue between epics and out of them", async () => {
    const a = await createEpic(client, ANA, "A");
    const b = await createEpic(client, ANA, "B");
    const { id } = await createIssue(client, ANA, REPO, { title: "t", kind: "model", epicId: a.id });
    await updateIssue(client, ANA, id, 1, { epicId: b.id });
    expect((await getIssue(client, id))!.epicTitle).toBe("B");
    await updateIssue(client, ANA, id, 2, { epicId: null });
    expect((await getIssue(client, id))!.epicId).toBeNull();
    await expect(updateIssue(client, ANA, id, 3, { epicId: 42 })).rejects.toThrow(InputError);
  });

  it("reports a missing issue", async () => {
    expect((await updateIssue(client, ANA, 7, 1, { title: "x" })).state).toBe("not_found");
  });

  it("lists issues in creation order", async () => {
    await createIssue(client, ANA, REPO, { title: "one", kind: "model" });
    await createIssue(client, ANA, REPO, { title: "two", kind: "dashboard" });
    expect((await listIssues(client)).map((i) => i.key)).toEqual(["GR-1", "GR-2"]);
  });
});

describe("epics", () => {
  it("creates epics, logs them and refuses duplicate titles", async () => {
    await createEpic(client, ANA, "Payer payment timeliness");
    await expect(createEpic(client, BEN, "payer PAYMENT timeliness")).rejects.toThrow(/already exists/);
    expect((await listEpics(client)).map((e) => e.title)).toEqual(["Payer payment timeliness"]);
    expect((await events())[0]).toMatchObject({ issue_id: null, type: "epic.created", actor: ANA });
  });
});

describe("request validation", () => {
  it("parses a create request", () => {
    expect(parseNewIssue({ title: "  Mart ", kind: "model", owner: "Ana@Example.com" })).toEqual({
      title: "Mart",
      kind: "model",
      description: "",
      owner: ANA,
      epicId: null,
    });
  });

  it.each([
    [{ kind: "model" }, "title"],
    [{ title: "t", kind: "refactor" }, "kind"],
    [{ title: "t", kind: "model", owner: "not an email" }, "owner"],
    [{ title: "t", kind: "model", epicId: "1" }, "epicId"],
    [{ title: "t", kind: "model", stage: "build" }, "stage"],
    [{ title: "x".repeat(301), kind: "model" }, "title"],
    [[], "body"],
  ])("rejects %j at %s", (body, field) => {
    try {
      parseNewIssue(body);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(InputError);
      expect((err as InputError).field).toBe(field);
    }
  });

  it("requires a version on edits and refuses fields people cannot edit", () => {
    expect(parseIssueChanges({ version: 3, owner: "" })).toEqual({ version: 3, changes: { owner: null } });
    expect(() => parseIssueChanges({ title: "x" })).toThrow(/version/);
    expect(() => parseIssueChanges({ version: 1, riskTier: "low" })).toThrow(/riskTier/);
    expect(() => parseIssueChanges({ version: 1, stage: "build" })).toThrow(/stage/);
  });

  it("parses an epic request", () => {
    expect(parseNewEpic({ title: " Epic " })).toEqual({ title: "Epic" });
    expect(() => parseNewEpic({ title: "" })).toThrow(InputError);
  });
});
