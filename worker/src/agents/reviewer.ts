// The reviewer agent (M2, decision 66): the first review on an issue's pull request, as comments.
// It reads the pull request's changes against the signed-off requirements and the evidence pack, and
// leaves one review on GitHub that only comments: a summary, and inline comments on lines the pull
// request adds. It never approves, requests changes, pushes or merges; a person reviews and merges.
import { randomBytes } from "node:crypto";
import { readReviewReply, reviewPrompt, specPath, type ReviewComment } from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import { issuePullRequest, lastPrdSignOff } from "@grain/db";
import type { AgentCode } from "./types.ts";

const ATTEMPTS = 2;

export const reviewerAgent: AgentCode = async (ctx) => {
  const { issue, config, db, model, progress, definition, pullRequests } = ctx;
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (!model)
    throw new Error(
      "No model is configured for the app, so the reviewer agent cannot read the code. See Setup.",
    );
  if (!pullRequests) throw new Error("The worker cannot reach the analytics repo's pull requests.");
  const recorded = await issuePullRequest(db, issue.id);
  if (!recorded)
    throw new Error("The issue has no pull request yet. Accept the evidence and open it from Verify first.");
  const branch = issue.branch ?? issueBranch(issue.key);
  const open = await pullRequests.findOpen(branch);
  if (!open || open.number !== recorded.number) {
    throw new Error(`Pull request #${recorded.number} is no longer open, so there is nothing to review.`);
  }

  const files = await pullRequests.files(open.number);
  if (files.length === 0) throw new Error(`Pull request #${open.number} changes no files.`);
  const signOff = await lastPrdSignOff(db, issue.id);
  const evidence = await ctx.specs.readFile(specPath(config.paths.specs, issue.key, "evidence"), branch);
  await progress(
    `Read pull request #${open.number}: ${files.length} changed ${files.length === 1 ? "file" : "files"}, ${signOff?.requirements.length ?? 0} signed-off requirements${evidence ? " and the evidence pack" : ", no evidence pack"}`,
    { pullRequest: open.number, files: files.map((f) => f.path) },
  );

  let feedback: string[] = [];
  let review: { summary: string; comments: ReviewComment[] } | null = null;
  for (let attempt = 1; attempt <= ATTEMPTS && !review; attempt++) {
    const reply = await model.complete(
      reviewPrompt(
        {
          issue: { key: issue.key, title: issue.title },
          requirements: signOff?.requirements ?? [],
          evidence: evidence?.content ?? "",
          files,
          feedback,
        },
        randomBytes(9).toString("hex"),
      ),
    );
    const read = readReviewReply(reply.text, files);
    if (!read.ok) {
      feedback = [read.error];
      await progress(`The model's review could not be used: ${read.error}`);
      continue;
    }
    // A usable reply is kept; a comment in it that does not check out is left out, not asked again.
    review = { summary: read.summary, comments: read.comments };
    if (read.problems.length > 0) {
      await progress(
        `Left out ${read.problems.length} comment(s) that do not point at a line the pull request adds`,
        {
          problems: read.problems,
        },
      );
    }
  }
  if (!review) throw new Error(`The model did not give a usable review: ${feedback.join(" ")}`);

  const body = [
    review.summary,
    "",
    `_First review by Grain's reviewer agent for ${issue.key}. It comments only: a person reviews, approves and merges._`,
  ].join("\n");
  const made = await pullRequests.comment(open.number, { body, comments: review.comments });
  const n = review.comments.length;
  await progress(`Left the review on pull request #${open.number}`, {
    reviewId: made.id,
    url: made.url,
    comments: n,
    inline: made.inline,
  });
  const where =
    n === 0
      ? "with no line comments"
      : `with ${n} ${n === 1 ? "comment" : "comments"}${made.inline ? " on the changed lines" : " in its body"}`;
  return { summary: `Reviewed pull request #${open.number} ${where}: ${made.url}` };
};
