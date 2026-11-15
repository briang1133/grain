// The smoke agent: proves the agent runner end to end on a real workspace (issue #24). It runs as
// the app's service principal, reports each step, creates the issue's dev schema, and reports
// what that identity may do in dev and in prod. It changes nothing else.
import { devSchemaFor } from "@grain/core";
import { WorkspaceError } from "../workspace.ts";
import type { AgentCode } from "./types.ts";

interface Me {
  userName?: string;
  displayName?: string;
  groups?: { display?: string }[];
}
interface EffectivePermissions {
  privilege_assignments?: { principal?: string; privileges?: { privilege?: string }[] }[];
}

/** Privileges that let an identity change data or objects in a schema. Owners can do all of it. */
const WRITES = [
  "OWNER",
  "ALL_PRIVILEGES",
  "MODIFY",
  "CREATE_TABLE",
  "CREATE_MATERIALIZED_VIEW",
  "CREATE_FUNCTION",
  "CREATE_VOLUME",
  "MANAGE",
];

/** Grants to these principals apply to every workspace user, the app's identity included. */
const EVERYONE = (principal: string) =>
  principal.startsWith("_workspace_users_") || principal === "account users";

type Ws = Parameters<AgentCode>[0]["workspace"];

/**
 * What the identity may do on a securable. Effective permissions include grants inherited from the
 * catalog but list each grant under the principal it was made to, and they leave out ownership, so
 * this reads every assignment, keeps those to the identity, its groups or everyone, and adds OWNER
 * when the identity or one of its groups owns the securable or its catalog.
 */
async function privileges(ws: Ws, type: "schema" | "catalog", name: string, identities: Set<string>) {
  const res = await ws.call<EffectivePermissions>(
    "GET",
    `/api/2.1/unity-catalog/effective-permissions/${type}/${encodeURIComponent(name)}`,
  );
  const found = new Set(
    (res.privilege_assignments ?? [])
      .filter((a) => a.principal && (identities.has(a.principal) || EVERYONE(a.principal)))
      .flatMap((a) => (a.privileges ?? []).map((p) => p.privilege ?? ""))
      .filter(Boolean),
  );
  const owners = [await owner(ws, type, name)];
  if (type === "schema") owners.push(await owner(ws, "catalog", name.split(".")[0]!));
  if (owners.some((o) => o && (identities.has(o) || EVERYONE(o)))) found.add("OWNER");
  return [...found].toSorted();
}

async function owner(ws: Ws, type: "schema" | "catalog", name: string) {
  const path = type === "schema" ? "schemas" : "catalogs";
  return (
    await ws.call<{ owner?: string }>("GET", `/api/2.1/unity-catalog/${path}/${encodeURIComponent(name)}`)
  ).owner;
}

export const smokeAgent: AgentCode = async ({ issue, config, workspace, progress, definition }) => {
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);

  const me = await workspace.call<Me>("GET", "/api/2.0/preview/scim/v2/Me");
  const principal = me.userName ?? "";
  const identities = new Set([principal, ...(me.groups ?? []).map((g) => g.display ?? "")].filter(Boolean));
  await progress(`Running as ${me.displayName ?? principal}`, { principal });

  const dev = devSchemaFor(config.analytical.environments, issue.key);
  const devName = `${dev.catalog}.${dev.schema}`;
  try {
    await workspace.call("POST", "/api/2.1/unity-catalog/schemas", {
      catalog_name: dev.catalog,
      name: dev.schema,
      comment: `Grain dev schema for ${issue.key}. Dropped when the issue closes.`,
    });
    await progress(`Created the dev schema ${devName}`, { schema: devName });
  } catch (err) {
    if (err instanceof WorkspaceError && (err.status === 409 || err.code === "SCHEMA_ALREADY_EXISTS")) {
      await progress(`The dev schema ${devName} already exists`, { schema: devName });
    } else {
      throw new Error(`Could not create the dev schema ${devName}: ${(err as Error).message}`, {
        cause: err,
      });
    }
  }

  const devPrivileges = await privileges(workspace, "schema", devName, identities);
  const prod = config.analytical.environments.prod;
  const prodName = prod.schema ? `${prod.catalog}.${prod.schema}` : prod.catalog;
  const prodPrivileges = await privileges(
    workspace,
    prod.schema ? "schema" : "catalog",
    prodName,
    identities,
  );
  const prodWrites = prodPrivileges.filter((p) => WRITES.includes(p));
  await progress(`Privileges in dev ${devName}: ${devPrivileges.join(", ") || "none"}`, {
    schema: devName,
    privileges: devPrivileges,
  });
  await progress(`Privileges in prod ${prodName}: ${prodPrivileges.join(", ") || "none"}`, {
    schema: prodName,
    privileges: prodPrivileges,
  });

  if (prodWrites.length > 0) {
    // Agents must never be able to write to prod (CLAUDE.md); say so loudly rather than pass.
    throw new Error(
      `The app's identity can write to prod ${prodName} (${prodWrites.join(", ")}). Remove those grants.`,
    );
  }
  return {
    summary: `Runner works: ran as ${principal}, dev schema ${devName} ready, prod ${prodName} read-only`,
  };
};
