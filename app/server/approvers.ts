// Who may give a gate (M5 task 5, decision 89). The risk policy names approver groups per gate;
// only their members may give it. Membership is read from the workspace's SCIM API as the app, and
// a gate with approver groups is refused whenever Grain cannot tell who is in them.
import type { GateType } from "@grain/core/issues";
import type { Api } from "./agent-jobs.ts";

/** The approver groups per gate. A gate left out may be given by anyone signed in. */
export type ApproverGroups = Partial<Record<GateType, readonly string[]>>;

export interface GateApprovers {
  /** The policy's approver groups. Throws when the policy cannot be read. */
  groups(): Promise<ApproverGroups>;
  /** The workspace groups a person is in. Throws when the lookup fails. */
  groupsOf(user: string): Promise<readonly string[]>;
}

interface ScimUsers {
  Resources?: { userName?: string; groups?: { display?: string; value?: string }[] }[];
}

/** A person's groups from `GET /api/2.0/preview/scim/v2/Users`, filtered by userName. */
export function scimGroups(api: Api): (user: string) => Promise<string[]> {
  return async (user) => {
    // The filter is SCIM syntax; an email never holds a quote or a backslash, so refuse one that does.
    if (/["\\]/.test(user)) throw new Error("A user name with a quote or backslash cannot be looked up.");
    // `attributes` replaces the default set (RFC 7644, 3.4.2.5), so ask for userName too: a reply
    // with groups alone has nothing to match the person by.
    const query = new URLSearchParams({ filter: `userName eq "${user}"`, attributes: "userName,groups" });
    const res = await api<ScimUsers>("GET", `/api/2.0/preview/scim/v2/Users?${query.toString()}`);
    const people = res.Resources ?? [];
    // The filter already picked the person; a reply without userName is trusted when it holds one.
    const found =
      people.find((r) => r.userName?.toLowerCase() === user.toLowerCase()) ??
      (people.length === 1 && people[0]!.userName === undefined ? people[0] : undefined);
    return (found?.groups ?? []).map((g) => g.display ?? "").filter((name) => name !== "");
  };
}

/** Remembers each person's groups for a while; a failed lookup is not remembered. */
export function cachedGroups(
  lookup: (user: string) => Promise<readonly string[]>,
  ttlMs = 5 * 60_000,
  now: () => number = Date.now,
): (user: string) => Promise<readonly string[]> {
  const cache = new Map<string, { groups: readonly string[]; at: number }>();
  return async (user) => {
    const key = user.toLowerCase();
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.groups;
    const groups = await lookup(user);
    cache.set(key, { groups, at: now() });
    return groups;
  };
}

const list = (groups: readonly string[]) =>
  groups.length === 1 ? groups[0]! : `${groups.slice(0, -1).join(", ")} or ${groups[groups.length - 1]!}`;

/** What a person may do about each gate: the groups that may give it, and why they may not. */
export interface ApproverCheck {
  /** The gate's approver groups, or null when anyone signed in may give it. */
  groups: readonly string[] | null;
  /** Why this person may not give the gate, or null when they may. */
  refusal: string | null;
  /** The approver group that lets this person give the gate, kept with the approval. */
  via: string | null;
}

/** Checks one person against every gate, reading the policy and their groups at most once. */
export async function checkApprovers(
  approvers: GateApprovers | undefined,
  user: string,
): Promise<(gate: GateType) => ApproverCheck> {
  const open: ApproverCheck = { groups: null, refusal: null, via: null };
  if (!approvers) return () => open;
  let policy: ApproverGroups;
  try {
    policy = await approvers.groups();
  } catch (err) {
    console.error("[grain] reading the approver groups failed:", err);
    const refusal =
      "The risk policy cannot be read, so Grain cannot tell who may give this gate. Setup shows why.";
    return () => ({ groups: null, refusal, via: null });
  }
  let mine: readonly string[] | null | undefined;
  const lookup = async (): Promise<readonly string[] | null> => {
    if (mine !== undefined) return mine;
    try {
      mine = await approvers.groupsOf(user);
    } catch (err) {
      console.error("[grain] looking up a person's groups failed:", err);
      mine = null;
    }
    return mine;
  };
  const needed = Object.values(policy).some((g) => g && g.length > 0);
  const groups = needed ? await lookup() : [];
  return (gate) => {
    const allowed = policy[gate];
    if (!allowed || allowed.length === 0) return open;
    if (groups === null)
      return {
        groups: allowed,
        refusal: `Only members of ${list(allowed)} may give this gate, and Grain could not look up your groups. Try again later.`,
        via: null,
      };
    const lower = new Set(groups.map((g) => g.toLowerCase()));
    const via = allowed.find((g) => lower.has(g.toLowerCase())) ?? null;
    return {
      groups: allowed,
      refusal: via ? null : `Only members of ${list(allowed)} may give this gate.`,
      via,
    };
  };
}
