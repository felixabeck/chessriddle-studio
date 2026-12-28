import { describe, expect, test } from "vitest";
import {
  CHECKOUT_FILES,
  expectCliStatus,
  runCheckerOver,
  withPackageDescription,
} from "./rust-release-surface-fixture.mjs";

describe("R5 config, test-only scope, and physical source surface", () => {
  const packageManifest = new Map(CHECKOUT_FILES).get("src-tauri/Cargo.toml");
  const packageTargetRoots = [
    [
      "bin target path",
      '\n[[bin]]\nname = "chessriddle-studio"\npath = "release_main.rs"\nautobins = false\n',
      "Cargo manifest path keys may add Rust code",
    ],
    [
      "lib target path",
      '\n[lib]\npath = "../lib.rs"\n',
      "Cargo manifest path keys may add Rust code",
    ],
    ["autobins key", "\nautobins = false\n", "may not change the production target roots"],
    ["quoted bin table", "\n['bin']\n", "may not change the production target roots"],
    [
      "inline local path dependency",
      '\nhelper = { path = "../helper" }\n',
      "Cargo manifest path keys may add Rust code",
    ],
    [
      "dotted local path dependency",
      '\nhelper.path = "../helper"\n',
      "Cargo manifest path keys may add Rust code",
    ],
    [
      "patch path dependency",
      "\n[patch.crates-io]\nserde = { 'path' = \"../serde\" }\n",
      "Cargo manifest path keys may add Rust code",
    ],
    [
      "package workspace key",
      '\nworkspace = "../cargo-workspace"\n',
      "may not change the production target roots",
    ],
    ["quoted workspace table", "\n['workspace']\n", "may not change the production target roots"],
  ];
  test.each(packageTargetRoots)("O3.15 rejects %s", async (_name, suffix, diagnostic) => {
    const result = await runCheckerOver([
      { path: "src-tauri/Cargo.toml", contents: `${packageManifest}${suffix}` },
    ]);
    expectCliStatus(result, 1);
    expect(result.output).toContain(`src-tauri/Cargo.toml: R5: ${diagnostic}`);
  });
  const testSupportDependency = 'chessriddle-studio = { path = ".", features = ["test-support"] }';
  test.each([
    [
      "the default features",
      'default = ["custom-protocol"]',
      'default = ["custom-protocol", "test-support"]',
    ],
    [
      "a feature the default enables",
      'custom-protocol = ["tauri/custom-protocol"]',
      'custom-protocol = ["tauri/custom-protocol", "test-support"]',
    ],
    ["a non-empty declaration", "test-support = []", 'test-support = ["custom-protocol"]'],
    ["a normal dependency", "[dependencies]\n", `[dependencies]\n${testSupportDependency}\n`],
    [
      "a build dependency",
      "[build-dependencies]\n",
      `[build-dependencies]\n${testSupportDependency}\n`,
    ],
    [
      "a target dependency",
      "[target.'cfg(windows)'.dependencies]\n",
      `[target.'cfg(windows)'.dependencies]\n${testSupportDependency}\n`,
    ],
    [
      "a changed self dev-dependency",
      testSupportDependency,
      'chessriddle-studio = { path = ".", features = ["test-support", "custom-protocol"] }',
    ],
  ])("refuses the test-support feature in %s", async (_name, from, to) => {
    expect(packageManifest).toContain(from);
    const result = await runCheckerOver([
      { path: "src-tauri/Cargo.toml", contents: packageManifest.replace(from, to) },
    ]);
    expectCliStatus(result, 1);
    expect(result.output).toContain(
      "R5: only the empty declaration and the self dev-dependency may name the test-support feature",
    );
  });
  test("O3.15 rejects a root-manifest patch path", async () => {
    const result = await runCheckerOver([
      { path: "Cargo.toml", contents: '[patch.crates-io]\nserde = { path = "../serde" }\n' },
    ]);
    expectCliStatus(result, 1);
    expect(result.output).toContain("Cargo.toml: R5: Cargo manifest path keys may add Rust code");
  });
  test("O3.15 accepts a path value and the real package manifest", async () => {
    const withDescription = withPackageDescription(packageManifest, 'description = "a path"');
    const result = await runCheckerOver([
      { path: "src-tauri/Cargo.toml", contents: withDescription },
    ]);
    expectCliStatus(result, 0);
  });
  describe.each([
    [
      "pgn-reader",
      'path = "vendor/pgn-reader"',
      "[patch.crates-io]",
      ["../pgn-reader", "vendor/other-reader"],
    ],
    [
      "tempfile",
      'path = "vendor/tempfile"',
      "[patch.crates-io]",
      ["../tempfile", "vendor/other-tempfile"],
    ],
    [
      "scid_parse",
      'path = "vendor/scid_parse"',
      "[patch.crates-io]",
      ["../scid_parse", "vendor/other-scid"],
    ],
    [
      "vampirc-uci",
      'path = "vendor/vampirc-uci"',
      '[patch."https://github.com/franciscoBSalgueiro/vampirc-uci"]',
      ["../vampirc-uci", "vendor/other-uci"],
    ],
  ])("%s vendored patch", (dependency, approvedPath, approvedTable, rejectedDestinations) => {
    test.each(rejectedDestinations)(
      `rejects a changed ${dependency} patch destination %s`,
      async (destination) => {
        const result = await runCheckerOver([
          {
            path: "src-tauri/Cargo.toml",
            contents: packageManifest.replace(approvedPath, `path = "${destination}"`),
          },
        ]);
        expectCliStatus(result, 1);
        expect(result.output).toContain("Cargo manifest path keys may add Rust code");
      },
    );
    test("rejects the approved spelling outside its patch table", async () => {
      // Move only this entry, so a sibling entry in the same patch table cannot carry the result.
      const entry = `${dependency} = { ${approvedPath} }\n`;
      expect(packageManifest).toContain(`${approvedTable}\n`);
      expect(packageManifest).toContain(entry);
      const result = await runCheckerOver([
        {
          path: "src-tauri/Cargo.toml",
          contents: `${packageManifest.replace(entry, "")}\n[dependencies.other]\n${entry}`,
        },
      ]);
      expectCliStatus(result, 1);
      expect(result.output).toContain("Cargo manifest path keys may add Rust code");
    });
  });
});
