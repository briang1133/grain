export * from "./markdown.ts";
export * from "./prd.ts";

/** Where an issue's spec files live in the analytics repo. */
export const specPath = (specsDir: string, issueKey: string, doc: "prd" | "trd" | "evidence") =>
  `${specsDir.replace(/\/+$/, "")}/${issueKey}/${doc}.md`;
export * from "./trd.ts";
export * from "./revise.ts";
export * from "./coverage.ts";
export * from "./draft-prd.ts";
export * from "./layouts.ts";
export * from "./draft-trd.ts";
export * from "./build-query.ts";
export * from "./evidence.ts";
export * from "./standards.ts";
export * from "./fix.ts";
export * from "./review.ts";
export * from "./dashboard-edit.ts";
