import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { listEvents } from "./events.ts";
import { createIssue, getIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { latestRiskScore, recordRiskScore, requiredGates, type RiskScoreInput } from "./risk.ts";
import { stageMoves } from "./stages.ts";
import { runMigrations, type SqlClient } from "./runner.ts";

let client: SqlClient;
let issueId: number;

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
  issueId = (await createIssue(client, "ana@example.com", "acme/a", { title: "Mart", kind: "model" })).id;
});

const score = (tier: RiskScoreInput["tier"]): RiskScoreInput => ({
  issueId,
  tier,
  gates: tier === "low" ? [] : ["approve_pull_request"],
  reasons: [`It is ${tier}.`],
  facts: { downstreamModels: [] },
  policy: { path: ".grain/policy.yml", sha: "a".repeat(40), state: "valid" },
  trigger: "trd_committed",
  actorType: "user",
  scoredBy: "ana@example.com",
});

describe("risk scores", () => {
  it("starts unscored, so the issue stays high risk", async () => {
    expect(await latestRiskScore(client, issueId)).toBeNull();
    expect((await getIssue(client, issueId))?.riskTier).toBe("high");
  });

  it("sets the issue's tier, keeps every score and writes the audit event", async () => {
    const first = await recordRiskScore(client, score("medium"));
    expect(first).toMatchObject({ tier: "medium", previousTier: "high", gates: ["approve_pull_request"] });
    await recordRiskScore(client, {
      ...score("low"),
      trigger: "built",
      actorType: "agent",
      scoredBy: "build-agent",
    });

    expect((await getIssue(client, issueId))?.riskTier).toBe("low");
    expect(await latestRiskScore(client, issueId)).toMatchObject({
      tier: "low",
      previousTier: "medium",
      gates: [],
      reasons: ["It is low."],
      trigger: "built",
      actorType: "agent",
      policy: { state: "valid" },
    });
    const { events } = await listEvents(client, issueId);
    const scored = events.filter((e) => e.type === "risk.scored").map((e) => e.payload);
    expect(scored).toContainEqual(
      expect.objectContaining({ tier: "medium", previous: "high", trigger: "trd_committed" }),
    );
    expect(scored).toContainEqual(expect.objectContaining({ tier: "low", previous: "medium", gates: [] }));
  });

  it("asks for the gates of the latest score, or every gate before the first", async () => {
    const issue = (await getIssue(client, issueId))!;
    expect(await requiredGates(client, issue)).toEqual([
      "approve_design",
      "accept_evidence",
      "approve_pull_request",
    ]);
    await recordRiskScore(client, score("low"));
    expect(await requiredGates(client, (await getIssue(client, issueId))!)).toEqual([]);
  });

  it("lets a low-risk issue start build without an approved design, and stops a high-risk one", async () => {
    const inDesign = { ...(await getIssue(client, issueId))!, stage: "tech_design" as const };
    const toBuild = async () => (await stageMoves(client, inDesign)).find((m) => m.to === "build")!.check;
    expect((await toBuild()).allowed).toBe(false);
    await recordRiskScore(client, score("low"));
    expect(await toBuild()).toEqual({ allowed: true });
  });
});
