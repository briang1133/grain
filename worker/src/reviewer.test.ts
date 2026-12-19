import { PGlite } from "@electric-sql/pglite";
import type { CompletionRequest, ModelProvider } from "@grain/core";
import {
  approveGate,
  createIssue,
  getIssue,
  MIGRATIONS,
  recordPublishedEvidence,
  runMigrations,
  type SqlClient,
} from "@grain/db";
import type { PullRequest, PullRequests } from "@grain/github";
import { beforeEach, describe, expect, it } from "vitest";
import { reviewerAgent } from "./agents/reviewer.ts";
import type { AgentContext } from "./agents/types.ts";

const ANA = "ana@example.com";
const PATCH = "@@ -0,0 +1,3 @@\n+select\n+  sum(paid) / count(*) as avg_paid\n+from fact_claim";

let client: SqlClient;
let issueId: number;
let replies: string[];
let prompts: CompletionRequest[];
let reviews: { number: number; body: string; comments: unknown[] }[];
let steps: string[];
let openPr: PullRequest | null;

const model: ModelProvider = {
  id: "fake",
  async complete(req) {
    prompts.push(req);
    return { text: replies.shift() ?? "nothing", model: "fake-model" };
  },
};
const pulls: PullRequests = {
  merge: async () => ({ merged: false, commit: null, by: null, at: null }),
  checkRun: async () => null,
  findOpen: async () => openPr,
  open: async () => {
    throw new Error("never opens");
  },
  update: async () => {
    throw new Error("never updates");
  },
  files: async () => [{ path: "pipelines/mart.sql", status: "added", patch: PATCH }],
  comment: async (number, review) => {
    reviews.push({ number, ...review });
    return {
      id: 5,
      url: `https://github.com/acme/analytics/pull/${number}#pullrequestreview-5`,
      inline: true,
    };
  },
};

async function context(): Promise<AgentContext> {
  return {
    issue: (await getIssue(client, issueId))!,
    config: { paths: { specs: "specs" } },
    db: client,
    model,
    pullRequests: pulls,
    definition: { name: "reviewer" },
    specs: {
      readFile: async (p: string) =>
        p === "specs/GR-1/evidence.md" ? { content: "# Evidence\nAll tests pass.", sha: "e" } : null,
    },
    progress: async (m: string) => {
      steps.push(m);
    },
  } as unknown as AgentContext;
}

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
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Payer mart", kind: "model" })).id;
  await approveGate(client, issueId, "prd_signoff", ANA, "", {
    requirements: [{ id: "R1", text: "Average paid per claim.", acceptance: "" }],
  });
  replies = [];
  prompts = [];
  reviews = [];
  steps = [];
  openPr = null;
});

describe("the reviewer agent", () => {
  it("asks again when a reply cannot be used", async () => {
    await recordPublishedEvidence(client, {
      issueId,
      by: ANA,
      pullRequest: {
        number: 7,
        url: "https://github.com/acme/analytics/pull/7",
        head: "grain/gr-1",
        base: "main",
      },
      opened: true,
      evidenceCommit: "abc",
      runs: { build: 1, test: 2, diff: 3 },
    });
    openPr = {
      number: 7,
      url: "u",
      state: "open",
      merged: false,
      head: "grain/gr-1",
      base: "main",
      title: "t",
    };
    replies = ["Looks fine.", JSON.stringify({ summary: "Fine.", comments: [] })];
    await reviewerAgent(await context());
    expect(prompts[1]!.user).toContain("The model's reply was not JSON.");
    expect(reviews[0]!.comments).toEqual([]);
  });

  it("refuses an issue without a pull request", async () => {
    await expect(reviewerAgent(await context())).rejects.toThrow(/no pull request yet/);
  });

  it("leaves one review that only comments, with the comments that check out", async () => {
    await recordPublishedEvidence(client, {
      issueId,
      by: ANA,
      pullRequest: {
        number: 7,
        url: "https://github.com/acme/analytics/pull/7",
        head: "grain/gr-1",
        base: "main",
      },
      opened: true,
      evidenceCommit: "abc",
      runs: { build: 1, test: 2, diff: 3 },
    });
    openPr = {
      number: 7,
      url: "u",
      state: "open",
      merged: false,
      head: "grain/gr-1",
      base: "main",
      title: "t",
    };
    replies = [
      JSON.stringify({
        summary: "Adds the mart; R1 is met.",
        comments: [
          {
            file: "pipelines/mart.sql",
            line: 2,
            quote: "sum(paid) / count(*)",
            body: "Integer division if paid is an integer.",
          },
          { file: "pipelines/mart.sql", line: 9, quote: "nowhere", body: "Dropped." },
        ],
      }),
    ];
    const result = await reviewerAgent(await context());
    expect(prompts[0]!.user).toContain("R1: Average paid per claim.");
    expect(prompts[0]!.user).toContain("All tests pass.");
    expect(prompts).toHaveLength(1);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.comments).toEqual([
      { path: "pipelines/mart.sql", line: 2, body: "Integer division if paid is an integer." },
    ]);
    expect(reviews[0]!.body).toMatch(
      /^Adds the mart; R1 is met\.\n\n_First review by Grain's reviewer agent/,
    );
    expect(result.summary).toBe(
      "Reviewed pull request #7 with 1 comment on the changed lines: https://github.com/acme/analytics/pull/7#pullrequestreview-5",
    );
  });
});
