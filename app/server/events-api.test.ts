import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerEventRoutes } from "./events-api.ts";
import { registerIssueRoutes } from "./issues-api.ts";
import { memoryDatabase } from "./testing.ts";

let base: string;
let close: () => void;

beforeEach(async () => {
  const { client } = await memoryDatabase();
  const app = express();
  app.use(express.json());
  registerIssueRoutes(app, { db: client, databaseReady: () => true, analyticsRepo: "acme/a" });
  registerEventRoutes(app, { db: client, databaseReady: () => true });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterEach(() => close());

const call = async (
  method: string,
  path: string,
  body?: unknown,
  user: string | null = "ana@example.com",
) => {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(user ? { "x-forwarded-email": user } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("audit log API", () => {
  it("returns the issue's events, newest first, with who did what", async () => {
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    await call("PATCH", "/api/issues/GR-1", { version: 1, owner: "ben@example.com" });
    const res = await call("GET", "/api/issues/GR-1/events");
    expect(res.body).toMatchObject({
      more: false,
      events: [
        { actorType: "user", actor: "ana@example.com", type: "issue.updated" },
        { actorType: "user", actor: "ana@example.com", type: "issue.created" },
      ],
    });
  });

  it("filters to people or agents and pages with before", async () => {
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    expect(((await call("GET", "/api/issues/GR-1/events?who=agents")).body.events as unknown[]).length).toBe(
      0,
    );
    const all = (await call("GET", "/api/issues/GR-1/events")).body.events as { id: number }[];
    expect(
      ((await call("GET", `/api/issues/GR-1/events?before=${all[0]!.id}`)).body.events as unknown[]).length,
    ).toBe(0);
  });

  it("requires a signed-in user and an existing issue", async () => {
    expect((await call("GET", "/api/issues/GR-1/events", undefined, null)).status).toBe(401);
    expect((await call("GET", "/api/issues/GR-9/events")).status).toBe(404);
  });
});
