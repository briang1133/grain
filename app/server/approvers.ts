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
  /**
   * The workspace groups a person is in, among them every one of `wanted` they belong to. Throws
   * when the lookup fails.
   */
  groupsOf(user: string, wanted: readonly string[]): Promise<readonly string[]>;
  /**
   * The person's groups read with their own token (SCIM `/Me`), or null when that cannot be used.
   * The app's own lookup may not see account groups (open question 29); the person can.
   */
  ownGroups?(token: string, user: string): Promise<readonly string[] | null>;
}

/** A person's groups from `GET /api/2.0/preview/scim/v2/Me`, called with their own token. */
export function meGroups(
  me: (token: string) => Promise<{ userName?: string; groups?: { display?: string }[] }>,
): (token: string, user: string) => Promise<readonly string[] | null> {
  return async (token, user) => {
    const res = await me(token);
    // The token must be the signed-in person's; anyone else's groups do not count.
    if (res.userName?.toLowerCase() !== user.toLowerCase()) {
      console.log("[grain] approver lookup with the person's token: the token is someone else's");
      return null;
    }
    const groups = (res.groups ?? []).map((g) => g.display ?? "").filter((name) => name !== "");
    console.log(`[grain] approver lookup with the person's token: ${groups.length} group(s)`);
    return groups;
  };
}

interface ScimUsers {
  Resources?: {
    id?: string;
    userName?: string;
    groups?: { display?: string; value?: string }[];
  }[];
}

interface ScimGroups {
  Resources?: { displayName?: string; members?: { value?: string }[] }[];
}

// SCIM filters quote values; an email or a group name we check never holds a quote or a backslash.
const unquotable = (value: string) => /["\\]/.test(value);

/**
 * A person's groups from the workspace SCIM API. The user record's `groups` comes first. A wanted
 * group it does not list is then read from the Groups API, by its members, since the user record
 * may leave out groups the person is in (open question 29).
 */
export function scimGroups(api: Api): (user: string, wanted?: readonly string[]) => Promise<string[]> {
  return async (user, wanted = []) => {
    if (unquotable(user)) throw new Error("A user name with a quote or backslash cannot be looked up.");
    // `attributes` replaces the default set (RFC 7644, 3.4.2.5), so ask for userName too: a reply
    // with groups alone has nothing to match the person by. `id` always comes back.
    const query = new URLSearchParams({ filter: `userName eq "${user}"`, attributes: "userName,groups" });
    const res = await api<ScimUsers>("GET", `/api/2.0/preview/scim/v2/Users?${query.toString()}`);
    const people = res.Resources ?? [];
    // The filter already picked the person; a reply without userName is trusted when it holds one.
    const found =
      people.find((r) => r.userName?.toLowerCase() === user.toLowerCase()) ??
      (people.length === 1 && people[0]!.userName === undefined ? people[0] : undefined);
    const mine = (found?.groups ?? []).map((g) => g.display ?? "").filter((name) => name !== "");
    const have = new Set(mine.map((g) => g.toLowerCase()));
    const missing = wanted.filter((g) => !have.has(g.toLowerCase()) && !unquotable(g));
    const viaMembers: string[] = [];
    if (found?.id && missing.length > 0) {
      for (const group of missing) {
        const q = new URLSearchParams({
          filter: `displayName eq "${group}"`,
          attributes: "displayName,members",
        });
        const g = await api<ScimGroups>("GET", `/api/2.0/preview/scim/v2/Groups?${q.toString()}`);
        const match = (g.Resources ?? []).find(
          (r) => (r.displayName ?? group).toLowerCase() === group.toLowerCase(),
        );
        if (match?.members?.some((m) => m.value === found.id)) viaMembers.push(group);
      }
    }
    // What Grain saw, without the person's groups, so a refusal can be traced in the app log.
    console.log(
      `[grain] approver lookup: ${found ? "found the person" : "found no one with that user name"}, ` +
        `${mine.length} group(s) on their record, ${missing.length} wanted group(s) checked by members, ` +
        `${viaMembers.length} matched`,
    );
    return [...mine, ...viaMembers];
  };
}

/** Remembers each person's groups for a while; a failed lookup is not remembered. */
export function cachedGroups(
  lookup: (user: string, wanted: readonly string[]) => Promise<readonly string[]>,
  ttlMs = 5 * 60_000,
  now: () => number = Date.now,
): (user: string, wanted?: readonly string[]) => Promise<readonly string[]> {
  const cache = new Map<string, { groups: readonly string[]; at: number }>();
  return async (user, wanted = []) => {
    const key = [user, ...wanted.toSorted()].join("\n").toLowerCase();
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.groups;
    const groups = await lookup(user, wanted);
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
  token: string | null = null,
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
    let own: readonly string[] | null = null;
    if (token && approvers.ownGroups) {
      try {
        own = await approvers.ownGroups(token, user);
      } catch (err) {
        console.error("[grain] reading a person's groups with their token failed:", err);
      }
    } else if (approvers.ownGroups) {
      console.log("[grain] approver lookup: no user token forwarded, so only the app's own lookup");
    }
    const lower = new Set((own ?? []).map((g) => g.toLowerCase()));
    if (own && wanted.every((g) => lower.has(g.toLowerCase()))) return (mine = own);
    let app: readonly string[] | null = null;
    try {
      app = await approvers.groupsOf(user, wanted);
    } catch (err) {
      console.error("[grain] looking up a person's groups failed:", err);
    }
    mine = own === null && app === null ? null : [...new Set([...(own ?? []), ...(app ?? [])])];
    return mine;
  };
  const wanted = [...new Set(Object.values(policy).flatMap((g) => g ?? []))];
  const needed = wanted.length > 0;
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
