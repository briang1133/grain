// Sign in to the deployed app once and keep the session for the end-to-end tests.
// Opens a browser; sign in through the workspace as you normally would, then come back here.
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { chromium } from "playwright";
import { readEnv } from "./env.ts";

const env = readEnv();
const browser = await chromium.launch({ headless: false });
const context = await browser.newContext();
const page = await context.newPage();
await page.goto(env.appUrl);
console.log(`Sign in to ${env.appUrl} in the browser window. Waiting up to 5 minutes…`);
// Signed in when the app's own API answers with the user's identity.
const deadline = Date.now() + 5 * 60_000;
let email: string | null = null;
while (Date.now() < deadline && !email) {
  await page.waitForTimeout(2000);
  try {
    const res = await page.request.get(`${env.appUrl}/api/me`);
    if (res.ok()) email = ((await res.json()) as { email?: string }).email ?? null;
  } catch {
    // Still on the sign-in pages.
  }
}
if (!email) {
  await browser.close();
  throw new Error("Not signed in after 5 minutes.");
}
mkdirSync(dirname(env.statePath), { recursive: true, mode: 0o700 });
await context.storageState({ path: env.statePath });
chmodSync(env.statePath, 0o600);
console.log(
  `Signed in as ${email}. Session saved to ${env.statePath}; keep it private and delete it when done.`,
);
await browser.close();
