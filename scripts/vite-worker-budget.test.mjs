// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  VITEST_BASE_BYTES,
  VITEST_LOGICAL_CPUS_PER_WORKER,
  VITEST_WORKER_BYTES,
  vitestMaxWorkers,
  workerCount,
} from "./gate-parallelism.mjs";

const TWO_GIB = 2 * 1024 ** 3;

async function withEnvironment(updates, run) {
  const keys = Object.keys(updates);
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(updates)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.resetModules();
    return await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.resetModules();
  }
}

describe("Vitest worker budget wiring", () => {
  test("vite.config.ts derives maxWorkers from the fixed gate memory budget", async () => {
    await withEnvironment(
      {
        GATE_MEMORY_BYTES: String(TWO_GIB),
        STRYKER_MEMORY_BYTES: undefined,
        VITEST: "true",
      },
      async () => {
        const { default: config } = await import("../vite.config.ts");
        expect(config.test.experimental.fsModuleCache).toBe(true);
        expect(config.test.maxWorkers).toBe(
          workerCount({
            perWorkerBytes: VITEST_WORKER_BYTES,
            baseBytes: VITEST_BASE_BYTES,
            budgetBytes: TWO_GIB,
            env: process.env,
          }),
        );
      },
    );
  });

  test("vite.config.ts applies the logical-CPU factor when memory does not bind", async () => {
    await withEnvironment(
      {
        GATE_MEMORY_BYTES: String(100 * 1024 ** 3),
        STRYKER_MEMORY_BYTES: undefined,
        GATE_CPU_SHARE: undefined,
        VITEST: "true",
      },
      async () => {
        const { default: config } = await import("../vite.config.ts");
        expect(config.test.maxWorkers).toBe(
          Math.max(1, Math.floor(os.availableParallelism() / VITEST_LOGICAL_CPUS_PER_WORKER)),
        );
      },
    );
  });

  test("vite.config.ts uses one worker under Stryker without a gate budget", async () => {
    await withEnvironment(
      {
        GATE_MEMORY_BYTES: undefined,
        STRYKER_MEMORY_BYTES: "256",
        VITEST: "true",
      },
      async () => {
        const { default: config } = await import("../vite.config.ts");
        expect(config.test.experimental.fsModuleCache).toBe(false);
        expect(config.test.maxWorkers).toBe(1);
      },
    );
  });

  test("Vitest cache key includes config-level transform inputs", async () => {
    await withEnvironment({ VITEST: "true" }, async () => {
      const {
        createVitestCacheKeyPlugin,
        default: config,
        readLockfileText,
      } = await import("../vite.config.ts");
      const plugin = config.plugins.find(
        (candidate) => candidate.name === "chessfable:vitest-cache-key",
      );
      let generateCacheKey;
      plugin.configureVitest({
        experimental_defineCacheKeyGenerator(generator) {
          generateCacheKey = generator;
        },
      });

      const tsconfigText = readFileSync(new URL("../tsconfig.json", import.meta.url), "utf8");
      const lockfileText = readLockfileText(new URL("..", import.meta.url).pathname);
      const lockfileHash = createHash("sha256").update(lockfileText).digest("hex");
      const platform = os.platform();
      const firstKey = generateCacheKey({
        environment: {},
        id: "/first/module.ts",
        sourceCode: "export const value = 1;",
      });
      const secondKey = generateCacheKey({
        environment: {},
        id: "/second/module.ts",
        sourceCode: "export const value = 2;",
      });

      expect(firstKey).toContain(tsconfigText);
      expect(firstKey).toContain(platform);
      expect(firstKey).toContain(`lockfile:${lockfileHash}`);
      expect(firstKey).toBe(secondKey);
      expect(config.define["import.meta.env.VITE_PLATFORM"]).toBe(JSON.stringify(platform));

      let changedConfigKey;
      createVitestCacheKeyPlugin(`${tsconfigText}\n`, platform, lockfileText).configureVitest({
        experimental_defineCacheKeyGenerator(generator) {
          changedConfigKey = generator;
        },
      });
      expect(changedConfigKey({ environment: {}, id: "/module.ts", sourceCode: "" })).not.toBe(
        firstKey,
      );

      let changedLockfileKey;
      createVitestCacheKeyPlugin(tsconfigText, platform, `${lockfileText}\n`).configureVitest({
        experimental_defineCacheKeyGenerator(generator) {
          changedLockfileKey = generator;
        },
      });
      expect(changedLockfileKey({ environment: {}, id: "/module.ts", sourceCode: "" })).not.toBe(
        firstKey,
      );
    });
  });

  test("Vitest cache skips every module that expands an import.meta.glob", async () => {
    await withEnvironment({ VITEST: "true" }, async () => {
      const { createVitestCacheKeyPlugin } = await import("../vite.config.ts");
      let generateCacheKey;
      createVitestCacheKeyPlugin("{}", "linux", "lockfile").configureVitest({
        experimental_defineCacheKeyGenerator(generator) {
          generateCacheKey = generator;
        },
      });
      const keyFor = (sourceCode) =>
        generateCacheKey({ environment: {}, id: "/src/tests/catalogues.ts", sourceCode });

      // Vitest's own bail-out only matches `import.meta.glob(`; the typed form slipped past it.
      expect(
        keyFor(
          'const modules = import.meta.glob<{ translation: object }>("../translation/*.json");',
        ),
      ).toBe(false);
      expect(keyFor('const files = import.meta.glob("./*.md");')).toBe(false);
      expect(keyFor("export const value = 1;")).toEqual(expect.any(String));
    });
  });

  test("readLockfileText prefers node_modules/.pnpm/lock.yaml and falls back to pnpm-lock.yaml", async () => {
    await withEnvironment({ VITEST: "true" }, async () => {
      const { readLockfileText } = await import("../vite.config.ts");
      const tempRoot = mkdtempSync(join(os.tmpdir(), "chessfable-lockfile-"));
      try {
        writeFileSync(join(tempRoot, "pnpm-lock.yaml"), "root-lockfile");
        expect(readLockfileText(tempRoot)).toBe("root-lockfile");

        mkdirSync(join(tempRoot, "node_modules", ".pnpm"), { recursive: true });
        writeFileSync(join(tempRoot, "node_modules", ".pnpm", "lock.yaml"), "installed-lockfile");
        expect(readLockfileText(tempRoot)).toBe("installed-lockfile");
      } finally {
        rmSync(tempRoot, { recursive: true, force: true });
      }
    });
  });

  test("the Stryker path does not read injected unreadable cgroup files", () => {
    let reads = 0;
    expect(
      vitestMaxWorkers({
        env: { VITEST: "true", STRYKER_MEMORY_BYTES: "256" },
        readFileSync() {
          reads += 1;
          throw new Error("cgroup is unreadable");
        },
        statSync() {
          reads += 1;
          throw new Error("cgroup is unreadable");
        },
      }),
    ).toBe(1);
    expect(reads).toBe(0);
  });
});
