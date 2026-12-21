// Lakeflow declarative pipelines engine: the only engine in the MVP (decision 6; issue #25,
// decisions 42 and 46).
import type { Engine } from "@grain/core";
import { buildModels } from "./build.ts";
import { describeModel, modelLineage } from "./describe.ts";
import { diffModels } from "./diff.ts";
import { deployResources } from "./resources.ts";
import { teardownDev } from "./teardown.ts";
import { scaffoldModel } from "./scaffold.ts";
import { testModels } from "./test-run.ts";

export { parseModel } from "./describe.ts";
export { formatTests, parseTests, type ModelTest } from "./tests-file.ts";
export { modelPath, modelTests, pipelineSql, QUERY_END, QUERY_START, testsPath } from "./scaffold.ts";
export { PIPELINE_KEY, PROD_TARGET, resourcesPath } from "./resources.ts";

export { devPipelineName, pipelineSpec } from "./build.ts";
export { runStatement, warehouseId } from "./test-run.ts";
export { FLOAT_TOLERANCE } from "./diff.ts";

export const lakeflowEngine: Engine = {
  id: "lakeflow",
  scaffold: async (ctx, layout) => scaffoldModel(layout, ctx.paths, "the model layout in the issue's TRD"),
  build: buildModels,
  test: testModels,
  diff: diffModels,
  describe: describeModel,
  lineage: modelLineage,
  teardown: teardownDev,
  deployResources,
};
