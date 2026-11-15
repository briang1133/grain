// Per-user preferences, keyed by the signed-in workspace identity.
import type { SqlClient } from "./runner.ts";

export const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];

export const isTheme = (value: unknown): value is Theme =>
  typeof value === "string" && (THEMES as readonly string[]).includes(value);

const checkEmail = (email: string) => {
  if (email.length < 3 || email.length > 320 || !email.includes("@")) {
    throw new Error("A signed-in workspace identity is required.");
  }
};

export async function getTheme(client: SqlClient, userEmail: string): Promise<Theme> {
  checkEmail(userEmail);
  const { rows } = await client.query<{ theme: string }>(
    "select theme from grain.user_preference where user_email = $1",
    [userEmail],
  );
  const theme = rows[0]?.theme;
  return isTheme(theme) ? theme : "system";
}

export async function setTheme(client: SqlClient, userEmail: string, theme: Theme): Promise<void> {
  checkEmail(userEmail);
  if (!isTheme(theme)) throw new Error(`Unknown theme "${String(theme)}".`);
  await client.query(
    `insert into grain.user_preference (user_email, theme) values ($1, $2)
     on conflict (user_email) do update set theme = excluded.theme, updated_at = now()`,
    [userEmail, theme],
  );
}
