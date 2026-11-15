// Lakeflow declarative pipelines engine: the only engine in the MVP (decision 6).
// Operations are implemented in M2 (models); until then they fail loudly.
import type { Engine } from "@grain/core";

export class NotImplementedYetError extends Error {
  constructor(operation: string) {
    super(`The Lakeflow engine does not implement ${operation} yet (planned for M2).`);
    this.name = "NotImplementedYetError";
  }
}

const notYet = (operation: string) => async (): Promise<never> => {
  throw new NotImplementedYetError(operation);
};

export const lakeflowEngine: Engine = {
  id: "lakeflow",
  scaffold: notYet("scaffold"),
  build: notYet("build"),
  test: notYet("test"),
  describe: notYet("describe"),
  deployResources: notYet("deployResources"),
};
