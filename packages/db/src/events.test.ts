import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { listEvents, recordEvent } from "./events.ts";
import { createIssue, updateIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, type SqlClient } from "./runner.ts";

async function setup() {
  const db = new PGlite();
  const client: SqlClient = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      return { rows: (await db.query<T>(text, params)).rows };
    },
  };
  await runMigrations(client, MIGRATIONS);
  return client;
}

describe("the audit log", () => {
  it("lists an issue's events newest first, a page at a time, and only that issue's", async () => {
    const client = await setup();
    const one = await createIssue(client, "ana@example.com", "acme/a", { title: "One", kind: "model" });
    await createIssue(client, "ana@example.com", "acme/a", { title: "Two", kind: "model" });
    for (let v = 1; v <= 4; v++)
      await updateIssue(client, "ana@example.com", one.id, v, { title: `One v${v}` });
    await recordEvent(client, {
      issueId: one.id,
      actorType: "agent",
      actor: "revise-agent",
      type: "agent.revised_section",
      payload: {},
    });

    const first = await listEvents(client, one.id, { limit: 3 });
    expect(first.events.map((e) => e.type)).toEqual([
      "agent.revised_section",
      "issue.updated",
      "issue.updated",
    ]);
    expect(first.more).toBe(true);
    const rest = await listEvents(client, one.id, { limit: 3, before: first.events.at(-1)!.id });
    expect(rest.events.map((e) => e.type)).toEqual(["issue.updated", "issue.updated", "issue.created"]);
    expect(rest.more).toBe(false);

    expect((await listEvents(client, one.id, { actorType: "agent" })).events.map((e) => e.actor)).toEqual([
      "revise-agent",
    ]);
    expect((await listEvents(client, one.id, { actorType: "user" })).events).toHaveLength(5);
  });
});
