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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A group, as Unity Catalog and the Permissions API name it. Grain grants access to groups only,
 * never to individual users or service principals (decision 82).
 */
export const groupName = z
  .string()
  .refine(
    (v) => !v.includes("@"),
    "must be a group's name, not a user's email: Grain grants access to groups only",
  )
  .refine(
    (v) => !UUID.test(v),
    "must be a group's name, not a service principal's ID: Grain grants access to groups only",
  )
  .refine((v) => /^[A-Za-z0-9._+\- ]{1,255}$/.test(v), "must be a group's name")
  .refine((v) => v.trim() === v, "must not start or end with a space");

/**
 * Where dev and prod live (issue #11). They may differ by catalog, by schema, or both.
 * Agents always build in a per-issue dev schema, `<schema_prefix>_<issue>`, never a shared one.
 */
const environmentsSchema = z
  .strictObject({
    dev: z.strictObject({
      catalog: ucName,
      schema_prefix: ucName.max(200).default("grain_dev"),
      /**
       * Groups whose members review dev builds (decisions 81 and 82). Each issue's dev schema grants
       * them USE SCHEMA and SELECT, and each dev dashboard CAN EDIT, so they can open what the agents
       * built. Dev views read prod as Grain, so name only groups whose members may read prod.
       */
      reader_groups: z.array(groupName).max(50).default([]),
    }),
    prod: z.strictObject({
      catalog: ucName,
      /** Set when prod assets live in one schema, for example when dev and prod share a catalog. */
      schema: ucName.optional(),
    }),
  })
  .superRefine((env, ctx) => {
    if (env.dev.catalog !== env.prod.catalog) return;
    const prefix = env.dev.schema_prefix;
    if (!env.prod.schema) {
      ctx.addIssue({
        code: "custom",
        path: ["prod", "schema"],
        message:
          "is required when dev and prod share a catalog, so per-issue dev schemas cannot land on prod",
      });
    } else if (env.prod.schema === prefix || env.prod.schema.startsWith(`${prefix}_`)) {
      ctx.addIssue({
        code: "custom",
        path: ["prod", "schema"],
        message: `must not start with the dev schema prefix "${prefix}" when dev and prod share a catalog`,
      });
    }
  });

export const grainConfigSchema = z.strictObject({
  platform: z.literal("databricks"),
  app_database: z
    .string()
    .regex(/^lakebase:\/\/[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/, "must look like lakebase://<project>/<branch>")
    .optional(),
  analytical: z.strictObject({
    warehouse: z.string().min(1),
    environments: environmentsSchema,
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
      /** Model tests: kept apart from pipelines, whose every file is pipeline source. */
      model_tests: repoPath.default("tests/models"),
      /** Bundle resource files. */
      resources: repoPath.default("resources"),
      metric_views: repoPath.default("metric_views"),
      dashboards: repoPath.default("dashboards"),
    })
    .prefault({}),
});

export type GrainConfig = z.output<typeof grainConfigSchema>;
export type Environments = GrainConfig["analytical"]["environments"];
