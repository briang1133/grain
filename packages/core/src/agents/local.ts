// A fork's own agents (docs/upgrade.md). Upstream Grain ships this list empty and never changes this
// file, so a team can list its agents here and still pull upstream releases without conflicts. Each
// also needs its code in worker/src/agents/local/index.ts and its definition in the analytics repo's
// `.grain/agents/<name>.md`. The issue page shows a button for each.
import type { AgentStage } from "./catalog.ts";

export const LOCAL_AGENTS: readonly { name: string; stage: AgentStage; button: string }[] = [];
