// Writing to the audit log (grain.event). Every agent action and every human decision lands here.
import type { SqlClient } from "./runner.ts";

export interface NewEvent {
  issueId: number | null;
  actorType: "user" | "agent" | "system";
  /** A workspace email for a user; the agent's name for an agent. */
  actor: string;
  type: string;
  payload: Record<string, unknown>;
}

export async function recordEvent(client: SqlClient, event: NewEvent): Promise<void> {
  if (!/^[a-z][a-z0-9_.]{2,60}$/.test(event.type)) throw new Error(`"${event.type}" is not an event type.`);
  if (!event.actor || event.actor.length > 320) throw new Error("An event needs an actor.");
  await client.query(
    "insert into grain.event (issue_id, actor_type, actor, type, payload) values ($1, $2, $3, $4, $5::jsonb)",
    [event.issueId, event.actorType, event.actor, event.type, JSON.stringify(event.payload)],
  );
}
