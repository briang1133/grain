import { createEngineRegistry } from "@grain/core";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import { PGlite } from "@electric-sql/pglite";
import type { CompletionRequest, ModelProvider } from "@grain/core";
import {
  answerQuestion,
  approveGate,
  createIssue,
  getDraft,
  getRun,
  listQuestions,
  MIGRATIONS,
  requestRun,
  runMigrations,
  saveDraft,
  type SqlClient,
} from "@grain/db";
import { beforeEach, describe, expect, it } from "vitest";
import { requirementsAgent } from "./agents/requirements.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";

const ANA = "ana@example.com";
const GRAIN_YML = `platform: databricks
analytical:
  warehouse: serverless-starter
  environments:
    dev: { catalog: workspace }
    prod: { catalog: workspace, schema: dental_claims }
engine: lakeflow
git:
  provider: github
  repo: acme/analytics
secrets:
  scope: grain
  github_app_key: github-app-private-key
`;
const DEFINITION =
  "# Requirements agent\n\n## Trigger\nAsked.\n\n## Input\nThe request.\n\n## Action\nDrafts.\n\n## Output\nA PRD draft.\n\n## Handoff\nThe requester.\n";

let client: SqlClient;
let issueId: number;
let prompts: CompletionRequest[];
let replies: string[];
let gitPrd: { content: string; sha: string } | null;

const model: ModelProvider = {
  id: "fake",
  async complete(req) {
    prompts.push(req);
    return { text: replies.shift() ?? "nothing", model: "fake-model" };
  },
};

const reply = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    businessCase: "Finance cannot compare how quickly payers pay.",
    users: "Revenue cycle lead.",
    metric: "Days to adjudication.",
    requirements: [
      { id: null, text: "One row per payer and month", acceptance: "no two rows share a payer and month" },
    ],
    outOfScope: "",
    questionsSettled: "",
    questions: ["Median or average?"],
    ...over,
  });

const deps = (over: Partial<RunnerDeps> = {}): RunnerDeps => ({
  db: client,
  repo: {
    label: "acme/analytics@main",
    readFile: async (p: string) =>
      ({ ".grain/grain.yml": GRAIN_YML, ".grain/agents/requirements.md": DEFINITION })[p] ?? null,
  },
  workspace: { call: async () => ({}) as never },
  model,
  specs: {
    readFile: async () => gitPrd,
    listFiles: async () => [],
    ensureBranch: async () => ({ created: false as const }),
    writeFile: async () => ({ state: "conflict" as const }),
  },
  agents: new Map([["requirements", requirementsAgent]]),
  engines: createEngineRegistry([lakeflowEngine]),
  ...over,
});

beforeEach(async () => {
  const db = new PGlite();
  client = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      return { rows: (await db.query<T>(text, params)).rows };
    },
  };
  await runMigrations(client, MIGRATIONS);
  issueId = (
    await createIssue(client, ANA, "acme/analytics", {
      title: "Payer mart",
      kind: "model",
      description: "How fast payers pay.",
    })
  ).id;
  prompts = [];
  replies = [];
  gitPrd = null;
});

const start = async () => (await requestRun(client, { issueId, agent: "requirements", requestedBy: ANA })).id;

describe("the requirements agent", () => {
  it("drafts the PRD from the request as a draft under its own name, and asks its questions", async () => {
    replies = [reply()];
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: true,
      message: "Drafted the PRD with 1 requirement, asked 1 question. Review it, then commit and sign off.",
    });
    expect(prompts[0]!.user).toContain("How fast payers pay.");
    const draft = (await getDraft(client, issueId, "prd"))!;
    expect(draft).toMatchObject({ updatedBy: "agent:requirements", version: 1, committedVersion: null });
    expect(draft.content).toContain("# PRD for GR-1: Payer mart");
    expect(draft.content).toContain("### R1. One row per payer and month");
    expect((await listQuestions(client, issueId)).map((q) => q.question)).toEqual(["Median or average?"]);
  });

  it("redrafts with the answers, records them as settled, and starts from the committed file when there is no draft", async () => {
    gitPrd = {
      content: "# PRD for GR-1: Payer mart\n\n## Requirements\n\n### R1. One row\n\nAccepted when: unique\n",
      sha: "blob1",
    };
    replies = [
      reply({ requirements: [{ id: "R1", text: "One row per payer and month", acceptance: "unique" }] }),
    ];
    await runAgent(deps(), await start());
    expect(prompts[0]!.user).toContain("### R1. One row");
    expect((await getDraft(client, issueId, "prd"))!.baseBlobSha).toBe("blob1");
    const [q] = await listQuestions(client, issueId);
    await answerQuestion(client, ANA, issueId, q!.id, "Median and p90");

    replies = [reply({ questionsSettled: "Median or average? Median and p90.", questions: [] })];
    const second = await start();
    const result = await runAgent(deps(), second);
    expect(result.message).toBe(
      "Drafted the PRD with 2 requirements, recorded 1 answer, no questions left. Review it, then commit and sign off.",
    );
    expect(prompts[1]!.user).toContain(`Q${q!.id}: Median or average?\nAnswer: Median and p90`);
    expect((await listQuestions(client, issueId))[0]!.settledByRunId).toBe(second);
    expect((await getDraft(client, issueId, "prd"))!.content).toContain("Median or average? Median and p90.");
  });

  it("gives the model the real columns of the tables the request names, fully or by their bare name in prod", async () => {
    const calls: string[] = [];
    const workspace = {
      call: async <T>(_m: string, path: string): Promise<T> => {
        calls.push(path);
        if (path.startsWith("/api/2.1/unity-catalog/tables?"))
          return { tables: [{ name: "fact_claim" }, { name: "dim_patient" }] } as T;
        if (path === "/api/2.1/unity-catalog/tables/workspace.dental_claims.fact_claim") {
          return {
            full_name: "workspace.dental_claims.fact_claim",
            comment: "Claims",
            columns: [{ name: "paid_amount", type_text: "double" }],
          } as T;
        }
        throw new Error("not found");
      },
    };
    await createIssue(client, ANA, "acme/analytics", { title: "x", kind: "model" });
    replies = [reply()];
    await client.query("update grain.issue set description = $1 where id = $2", [
      "Use fact_claim and other.schema.missing_table.",
      issueId,
    ]);
    expect((await runAgent(deps({ workspace }), await start())).ok).toBe(true);
    expect(prompts[0]!.user).toContain("workspace.dental_claims.fact_claim: Claims\n- paid_amount double");
    expect(calls).toContain("/api/2.1/unity-catalog/tables/other.schema.missing_table");
    expect(prompts[0]!.user).not.toContain("dim_patient");
  });

  it("does not ask again a question that is still open", async () => {
    replies = [reply({ questions: ["Median or average?", "Which month?"] })];
    await runAgent(deps(), await start());
    replies = [reply({ questions: ["median or average", "Which payers?"] })];
    await runAgent(deps(), await start());
    expect((await listQuestions(client, issueId)).map((q) => q.question)).toEqual([
      "Median or average?",
      "Which month?",
      "Which payers?",
    ]);
  });

  it("tries the model twice, then fails with the reason", async () => {
    replies = ["Sure! Here is your PRD.", reply()];
    expect((await runAgent(deps(), await start())).ok).toBe(true);
    expect(prompts[1]!.user).toContain(
      "Your previous reply could not be used (The model's reply was not JSON.)",
    );
    replies = ["no", "still no"];
    expect(await runAgent(deps(), await start())).toMatchObject({
      ok: false,
      message: "The model did not give a usable PRD after two tries: The model's reply was not JSON.",
    });
  });

  it("will not redraft a signed-off PRD, needs a model, and never overwrites a person's change", async () => {
    expect((await runAgent(deps({ model: null }), await start())).message).toContain(
      "No model is configured",
    );

    const slowModel: ModelProvider = {
      id: "slow",
      async complete() {
        // A person saves the PRD while the agent is waiting for the model.
        await saveDraft(client, ANA, issueId, "prd", 0, "# My own PRD");
        return { text: reply(), model: "slow" };
      },
    };
    const raced = await start();
    expect((await runAgent(deps({ model: slowModel }), raced)).message).toBe(
      "Someone changed the PRD while the agent was drafting. Nothing was overwritten; run the agent again.",
    );
    expect((await getDraft(client, issueId, "prd"))!.content).toBe("# My own PRD");
    expect((await getRun(client, raced))!.status).toBe("failed");

    await approveGate(client, issueId, "prd_signoff", ANA, "", { requirements: [] });
    expect((await runAgent(deps(), await start())).message).toBe(
      "The PRD is signed off, so the agent will not redraft it. Withdraw the sign-off first.",
    );
  });
});
