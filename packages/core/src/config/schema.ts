// Schema for `.grain/grain.yml` in a team's analytics repo (docs/architecture.md).
// The file is data from the analytics repo: it is validated strictly and never executed.
import { z } from "zod";

/** A path inside the analytics repo: relative, no `..`, no backslashes. */
const repoPath = z
  .string()
  .min(1)
  .refine((p) => !p.startsWith("/") && !p.split("/").includes("..") && !p.includes("\\"), {
    message: "must be a relative path inside the analytics repo, without '..'",
  });

/** Unity Catalog object names as Grain uses them: lowercase letters, digits and underscores. */
const ucName = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{0,254}$/,
    "must be lowercase letters, digits and underscores, starting with a letter",
  );

// Shapes that suggest someone pasted a credential instead of a secret's name.
const SECRET_VALUE_SHAPES = [
  /-----BEGIN/,
  /^dapi[0-9a-f]{16,}/,
  /^gh[pousr]_[A-Za-z0-9]{20,}/,
  /^sk-[A-Za-z0-9-]{20,}/,
];

/** The name of a secret in a Databricks secret scope. Never the secret's value. */
const secretName = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,128}$/, "must be the name of a secret in the scope, not its value")
  .refine((v) => !SECRET_VALUE_SHAPES.some((shape) => shape.test(v)), {
    message: "looks like a secret value; put the value in the secret scope and reference its name here",
  });

export const grainConfigSchema = z.strictObject({
  platform: z.literal("databricks"),
  app_database: z
    .string()
    .regex(/^lakebase:\/\/[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/, "must look like lakebase://<project>/<branch>")
    .optional(),
  analytical: z.strictObject({
    dev_catalog: ucName,
    prod_catalog: ucName,
    warehouse: z.string().min(1),
  }),
  engine: z.string().min(1),
  git: z.strictObject({
    provider: z.literal("github"),
    repo: z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, "must be owner/name"),
    default_branch: z.string().min(1).default("main"),
  }),
  secrets: z.strictObject({
    scope: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/, "must be a secret scope name"),
    github_app_key: secretName,
    model_api_key: secretName.optional(),
  }),
  policy: repoPath.default(".grain/policy.yml"),
  paths: z
    .strictObject({
      specs: repoPath.default("specs"),
      pipelines: repoPath.default("pipelines"),
      metric_views: repoPath.default("metric_views"),
      dashboards: repoPath.default("dashboards"),
    })
    .prefault({}),
});

export type GrainConfig = z.output<typeof grainConfigSchema>;
