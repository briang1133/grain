// First-run setup (M6, decision 67). When the analytics repo has no `.grain/grain.yml`, a signed-in
// person answers a few questions on the Setup page and Grain proposes the starter `.grain/` folder
// by pull request: a `grain.yml` written from the answers and checked against the schema, plus the
// starter agents, skills and policy that ship with Grain. Grain never merges it, and never touches a
// repo that already has a config.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Application } from "express";
import { gitPerson, parseGrainConfig, starterConfig, type StarterAnswers } from "@grain/core";
import { recordEvent, type SqlClient } from "@grain/db";
import { GitHubError, type PullRequests, type SpecRepo } from "@grain/github";
import type { ConfigStatus } from "./config-status.ts";
import { BodyError, requestJson, signedInUser } from "./identity.ts";

export const SETUP_BRANCH = "grain/setup";

export interface StarterFile {
  path: string;
  content: string;
}

/** The starter `.grain/` files under `dir` (the folder that holds `.grain/`), except `grain.yml`. */
export function readStarterFiles(dir: string): StarterFile[] {
  const files: StarterFile[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(dir, rel)).toSorted()) {
      const child = `${rel}/${name}`;
      if (statSync(path.join(dir, child)).isDirectory()) walk(child);
      else if (child !== ".grain/grain.yml")
        files.push({ path: child, content: readFileSync(path.join(dir, child), "utf8") });
    }
  };
  walk(".grain");
  return files;
}

export interface SetupApiDeps {
  db: SqlClient;
  databaseReady: () => boolean;
  config: () => Promise<ConfigStatus>;
  specRepo: () => SpecRepo | null;
  pullRequests: () => PullRequests | null;
  starterFiles: () => StarterFile[];
  knownEngines: string[];
}

const FIELDS = [
  "defaultBranch",
  "warehouse",
  "devCatalog",
  "prodCatalog",
  "prodSchema",
  "secretScope",
  "githubAppKey",
] as const;

export function registerSetupRoutes(app: Application, deps: SetupApiDeps): void {
  app.post("/api/setup/starter", (req, res, next) => {
    const user = signedInUser(req.headers);
    if (!user) {
      res.status(401).json({ error: "Not signed in through the workspace." });
      return;
    }
    if (!deps.databaseReady()) {
      res.status(503).json({
        error: "The app database is not ready, so the change could not be recorded. Setup shows why.",
      });
      return;
    }
    void (async () => {
      const status = await deps.config();
      if (status.state === "valid" || status.state === "invalid") {
        res
          .status(409)
          .json({ error: `${status.repo} already has .grain/grain.yml. Change it by pull request there.` });
        return;
      }
      if (status.state !== "not_found") {
        res.status(409).json({ error: "Connect the analytics repo first: Setup shows what is missing." });
        return;
      }
      const repo = deps.specRepo();
      const pulls = deps.pullRequests();
      if (!repo || !pulls) {
        res.status(409).json({ error: "Connect the analytics repo first: Setup shows what is missing." });
        return;
      }
      const body = ((await requestJson(req)) ?? {}) as Record<string, unknown>;
      const answers = { repo: status.repo } as StarterAnswers;
      for (const field of FIELDS) {
        const v = body[field];
        if (typeof v !== "string" || v.length > 200 || (field !== "prodSchema" && !v.trim())) {
          res.status(400).json({ error: `${field} is required.`, field });
          return;
        }
        answers[field] = v;
      }
      const grainYml = starterConfig(answers);
      const parsed = parseGrainConfig(grainYml, { knownEngines: deps.knownEngines });
      if (!parsed.ok) {
        res.status(400).json({
          error: `That config would not be valid: ${parsed.issues.map((i) => (i.path ? `${i.path} ${i.message}` : i.message)).join("; ")}`,
        });
        return;
      }

      const files = [{ path: ".grain/grain.yml", content: grainYml }, ...deps.starterFiles()];
      await repo.ensureBranch(SETUP_BRANCH);
      let written = 0;
      for (const file of files) {
        const existing = await repo.readFile(file.path, SETUP_BRANCH);
        if (existing?.content === file.content) continue;
        const result = await repo.writeFile({
          path: file.path,
          branch: SETUP_BRANCH,
          content: file.content,
          message: `Add ${file.path} (Grain setup)`,
          author: gitPerson(user),
          sha: existing?.sha ?? null,
        });
        if (result.state === "conflict") {
          res
            .status(409)
            .json({ error: `${file.path} changed on ${SETUP_BRANCH} while Grain wrote it. Try again.` });
          return;
        }
        written++;
      }
      const open =
        (await pulls.findOpen(SETUP_BRANCH)) ??
        (await pulls.open({
          head: SETUP_BRANCH,
          base: answers.defaultBranch.trim(),
          title: "Add Grain's .grain folder",
          body: [
            "Grain's Setup page proposes this folder so Grain can work on this repo.",
            "",
            "- `.grain/grain.yml`: written from the answers on the Setup page. It names secrets, never their values.",
            "- `.grain/agents/`: one definition per agent Grain runs. Edit the wording to describe how your team uses each one.",
            "- `.grain/skills/`: starter standards for the standards agent. Change them to match your team.",
            "- `.grain/policy.yml`: the human gates for each risk tier.",
            "",
            "Grain reads these files from the default branch once this is merged. A person must review and merge it; Grain cannot.",
          ].join("\n"),
        }));
      await recordEvent(deps.db, {
        issueId: null,
        actorType: "user",
        actor: user,
        type: "setup.starter_proposed",
        payload: {
          repo: status.repo,
          branch: SETUP_BRANCH,
          pullRequest: open.number,
          files: files.length,
          written,
        },
      });
      res.status(201).json({ pullRequest: { number: open.number, url: open.url }, files: files.length });
    })().catch((err: unknown) => {
      if (err instanceof BodyError) res.status(err.status).json({ error: err.message });
      else if (err instanceof GitHubError) res.status(502).json({ error: err.message });
      else next(err);
    });
  });
}
