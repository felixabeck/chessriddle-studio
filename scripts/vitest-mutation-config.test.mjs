// @vitest-environment node
import { expect, test } from "vitest";
import strykerVitestConfig, { MutatedFileFirstSequencer } from "./vitest-mutation-config.mjs";
import viteConfig from "../vite.config.ts";

function sequencerContext(related, sizes) {
  return {
    config: { root: "/repo", related },
    cache: {
      getFileTestResults: () => undefined,
      getFileStats: (key) => ({ size: sizes[key.slice(key.indexOf(":") + 1)] }),
    },
  };
}

const project = { name: "", config: { sequence: { groupOrder: 0 }, isolate: true } };
const sizes = {
  "src/a/Big.test.tsx": 900,
  "src/utils/treeReducerHelpers.test.ts": 800,
  "src/utils/treeReducer.locate.test.ts": 10,
  "src/utils/tests/treeReducer.test.ts": 20,
  "src/b/small.test.ts": 5,
};
const files = Object.keys(sizes)
  .reverse()
  .map((path) => ({ project, moduleId: `/repo/${path}` }));

async function order(related) {
  const sorted = await new MutatedFileFirstSequencer(sequencerContext(related, sizes)).sort(files);
  return sorted.map(({ moduleId }) => moduleId.slice("/repo/".length));
}

test("the mutated file's own tests run first and no test file is dropped", async () => {
  expect(await order(["/repo/src/utils/treeReducer.ts"])).toEqual([
    "src/utils/tests/treeReducer.test.ts",
    "src/utils/treeReducer.locate.test.ts",
    "src/a/Big.test.tsx",
    "src/utils/treeReducerHelpers.test.ts",
    "src/b/small.test.ts",
  ]);
});

test("without a mutated file Vitest's own order stays", async () => {
  expect(await order(undefined)).toEqual([
    "src/a/Big.test.tsx",
    "src/utils/treeReducerHelpers.test.ts",
    "src/utils/tests/treeReducer.test.ts",
    "src/utils/treeReducer.locate.test.ts",
    "src/b/small.test.ts",
  ]);
});

test("the mutation config changes only the order of the app's Vitest config", () => {
  const { sequence, ...test } = strykerVitestConfig.test;
  expect(sequence).toEqual({ sequencer: MutatedFileFirstSequencer });
  expect({ ...strykerVitestConfig, test }).toEqual(viteConfig);
});
