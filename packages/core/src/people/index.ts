// How Grain names a person in the analytics repo (decision 59). The repo may be public, so commits,
// spec files, evidence and pull request descriptions never carry a person's email address. They
// carry the part before the "@" as a name and, for Git, an address under `grain.invalid` that
// reaches nobody. The audit log in Lakebase keeps the full workspace identity.

/** The name Grain writes for a workspace identity: the part of an email address before the "@". */
export function publicName(identity: string): string {
  const trimmed = identity.trim();
  const at = trimmed.indexOf("@");
  return at > 0 ? trimmed.slice(0, at) : trimmed;
}

/** The Git author for a person's commit: their public name, at an address that reaches nobody. */
export function gitPerson(identity: string): { name: string; email: string } {
  const name = publicName(identity);
  const local =
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "") || "person";
  return { name, email: `${local}@people.grain.invalid` };
}
