// Who did something. People act as their workspace identity; Grain itself acts as "grain" when it
// moves an issue on that needs no person (M5 task 4, decision 88), and is logged as a system actor.
export const GRAIN = "grain";

/** The audit log's actor_type for an actor. */
export const actorTypeOf = (actor: string): "user" | "system" => (actor === GRAIN ? "system" : "user");

/** A signed-in person, or Grain itself. */
export function checkActor(actor: string): void {
  if (actor !== GRAIN && !/^[^\s@]+@[^\s@]+$/.test(actor)) {
    throw new Error("A signed-in workspace identity is required.");
  }
}
