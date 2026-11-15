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

export interface EventRow {
  id: number;
  actorType: "user" | "agent" | "system";
  actor: string;
  type: string;
  payload: Record<string, unknown>;
  at: string;
}

/**
 * An issue's audit log, newest first, a page at a time. `before` is the id of the oldest event
 * already shown. `actorType` keeps only people's or only agents' actions.
 */
export async function listEvents(
  client: SqlClient,
  issueId: number,
  options: { before?: number; limit?: number; actorType?: "user" | "agent" } = {},
): Promise<{ events: EventRow[]; more: boolean }> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const { rows } = await client.query<{
    id: string | number;
    actor_type: EventRow["actorType"];
    actor: string;
    type: string;
    payload: Record<string, unknown>;
    created_at: Date | string;
  }>(
    `select id, actor_type, actor, type, payload, created_at from grain.event
     where issue_id = $1 and ($2::bigint is null or id < $2) and ($3::text is null or actor_type = $3)
     order by id desc limit $4`,
    [issueId, options.before ?? null, options.actorType ?? null, limit + 1],
  );
  return {
    events: rows.slice(0, limit).map((r) => ({
      id: Number(r.id),
      actorType: r.actor_type,
      actor: r.actor,
      type: r.type,
      payload: r.payload,
      at: (r.created_at instanceof Date ? r.created_at : new Date(r.created_at)).toISOString(),
    })),
    more: rows.length > limit,
  };
}
