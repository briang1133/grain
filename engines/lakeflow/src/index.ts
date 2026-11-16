// Lakeflow declarative pipelines engine: the only engine in the MVP (decision 6). Part 1 of issue
// #25 implements the operations that work from the repo's files; build and test, which run on the
// workspace, come in part 2 and fail loudly until then.
import type { Engine } from "@grain/core";
import { describeModel } from "./describe.ts";
import { deployResources } from "./resources.ts";
import { scaffoldModel } from "./scaffold.ts";

export { parseModel } from "./describe.ts";
export { formatTests, parseTests, type ModelTest } from "./tests-file.ts";
export { modelPath, modelTests, pipelineSql, QUERY_END, QUERY_START, testsPath } from "./scaffold.ts";
export { PIPELINE_KEY, resourcesPath } from "./resources.ts";

export class NotImplementedYetError extends Error {
  constructor(operation: string) {
    super(`The Lakeflow engine does not implement ${operation} yet (issue #25, part 2).`);
    this.name = "NotImplementedYetError";
  }
}

const notYet = (operation: string) => async (): Promise<never> => {
  throw new NotImplementedYetError(operation);
};

export const lakeflowEngine: Engine = {
  id: "lakeflow",
  scaffold: async (ctx, layout) => scaffoldModel(layout, ctx.paths, "the model layout in the issue's TRD"),
  build: notYet("build"),
  test: notYet("test"),
  describe: describeModel,
  deployResources,
};
