// The audit log API (issue #22): an issue's events, newest first, a page at a time.
import type { Application } from "express";
import { parseIssueKey } from "@grain/core/issues";
import { getIssue, listEvents, type SqlClient } from "@grain/db";
import { signedInUser } from "./identity.ts";

export function registerEventRoutes(
  app: Application,
  deps: { db: SqlClient; databaseReady: () => boolean },
): void {
  app.get("/api/issues/:key/events", (req, res, next) => {
    if (!signedInUser(req.headers)) {
      res.status(401).json({ error: "Not signed in through the workspace." });
      return;
    }
    if (!deps.databaseReady()) {
      res.status(503).json({ error: "The app database is not ready. Setup shows why." });
      return;
    }
    const id = parseIssueKey(String(req.params.key ?? ""));
    const before =
      typeof req.query.before === "string" && /^[1-9][0-9]{0,15}$/.test(req.query.before)
        ? Number(req.query.before)
        : undefined;
    const who = req.query.who;
    const actorType = who === "people" ? "user" : who === "agents" ? "agent" : undefined;
    (async () => {
      const issue = id === null ? null : await getIssue(deps.db, id);
      if (!issue) {
        res.status(404).json({ error: "No such issue." });
        return;
      }
      res.json(await listEvents(deps.db, issue.id, { before, actorType, limit: 50 }));
    })().catch(next);
  });
}
