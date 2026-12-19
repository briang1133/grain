// A fork's own agents' code (docs/upgrade.md). Upstream Grain ships this list empty and never changes
// this folder, so a team can add agents here and still pull upstream releases without conflicts.
// List each agent's name and stage in packages/core/src/agents/local.ts too, and add its definition
// to the analytics repo's `.grain/agents/<name>.md`.
//
// An agent is a function from its context to a summary; see ../smoke.ts for the smallest one:
//
//   import type { AgentCode } from "../types.ts";
//   const myAgent: AgentCode = async (ctx) => {
//     await ctx.progress("Did the first step");
//     return { summary: "What it did, in a sentence." };
//   };
//   export const LOCAL_AGENT_CODE = [["my-agent", myAgent]] as const;
import type { AgentCode } from "../types.ts";

export const LOCAL_AGENT_CODE: readonly (readonly [string, AgentCode])[] = [];
