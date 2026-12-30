import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { after } from "node:test";
import { gzipSync } from "node:zlib";
import {
  assertBundleBudget,
  buildBundleReport,
  formatBundleReport,
} from "./check-bundle-budget.mjs";
import { testTempRoots } from "./test-temp-root.mjs";

const temporaryRoot = testTempRoots(after);

const manifest = {
  "index.html": {
    file: "assets/entry.js",
    isEntry: true,
    imports: ["shared"],
    dynamicImports: ["src/routes/workspace.lazy.tsx", "src/translation/de-DE.json"],
    css: ["assets/entry.css"],
  },
  shared: { file: "assets/shared.js" },
  "src/routes/workspace.lazy.tsx": {
    file: "assets/workspace.js",
    imports: ["shared", "feature"],
    css: ["assets/workspace.css"],
  },
  feature: { file: "assets/feature.js" },
  "src/translation/de-DE.json": { file: "assets/de-DE.js" },
};

const payloads = {
  "assets/entry.js": "entry".repeat(100),
  "assets/shared.js": "shared".repeat(100),
  "assets/entry.css": "entry-style".repeat(100),
  "assets/workspace.js": "workspace".repeat(150),
  "assets/feature.js": "feature".repeat(200),
  "assets/workspace.css": "workspace-style".repeat(120),
  "assets/de-DE.js": "locale".repeat(80),
};

async function fixture() {
  const outputDirectory = await temporaryRoot("bundle-budget-");
  await mkdir(join(outputDirectory, "assets"));
  await Promise.all(
    Object.entries(payloads).map(([file, contents]) =>
      writeFile(join(outputDirectory, file), contents),
    ),
  );
  return outputDirectory;
}

function gzipBytes(files) {
  return files.reduce((total, file) => total + gzipSync(payloads[file]).byteLength, 0);
}

test("measures the entry closure, incremental lazy route, and unique total assets", async () => {
  const outputDirectory = await fixture();
  const report = await buildBundleReport({ manifest, outputDirectory });

  assert.equal(
    report.entry,
    gzipBytes(["assets/entry.js", "assets/shared.js", "assets/entry.css"]),
  );
  assert.equal(
    report.largestLazy,
    gzipBytes(["assets/workspace.js", "assets/feature.js", "assets/workspace.css"]),
  );
  assert.equal(report.largestLazyId, "src/routes/workspace.lazy.tsx");
  assert.equal(report.total, gzipBytes(Object.keys(payloads)));
});

test("limits the entry and the largest lazy import, and prints the total without a limit", () => {
  const budget = { version: 1, unit: "gzipBytes", limits: { entry: 1024, largestLazy: 2048 } };
  const atTheLimits = {
    entry: 1024,
    largestLazy: 2048,
    largestLazyId: "src/routes/index.lazy.tsx",
    total: 1024 ** 3,
  };

  assert.doesNotThrow(() => assertBundleBudget(atTheLimits, budget));
  for (const metric of ["entry", "largestLazy"]) {
    assert.throws(
      () => assertBundleBudget({ ...atTheLimits, [metric]: atTheLimits[metric] + 1 }, budget),
      new RegExp(`${metric} bundle budget exceeded`, "u"),
    );
  }
  assert.match(formatBundleReport(atTheLimits, budget), /^total: 1048576\.0 KiB \(no limit\)$/mu);
});

test("rejects manifest asset traversal before reading outside the build directory", async () => {
  const outputDirectory = await fixture();
  await assert.rejects(
    () =>
      buildBundleReport({
        manifest: {
          "index.html": { file: "../outside.js", isEntry: true },
        },
        outputDirectory,
      }),
    /escapes output directory/,
  );
});
