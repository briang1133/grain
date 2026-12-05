import type { AddressInfo } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { emptyPrd, type Prd } from "@grain/core/documents";
import { createIssue, MIGRATIONS, runMigrations, type SqlClient } from "@grain/db";
import type { SpecRepo, WriteRequest } from "@grain/github";
import { ModelError, type CompletionRequest, type ModelProvider } from "@grain/core";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerDocumentRoutes } from "./documents-api.ts";

const ANA = "ana@example.com";
let base: string;
let close: () => void;
let git: ReturnType<typeof memoryRepo>;
let model: ModelProvider | null;
let prompts: CompletionRequest[];
let dbHandle: PGlite;

/** The analytics repo in memory: branches, files with blob SHAs, and the commits made. */
function memoryRepo() {
  const branches = new Set(["main"]);
  const files = new Map<string, { content: string; sha: string }>();
  const commits: WriteRequest[] = [];
  let n = 0;
  const sha = () => (++n).toString(16).padStart(40, "0");
  const repo: SpecRepo = {
    async readFile(path, branch) {
      return files.get(`${branch}:${path}`) ?? null;
    },
    async listFiles() {
      return [];
    },
    async ensureBranch(branch) {
      if (branches.has(branch)) return { created: false };
      branches.add(branch);
      for (const [k, v] of files) if (k.startsWith("main:")) files.set(k.replace("main:", `${branch}:`), v);
      return { created: true };
    },
    async writeFile(request) {
      const key = `${request.branch}:${request.path}`;
      if ((files.get(key)?.sha ?? null) !== request.sha) return { state: "conflict" };
      const blob = sha();
      files.set(key, { content: request.content, sha: blob });
      commits.push(request);
      return { state: "committed", commitSha: sha(), blobSha: blob, commitUrl: "https://example.com/c" };
    },
  };
  return { repo, branches, files, commits, sha };
}

beforeEach(async () => {
  const db = new PGlite();
  dbHandle = db;
  const client: SqlClient = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      return { rows: (await db.query<T>(text, params)).rows };
    },
  };
  await runMigrations(client, MIGRATIONS);
  await createIssue(client, ANA, "acme/analytics", { title: "Payer mart", kind: "model" });
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  git = memoryRepo();
  prompts = [];
  model = {
    id: "fake:model",
    async complete(request) {
      prompts.push(request);
      return {
        text: "```\n## Business case\nFinance cannot compare payers, so analysts rebuild it monthly.\n```",
        model: "fake",
      };
    },
  };
  registerDocumentRoutes(app, {
    db: client,
    databaseReady: () => true,
    specsDir: async () => "specs",
    specRepo: () => git.repo,
    model: () => model,
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterEach(() => close());

const call = async (method: string, path: string, body?: unknown, user: string | null = ANA) => {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(user ? { "x-forwarded-email": user } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const prd: Prd = {
  ...emptyPrd(),
  businessCase: "Finance cannot compare payers.",
  requirements: [{ id: "R1", text: "One row per payer", acceptance: "no duplicates", notes: "" }],
};

describe("PRD API", () => {
  it("starts with an empty PRD at the issue's spec path", async () => {
    const res = await call("GET", "/api/issues/GR-1/prd");
    expect(res.body).toMatchObject({ path: "specs/GR-1/prd.md", source: "new", draft: null });
    expect(res.body.markdown).toBe(
      "# PRD for GR-1: Payer mart\n\n## Business case\n\n## Users and decisions\n\n## Metric definition\n\n## Requirements\n\n## Out of scope\n\n## Questions settled\n",
    );
  });

  it("saves a draft as Markdown and returns it parsed, with its problems", async () => {
    const saved = await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd });
    expect(saved).toMatchObject({
      status: 200,
      body: { source: "draft", draft: { version: 1, updatedBy: ANA } },
    });
    expect(saved.body.markdown).toContain("### R1. One row per payer\n\nAccepted when: no duplicates");
    expect((saved.body.prd as Prd).requirements).toEqual(prd.requirements);
    expect((saved.body.problems as { at: string }[]).map((p) => p.at)).toEqual([
      "users",
      "metric",
      "outOfScope",
      "questions",
    ]);
    expect((await call("GET", "/api/issues/GR-1/prd")).body).toMatchObject({
      source: "draft",
      draft: { version: 1 },
    });
  });

  it("returns 409 with the current draft when a save is stale", async () => {
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd });
    await call("PUT", "/api/issues/GR-1/prd", { version: 1, prd: { ...prd, businessCase: "Newer" } });
    const stale = await call("PUT", "/api/issues/GR-1/prd", { version: 1, prd });
    expect(stale.status).toBe(409);
    expect(stale.body.current).toMatchObject({ prd: { businessCase: "Newer" }, draft: { version: 2 } });
  });

  it("rejects malformed PRDs and fields that are not part of one", async () => {
    expect(
      (await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd: { ...prd, owner: "x" } })).status,
    ).toBe(400);
    const badId = { ...prd, requirements: [{ id: "X1", text: "t", acceptance: "a", notes: "" }] };
    expect((await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd: badId })).body.error).toMatch(/R1/);
    expect((await call("PUT", "/api/issues/GR-1/prd", { prd })).status).toBe(400);
  });

  it("requires a signed-in user and an existing issue", async () => {
    expect((await call("GET", "/api/issues/GR-1/prd", undefined, null)).status).toBe(401);
    expect((await call("GET", "/api/issues/GR-2/prd")).status).toBe(404);
  });
});

describe("TRD API", () => {
  it("starts empty and carries nothing until the PRD has requirements", async () => {
    const res = await call("GET", "/api/issues/GR-1/trd");
    expect(res.body).toMatchObject({ path: "specs/GR-1/trd.md", source: "new", prdRequirements: [] });
  });

  it("returns the PRD's requirements and checks the carried criteria against them", async () => {
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd });
    const before = await call("GET", "/api/issues/GR-1/trd");
    expect(before.body.prdRequirements).toEqual([
      { id: "R1", text: "One row per payer", acceptance: "no duplicates" },
    ]);
    expect((before.body.problems as { message: string }[]).map((p) => p.message)).toContain(
      "R1 is in the PRD but not carried into the TRD.",
    );

    const trd = {
      summary: "A mart.",
      criteria: before.body.prdRequirements,
      changes: "- new mart [R1]",
      verification: "- unique key [R1]",
      maintenance: "Data team owns it.",
      decisions: "None.",
      tasks: "1. Build it",
      extra: [],
    };
    const saved = await call("PUT", "/api/issues/GR-1/trd", { version: 0, trd });
    expect(saved).toMatchObject({
      status: 200,
      body: { source: "draft", problems: [], draft: { version: 1 } },
    });
    expect(saved.body.markdown).toContain("- R1. One row per payer\n  Accepted when: no duplicates");
  });

  it("keeps the PRD and TRD drafts separate and validates the TRD shape", async () => {
    expect((await call("PUT", "/api/issues/GR-1/trd", { version: 0, trd: { summary: "x" } })).status).toBe(
      400,
    );
    expect((await call("PUT", "/api/issues/GR-1/trd", { version: 0, prd })).status).toBe(400);
    expect((await call("GET", "/api/issues/GR-1/prd")).body.source).toBe("new");
  });
});

describe("committing documents", () => {
  it("commits the saved draft to the issue's branch with the engineer as author, and logs it", async () => {
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd });
    const committed = await call("POST", "/api/issues/GR-1/prd/commit", { version: 1 });
    expect(committed).toMatchObject({
      status: 200,
      body: { commit: { branch: "grain/gr-1", uncommitted: false, lastCommit: { by: ANA } } },
    });
    expect(git.commits).toHaveLength(1);
    expect(git.commits[0]).toMatchObject({
      path: "specs/GR-1/prd.md",
      branch: "grain/gr-1",
      // Never the email address: the analytics repo may be public (decision 59).
      author: { name: "ana", email: "ana@people.grain.invalid" },
      sha: null,
    });
    expect(git.files.get("grain/gr-1:specs/GR-1/prd.md")!.content).toContain("### R1. One row per payer");
    expect(git.branches.has("main")).toBe(true);
    expect([...git.files.keys()].some((k) => k.startsWith("main:"))).toBe(false);
    const { rows } = await dbHandle.query<{ type: string }>(
      "select type from grain.event where type = 'document.committed'",
    );
    expect(rows).toHaveLength(1);
  });

  it("marks later edits as uncommitted and commits them as an update to the same file", async () => {
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd });
    await call("POST", "/api/issues/GR-1/prd/commit", { version: 1 });
    const edited = await call("PUT", "/api/issues/GR-1/prd", { version: 1, prd: { ...prd, metric: "Days" } });
    expect(edited.body).toMatchObject({ commit: { uncommitted: true } });
    await call("POST", "/api/issues/GR-1/prd/commit", { version: 2 });
    expect(git.commits[1]!.sha).not.toBeNull();
    expect(git.files.get("grain/gr-1:specs/GR-1/prd.md")!.content).toContain("Days");
  });

  it("loads the committed file from Git when there is no draft", async () => {
    git.branches.add("grain/gr-1");
    git.files.set("grain/gr-1:specs/GR-1/prd.md", {
      content: "## Business case\n\nFrom Git\n",
      sha: "a".repeat(40),
    });
    const res = await call("GET", "/api/issues/GR-1/prd");
    expect(res.body).toMatchObject({
      source: "git",
      baseBlobSha: "a".repeat(40),
      prd: { businessCase: "From Git" },
    });
    const saved = await call("PUT", "/api/issues/GR-1/prd", { version: 0, base: "a".repeat(40), prd });
    expect(saved.status).toBe(200);
    expect((await call("POST", "/api/issues/GR-1/prd/commit", { version: 1 })).status).toBe(200);
  });

  it("never overwrites a file changed in Git since the draft began, and lets the engineer choose", async () => {
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd });
    await call("POST", "/api/issues/GR-1/prd/commit", { version: 1 });
    git.files.set("grain/gr-1:specs/GR-1/prd.md", {
      content: "## Business case\n\nEdited on GitHub\n",
      sha: "f".repeat(40),
    });
    await call("PUT", "/api/issues/GR-1/prd", { version: 1, prd: { ...prd, metric: "Mine" } });
    const clash = await call("POST", "/api/issues/GR-1/prd/commit", { version: 2 });
    expect(clash).toMatchObject({
      status: 409,
      body: { gitChanged: true, git: { markdown: expect.stringContaining("Edited on GitHub") } },
    });
    expect(git.files.get("grain/gr-1:specs/GR-1/prd.md")!.content).toContain("Edited on GitHub");

    const kept = await call("POST", "/api/issues/GR-1/prd/rebase", { version: 2, keep: "mine" });
    expect(kept).toMatchObject({
      status: 200,
      body: { baseBlobSha: "f".repeat(40), prd: { metric: "Mine" } },
    });
    expect((await call("POST", "/api/issues/GR-1/prd/commit", { version: 3 })).status).toBe(200);
    expect(git.files.get("grain/gr-1:specs/GR-1/prd.md")!.content).toContain("Mine");
  });

  it("can take the Git version instead", async () => {
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd });
    await call("POST", "/api/issues/GR-1/prd/commit", { version: 1 });
    git.files.set("grain/gr-1:specs/GR-1/prd.md", {
      content: "## Business case\n\nEdited on GitHub\n",
      sha: "f".repeat(40),
    });
    const taken = await call("POST", "/api/issues/GR-1/prd/rebase", { version: 1, keep: "git" });
    expect(taken.body).toMatchObject({
      prd: { businessCase: "Edited on GitHub" },
      commit: { uncommitted: true },
    });
  });

  it("refuses to commit a stale version, nothing at all, or without a repo", async () => {
    expect((await call("POST", "/api/issues/GR-1/prd/commit", { version: 0 })).status).toBe(409);
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd });
    await call("PUT", "/api/issues/GR-1/prd", { version: 1, prd: { ...prd, metric: "x" } });
    expect((await call("POST", "/api/issues/GR-1/prd/commit", { version: 1 })).status).toBe(409);
    expect(git.commits).toHaveLength(0);
  });

  it("rejects a malformed base blob", async () => {
    expect((await call("PUT", "/api/issues/GR-1/prd", { version: 0, base: "../x", prd })).status).toBe(400);
  });
});

describe("revise with agent", () => {
  const ask = (body: Record<string, unknown>) => call("POST", "/api/issues/GR-1/prd/revise", body);

  it("returns the revised section, cleaned, and logs the agent action", async () => {
    const res = await ask({
      section: "businessCase",
      instruction: "One sentence.",
      text: "Finance cannot compare payers. Analysts rebuild it.",
    });
    expect(res).toMatchObject({
      status: 200,
      body: {
        section: "businessCase",
        text: "Finance cannot compare payers, so analysts rebuild it monthly.",
        model: "fake:model",
      },
    });
    expect(prompts[0]!.user).toContain("Section: Business case\nInstruction: One sentence.");
    const { rows } = await dbHandle.query<{
      actor_type: string;
      actor: string;
      type: string;
      payload: Record<string, unknown>;
    }>("select actor_type, actor, type, payload from grain.event where type like 'agent.%'");
    expect(rows).toEqual([
      {
        actor_type: "agent",
        actor: "revise-agent",
        type: "agent.revised_section",
        payload: expect.objectContaining({
          doc: "prd",
          section: "businessCase",
          instruction: "One sentence.",
          requested_by: ANA,
          model: "fake:model",
        }),
      },
    ]);
  });

  it("saves nothing: the editor puts the result in the section as a draft", async () => {
    await ask({ section: "businessCase", instruction: "x", text: "t" });
    expect((await call("GET", "/api/issues/GR-1/prd")).body.source).toBe("new");
  });

  it("revises prose sections only, of the document named", async () => {
    expect((await ask({ section: "requirements", instruction: "x", text: "t" })).status).toBe(400);
    expect(
      (
        await call("POST", "/api/issues/GR-1/trd/revise", {
          section: "verification",
          instruction: "x",
          text: "t",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call("POST", "/api/issues/GR-1/trd/revise", {
          section: "businessCase",
          instruction: "x",
          text: "t",
        })
      ).status,
    ).toBe(400);
  });

  it("logs a failed call and reports it without the provider's details", async () => {
    model = {
      id: "fake:model",
      complete: async () => {
        throw new ModelError("The model m refused the request (HTTP 429).");
      },
    };
    const res = await ask({ section: "metric", instruction: "x", text: "t" });
    expect(res).toMatchObject({
      status: 502,
      body: { error: "The model m refused the request (HTTP 429)." },
    });
    const { rows } = await dbHandle.query<{ type: string }>(
      "select type from grain.event where type like 'agent.%'",
    );
    expect(rows.map((r) => r.type)).toEqual(["agent.revise_failed"]);
  });

  it("explains when no model is configured, and checks the request", async () => {
    model = null;
    expect((await ask({ section: "metric", instruction: "x", text: "t" })).status).toBe(409);
    expect((await ask({ section: "metric", instruction: "", text: "t" })).status).toBe(400);
  });
});

const trdFor = (criteria: unknown) => ({
  summary: "A mart.",
  criteria,
  changes: "- new mart [R1, R3]\n- fact excludes voids [R2]",
  verification: "- unique key [R1]\n- reconciliation [R2]\n- spot check [R3]",
  maintenance: "Data team.",
  decisions: "None.",
  tasks: "1. Build",
  extra: [],
});

describe("requirement coverage", () => {
  const three: Prd = {
    ...emptyPrd(),
    businessCase: "b",
    users: "u",
    metric: "m",
    outOfScope: "o",
    questions: "q",
    requirements: [
      { id: "R1", text: "One row per payer", acceptance: "no duplicates", notes: "" },
      { id: "R2", text: "Voids excluded", acceptance: "counts match", notes: "" },
      { id: "R3", text: "Median days", acceptance: "spot check", notes: "" },
    ],
  };
  const signOff = async () => {
    const prdView = await call("GET", "/api/issues/GR-1/prd");
    const requirements = (prdView.body.prd as Prd).requirements.map(({ id, text, acceptance }) => ({
      id,
      text,
      acceptance,
    }));
    for (const gate of ["prd_signoff", "approve_design"]) {
      await dbHandle.query(
        "insert into grain.gate (issue_id, gate_type, decision, actor_type, decided_by, snapshot) values (1, $1, 'approved', 'user', $2, $3)",
        [gate, ANA, gate === "prd_signoff" ? JSON.stringify({ requirements }) : null],
      );
    }
  };

  it("shows all three requirements covered by the TRD (acceptance criterion 1)", async () => {
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd: three });
    const carried = (await call("GET", "/api/issues/GR-1/trd")).body.prdRequirements;
    await call("PUT", "/api/issues/GR-1/trd", { version: 0, trd: trdFor(carried) });
    const res = await call("GET", "/api/issues/GR-1/coverage");
    expect((res.body.requirements as { id: string; state: string }[]).map((r) => [r.id, r.state])).toEqual([
      ["R1", "covered"],
      ["R2", "covered"],
      ["R3", "covered"],
    ]);
  });

  it("marks coverage stale and clears design approval only when a signed-off requirement changes (criterion 2)", async () => {
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd: three });
    const carried = (await call("GET", "/api/issues/GR-1/trd")).body.prdRequirements;
    await call("PUT", "/api/issues/GR-1/trd", { version: 0, trd: trdFor(carried) });
    await signOff();

    const edited = {
      ...three,
      requirements: three.requirements.map((r) =>
        r.id === "R2" ? { ...r, acceptance: "counts match after exclusions" } : r,
      ),
    };
    const saved = await call("PUT", "/api/issues/GR-1/prd", { version: 1, prd: edited });
    expect(saved.body.cleared).toEqual(["approve_design"]);

    const res = await call("GET", "/api/issues/GR-1/coverage");
    expect((res.body.requirements as { id: string; state: string }[]).map((r) => [r.id, r.state])).toEqual([
      ["R1", "covered"],
      ["R2", "stale"],
      ["R3", "covered"],
    ]);
    expect(res.body.signedOff).toMatchObject({ by: ANA });
    const { rows } = await dbHandle.query<{ payload: Record<string, unknown> }>(
      "select payload from grain.event where type = 'gates.cleared'",
    );
    expect(rows).toEqual([
      {
        payload: {
          gates: ["approve_design"],
          reason: "R2 changed after the PRD was signed off",
          changed: ["R2"],
        },
      },
    ]);
  });

  it("clears nothing when an edit leaves the signed-off requirements as they were", async () => {
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd: three });
    await signOff();
    const saved = await call("PUT", "/api/issues/GR-1/prd", {
      version: 1,
      prd: { ...three, businessCase: "Reworded." },
    });
    expect(saved.body.cleared).toEqual([]);
  });
});
