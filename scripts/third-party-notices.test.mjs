import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  npmPackages,
  renderNotices,
  supplementName,
  withTexts,
  writeOrCheck,
} from "./third-party-notices.mjs";

let root;
let supplements;
let entry;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "third-party-notices-"));
  supplements = join(root, "supplements");
  const directory = join(root, "package");
  mkdirSync(supplements);
  mkdirSync(directory);
  entry = {
    name: "reader",
    version: "1.0.0",
    license: "MIT",
    repository: "git+https://github.com/Owner/Reader.git",
    directory,
  };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("names the supplement after the repository, for every spelling of its address", () => {
  expect(supplementName("git+https://github.com/Owner/Reader.git")).toBe("owner__reader");
  expect(supplementName("https://github.com/owner/reader/tree/main/core")).toBe("owner__reader");
  expect(supplementName("git@github.com:owner/reader.git")).toBe("owner__reader");
  expect(supplementName("https://gitlab.com/owner/reader")).toBeNull();
  expect(supplementName(undefined)).toBeNull();
});

test("refuses a package without a licence text and names the file to add", () => {
  expect(() => withTexts(entry, supplements)).toThrow(
    /reader 1\.0\.0 \(MIT\).*owner__reader\.txt/u,
  );
});

test("a licence of bundled foreign code does not cover the package itself", () => {
  mkdirSync(join(entry.directory, "vendor"));
  writeFileSync(join(entry.directory, "vendor", "LICENSE"), "Foreign");
  expect(() => withTexts(entry, supplements)).toThrow(/ships no licence file/u);

  writeFileSync(join(entry.directory, "LICENSE"), "Own");
  expect(withTexts(entry, supplements).texts).toEqual(["Own", "Foreign"]);
});

test("adds the supplement to the package's own licence and leaves source files out", () => {
  writeFileSync(join(entry.directory, "LICENSE-MIT"), "Own\r\n");
  writeFileSync(join(entry.directory, "copying.rs"), "fn copy() {}");
  writeFileSync(join(supplements, "owner__reader.txt"), "Second notice\n");
  expect(withTexts(entry, supplements).texts).toEqual(["Own", "Second notice"]);
});

test("lists every package and prints a shared text once, under all its users", () => {
  const notices = renderNotices([
    {
      title: "Rust crates",
      packages: [
        { name: "a", version: "1.0.0", license: "MIT", texts: ["Shared licence\ntext"] },
        { name: "b", version: "2.0.0", license: "ISC", texts: ["Shared\nlicence text", "Only b"] },
      ],
    },
  ]);
  expect(notices).toContain("a 1.0.0 (MIT)\nb 2.0.0 (ISC)\n");
  expect(notices.match(/Shared/gu)).toHaveLength(1);
  expect(notices).toContain("a 1.0.0, b 2.0.0\n");
  expect(notices).toMatch(/\nb 2\.0\.0\n-+\n\nOnly b\n/u);
});

test("names a package without a licence field by its licence text", () => {
  const packages = [{ name: "a", version: "1.0.0", texts: ["Text"] }];
  expect(renderNotices([{ title: "npm packages", packages }])).toContain(
    "a 1.0.0 (see its licence text)",
  );
});

test("the check refuses a missing or outdated file without writing it", () => {
  const path = join(root, "NOTICES.txt");
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    expect(writeOrCheck("new", { check: true, path })).toBe(1);
    expect(existsSync(path)).toBe(false);
    writeFileSync(path, "old");
    expect(writeOrCheck("new", { check: true, path })).toBe(1);
    expect(readFileSync(path, "utf8")).toBe("old");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("pnpm notices:generate"));

    expect(writeOrCheck("new", { check: false, path })).toBe(0);
    expect(writeOrCheck("new", { check: true, path })).toBe(0);
  } finally {
    error.mockRestore();
  }
});

test("walks the installed dependencies of dependencies, without types and build tools", () => {
  const install = (path, manifest) => {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, "package.json"), JSON.stringify(manifest));
  };
  install(".", { dependencies: { vite: "1", "@types/x": "1", app: "1" } });
  install("node_modules/vite", { name: "vite", version: "1.0.0" });
  install("node_modules/app", { name: "app", version: "1.0.0", dependencies: { deep: "2" } });
  install("node_modules/deep", { name: "deep", version: "1.0.0" });
  install("node_modules/app/node_modules/deep", {
    name: "deep",
    version: "2.0.0",
    dependencies: { app: "1" },
  });
  expect(npmPackages(root).map(({ name, version }) => `${name} ${version}`)).toEqual([
    "app 1.0.0",
    "deep 2.0.0",
  ]);

  rmSync(join(root, "node_modules/app/node_modules"), { recursive: true });
  rmSync(join(root, "node_modules/deep"), { recursive: true });
  expect(() => npmPackages(root)).toThrow(/deep, needed by .*is not installed/u);
});
