// Scoring an issue from the analytics repo (M5 task 3): the TRD on the issue's branch says what
// changes, the policy on the default branch says how to score it, and the repo on both branches
// says what reads what. Shared by the app (when a TRD is committed, or a person asks) and the
// worker (after a build).
import type { GrainConfig } from "../config/schema.ts";
import { parsePolicy, policyGates, type Policy } from "../config/policy.ts";
import { dashboardBlocks, layoutBlocks, metricViewBlocks } from "../documents/layouts.ts";
import type { Engine, EngineContext } from "../engine.ts";
import { DEFAULT_POLICY_GATES, type PolicyGate } from "../issues/transitions.ts";
import { repoLineage, type LineageNode } from "./lineage.ts";
import { riskFacts, scoreRisk, type ChangedAsset, type RiskFacts, type RiskScore } from "./score.ts";

/** The analytics repo by branch. `SpecRepo` from @grain/github fits. */
export interface RiskRepo {
  readFile(path: string, branch: string): Promise<{ content: string; sha: string } | null>;
  listFiles(dir: string, branch: string): Promise<string[]>;
}

/** What the TRD's layouts and specs change. */
export function changedAssets(trdMarkdown: string): ChangedAsset[] {
  const changed: ChangedAsset[] = [];
  for (const { layout } of layoutBlocks(trdMarkdown)) {
    if (layout)
      changed.push({
        kind: "model",
        name: layout.name,
        layer: layout.layer,
        sensitivity: layout.sensitivity,
      });
  }
  for (const { layout } of metricViewBlocks(trdMarkdown)) {
    if (layout) changed.push({ kind: "metric_view", name: layout.name });
  }
  for (const { spec } of dashboardBlocks(trdMarkdown)) {
    if (spec) changed.push({ kind: "dashboard", name: spec.name });
  }
  return changed;
}

export interface RiskAssessment extends RiskScore {
  /** The gates the policy asks for at this tier; every gate when there is no valid policy. */
  gates: PolicyGate[];
  facts: RiskFacts;
  policy: { path: string; sha: string | null; state: "valid" | "not_found" | "invalid"; problems: string[] };
}

/**
 * Score an issue. The policy is always read from the default branch, so an issue's branch cannot
 * change how it is scored; lineage is read from both branches and merged, so removing a reader on
 * the branch does not lower the score.
 */
export async function assessRisk(input: {
  repo: RiskRepo;
  config: GrainConfig;
  engine: Pick<Engine, "lineage">;
  branch: string;
  trdMarkdown: string;
}): Promise<RiskAssessment> {
  const { repo, config, engine, branch } = input;
  const main = config.git.default_branch;

  const file = await repo.readFile(config.policy, main);
  let policy: Policy | null = null;
  let problems: string[] = [];
  if (file) {
    const parsed = parsePolicy(file.content);
    if (parsed.ok) policy = parsed.policy;
    else problems = parsed.issues.map((i) => (i.path ? `${i.path} ${i.message}` : i.message));
  }

  const lineage: LineageNode[] = [];
  for (const ref of new Set([main, branch])) {
    const ctx: EngineContext = {
      paths: {
        pipelines: config.paths.pipelines,
        modelTests: config.paths.model_tests,
        resources: config.paths.resources,
      },
      files: {
        readFile: async (path) => (await repo.readFile(path, ref))?.content ?? null,
        listFiles: (dir) => repo.listFiles(dir, ref),
      },
    };
    lineage.push(
      ...(await repoLineage(engine, ctx, {
        metricViews: config.paths.metric_views,
        dashboards: config.paths.dashboards,
      })),
    );
  }

  const facts = riskFacts(changedAssets(input.trdMarkdown), lineage);
  const score = scoreRisk(policy, facts);
  return {
    ...score,
    gates: policy ? policyGates(policy, score.tier) : [...DEFAULT_POLICY_GATES.high],
    facts,
    policy: {
      path: config.policy,
      sha: file?.sha ?? null,
      state: policy ? "valid" : file ? "invalid" : "not_found",
      problems,
    },
  };
}
