// What the issue page says about the prod deployment of the merged pull request (decision 69).
import type { DeploymentView } from "./api.ts";

export interface DeploymentLine {
  text: string;
  /** ok: deployed; human: waiting on a person; fail: the deploy failed; muted: waiting on GitHub. */
  tone: "ok" | "human" | "fail" | "muted";
  /** Whether to ask again soon: the merge or the deploy is still to come. */
  pending: boolean;
}

export function deploymentLine(view: DeploymentView): DeploymentLine | null {
  if (!view.pullRequest) return null;
  const d = view.deployment;
  if (!d) {
    if (view.merged === false)
      return {
        text: `Waiting for a person to review and merge pull request #${view.pullRequest.number}. Grain never merges; merging deploys to prod.`,
        tone: "human",
        pending: true,
      };
    return {
      text: view.warning ?? "Checking whether the pull request is merged…",
      tone: "muted",
      pending: view.warning === null,
    };
  }
  const merged = `Merged by ${d.mergedBy} as ${d.mergeCommit.slice(0, 7)}.`;
  switch (d.status) {
    case "waiting":
      return {
        text: `${merged} No "${view.check}" check on the merge commit yet. If none appears, the analytics repo has no deploy workflow (docs/deploy.md, step 11).`,
        tone: "muted",
        pending: true,
      };
    case "running":
      return { text: `${merged} Deploying to prod as the deploy principal…`, tone: "muted", pending: true };
    case "succeeded":
      return { text: `${merged} Deployed to prod, and the models refreshed.`, tone: "ok", pending: false };
    case "failed":
      return {
        text: `${merged} The prod deploy ended with "${d.conclusion ?? "failure"}". Fix it in the analytics repo and run the workflow again; Grain records the next merge.`,
        tone: "fail",
        pending: false,
      };
  }
}
