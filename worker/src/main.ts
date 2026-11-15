// Worker entry point: one Lakeflow job run per agent stage (decision 8). The stage logic,
// progress events and audit log arrive in M1; this skeleton only validates its arguments.
import { createEngineRegistry } from "@grain/core";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import { parseStageArgs } from "./args.ts";

const args = parseStageArgs(process.argv.slice(2));
const engines = createEngineRegistry([lakeflowEngine]);
console.log(JSON.stringify({ event: "stage_started", ...args, engines: engines.ids() }));
