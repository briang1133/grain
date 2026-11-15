import type { Migration } from "../runner.ts";
import { migration0001 } from "./0001_issue_and_event.ts";
import { migration0002 } from "./0002_user_preference.ts";

/** Every migration, in order. Append new ones; never edit or reorder applied ones. */
export const MIGRATIONS: Migration[] = [migration0001, migration0002];
