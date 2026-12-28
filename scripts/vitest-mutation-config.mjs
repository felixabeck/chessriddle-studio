import { basename, extname } from "node:path";
import { mergeConfig } from "vite";
import { BaseSequencer } from "vitest/node";
import viteConfig from "../vite.config.ts";

/**
 * Runs the test files named after the mutated file first. Stryker runs every related test file for
 * a mutant of module-level code and stops at the first failure. In Vitest's own order, thousands of
 * other tests ran before the file that notices the mutant (f-20261228-03).
 */
export class MutatedFileFirstSequencer extends BaseSequencer {
  async sort(files) {
    const sorted = await super.sort(files);
    // Stryker sets `related` to the files under mutation before each run.
    const prefixes = (this.ctx.config.related ?? []).map(
      (path) => `${basename(path, extname(path))}.`,
    );
    const isOwn = ({ moduleId }) =>
      prefixes.some((prefix) => basename(moduleId).startsWith(prefix));
    return [...sorted.filter(isOwn), ...sorted.filter((file) => !isOwn(file))];
  }
}

export default mergeConfig(viteConfig, {
  test: { sequence: { sequencer: MutatedFileFirstSequencer } },
});
