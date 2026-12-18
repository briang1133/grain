// /api/catalog (M6): the agents Grain has code for, each with its definition from the analytics
// repo's default branch (or why it cannot be used), and the team's skills with their rules. Read
// only: the files are changed by pull request in the analytics repo.
import type { Application } from "express";
import {
  GRAIN_AGENTS,
  loadAgentDefinition,
  loadSkills,
  type AgentDefinition,
  type AgentProblem,
  type AgentStage,
  type ConfigSource,
  type Skill,
  type SkillProblem,
} from "@grain/core";
import { signedInUser } from "./identity.ts";

export interface CatalogAgent {
  name: string;
  stage: AgentStage;
  state: "ready" | "missing" | "invalid";
  definition: AgentDefinition | null;
  problems: AgentProblem[];
}

export type Catalog =
  | { state: "not_configured" }
  | { state: "unreachable"; source: string; error: string }
  | {
      state: "loaded";
      source: string;
      agents: CatalogAgent[];
      skills: Skill[];
      skillProblems: SkillProblem[];
    };

export async function loadCatalog(source: ConfigSource): Promise<Catalog> {
  try {
    const [agents, skills] = await Promise.all([
      Promise.all(
        GRAIN_AGENTS.map(async ({ name, stage }): Promise<CatalogAgent> => {
          const loaded = await loadAgentDefinition(source, name);
          if (loaded.ok)
            return { name, stage, state: "ready", definition: loaded.definition, problems: loaded.problems };
          return {
            name,
            stage,
            state: loaded.reason === "not_found" ? "missing" : "invalid",
            definition: null,
            problems: loaded.problems,
          };
        }),
      ),
      loadSkills(source),
    ]);
    return {
      state: "loaded",
      source: source.label,
      agents,
      skills: skills.skills,
      skillProblems: skills.problems,
    };
  } catch (err) {
    return { state: "unreachable", source: source.label, error: (err as Error).message };
  }
}

export function registerCatalogRoutes(app: Application, source: () => ConfigSource | null): void {
  // The repo rarely changes under a person reading the page; read it at most every 30 seconds.
  let cached: { at: number; catalog: Catalog } | null = null;
  app.get("/api/catalog", (req, res, next) => {
    if (!signedInUser(req.headers)) {
      res.status(401).json({ error: "Not signed in through the workspace." });
      return;
    }
    const from = source();
    if (!from) {
      res.json({ state: "not_configured" } satisfies Catalog);
      return;
    }
    if (cached && Date.now() - cached.at < 30_000) {
      res.json(cached.catalog);
      return;
    }
    loadCatalog(from)
      .then((catalog) => {
        if (catalog.state === "loaded") cached = { at: Date.now(), catalog };
        res.json(catalog);
      })
      .catch(next);
  });
}
