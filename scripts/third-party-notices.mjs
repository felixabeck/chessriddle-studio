// Writes THIRD-PARTY-NOTICES.txt: the licence texts of every library compiled into Studio. The
// installers carry the file (`bundle.resources`) and About shows it.
//
// The package lists come from `src-tauri/Cargo.lock` (all release targets) and from the installed
// `dependencies` of package.json. Each package's own licence files are copied. A package that ships
// none, or whose file leaves a notice out, gets the text of its repository from
// `scripts/third-party-notices/<owner>__<repository>.txt`.
//
// `--check` (contract gate) refuses a file that no longer matches the installed packages.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { isEntrypoint } from "./entrypoint.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const NOTICES = join(ROOT, "THIRD-PARTY-NOTICES.txt");
const SUPPLEMENTS = join(ROOT, "scripts/third-party-notices");
// The targets of .github/workflows/release.yml.
const RELEASE_TARGETS = [
  "x86_64-unknown-linux-gnu",
  "x86_64-pc-windows-msvc",
  "x86_64-apple-darwin",
  "aarch64-apple-darwin",
];
// Listed under `dependencies`, but they only build the application.
const BUILD_ONLY_NPM = new Set(["vite", "@vitejs/plugin-react"]);
const LICENSE_FILE = /^(?:licen[cs]e|copying|copyright|notice|unlicense)/iu;
const SOURCE_FILE = /\.(?:[ch]|[cm]?[jt]sx?|rs|json|html|toml)$/iu;
const SKIPPED_DIRECTORIES = new Set(["node_modules", "target", "tests", "examples", "benches"]);
const LINE_WIDTH = 80;
const RULE = "-".repeat(LINE_WIDTH);

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function licenseFiles(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => byCodePoint(a.name, b.name))
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        return SKIPPED_DIRECTORIES.has(entry.name) ? [] : licenseFiles(path);
      }
      return entry.isFile() && LICENSE_FILE.test(entry.name) && !SOURCE_FILE.test(entry.name)
        ? [path]
        : [];
    });
}

function readText(path) {
  const bytes = readFileSync(path);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  return text
    .replace(/\r\n?/gu, "\n")
    .replace(/[ \t\f]+$/gmu, "")
    .replace(/^\n+|\n+$/gu, "");
}

/** `owner__repository` in lower case, or null for a package that names no GitHub repository. */
export function supplementName(repository) {
  const match = /github\.com[/:]([^/]+)\/([^/#]+)/iu.exec(repository ?? "");
  if (!match) return null;
  return `${match[1]}__${match[2].replace(/\.git$/iu, "")}`.toLowerCase();
}

/** The package with its licence texts. Throws when nothing covers the package itself. */
export function withTexts(entry, supplements = SUPPLEMENTS) {
  const files = licenseFiles(entry.directory);
  const name = supplementName(entry.repository);
  const supplement = name === null ? null : join(supplements, `${name}.txt`);
  const supplemented = supplement !== null && existsSync(supplement);
  if (!supplemented && !files.some((path) => dirname(path) === entry.directory)) {
    throw new Error(
      `${entry.name} ${entry.version} (${entry.license}) ships no licence file. Add the text from ` +
        `${entry.repository || "its repository"} as scripts/third-party-notices/${name ?? "<owner>__<repository>"}.txt.`,
    );
  }
  return { ...entry, texts: [...files, ...(supplemented ? [supplement] : [])].map(readText) };
}

function wrapped(words) {
  const lines = [""];
  for (const word of words) {
    const line = lines.at(-1);
    if (line === "") lines[lines.length - 1] = word;
    else if (line.length + 1 + word.length <= LINE_WIDTH) lines[lines.length - 1] += ` ${word}`;
    else lines.push(word);
  }
  return lines.join("\n");
}

export function renderNotices(groups) {
  const texts = new Map();
  for (const { packages } of groups) {
    for (const { name, version, texts: own } of packages) {
      for (const text of own) {
        // The same licence in another line wrapping is the same text.
        const key = text.replace(/\s+/gu, " ");
        if (!texts.has(key)) texts.set(key, { text, users: new Set() });
        texts.get(key).users.add(`${name} ${version}`);
      }
    }
  }
  const lists = groups.map(({ title, packages }) =>
    [
      RULE,
      title,
      RULE,
      "",
      ...packages.map(
        ({ name, version, license }) => `${name} ${version} (${license ?? "see its licence text"})`,
      ),
      "",
    ].join("\n"),
  );
  const sections = [...texts.values()].map(({ text, users }) => {
    const names = [...users];
    const words = names.map((user, index) => (index < names.length - 1 ? `${user},` : user));
    return [RULE, wrapped(words), RULE, "", text, ""].join("\n");
  });
  return [
    "THIRD-PARTY NOTICES",
    "",
    "ChessRiddle Studio contains the software listed here. The licence texts follow",
    "the lists, each under the names of the packages it comes from. Some of them",
    "cover files of a package that Studio does not use.",
    "",
    ...lists,
    ...sections,
  ].join("\n");
}

const sorted = (packages) =>
  [...packages].sort((a, b) => byCodePoint(a.name, b.name) || byCodePoint(a.version, b.version));

async function rustPackages() {
  const run = async (args) =>
    (
      await promisify(execFile)(
        "cargo",
        [...args, "--locked", "--manifest-path", join(ROOT, "src-tauri/Cargo.toml")],
        { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 },
      )
    ).stdout;
  const [tree, metadataText] = await Promise.all([
    run([
      "tree",
      "--edges=normal,no-proc-macro",
      "--prefix=none",
      "--format={p}",
      ...RELEASE_TARGETS.map((target) => `--target=${target}`),
    ]),
    run(["metadata", "--format-version=1"]),
  ]);
  const metadata = JSON.parse(metadataText);
  const byKey = new Map(
    metadata.packages.map((entry) => [`${entry.name} v${entry.version}`, entry]),
  );
  // A line is `name vVersion`, then a path in brackets for a local package and `(*)` for a repeat.
  const keys = new Set(
    tree
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(" ").slice(0, 2).join(" ")),
  );
  return sorted(
    [...keys]
      .map((key) => {
        const entry = byKey.get(key);
        if (!entry) throw new Error(`cargo metadata does not know ${key}`);
        return entry;
      })
      .filter((entry) => entry.id !== metadata.resolve.root)
      .map((entry) => ({
        name: entry.name,
        version: entry.version,
        license: entry.license,
        repository: entry.repository,
        directory: dirname(entry.manifest_path),
      })),
  );
}

function installedPackage(from, name) {
  for (let directory = from; ; directory = dirname(directory)) {
    const candidate = join(directory, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(directory) === directory) {
      throw new Error(`${name}, needed by ${from}, is not installed. Run pnpm install.`);
    }
  }
}

export function npmPackages(root = ROOT) {
  const found = new Map();
  const visited = new Set();
  const visit = (from, names) => {
    for (const name of names) {
      // Type declarations are not part of the built application.
      if (name.startsWith("@types/")) continue;
      const directory = installedPackage(from, name);
      if (visited.has(directory)) continue;
      visited.add(directory);
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      found.set(`${manifest.name}@${manifest.version}`, {
        name: manifest.name,
        version: manifest.version,
        license: manifest.license,
        repository: manifest.repository?.url ?? manifest.repository,
        directory,
      });
      visit(directory, Object.keys(manifest.dependencies ?? {}));
    }
  };
  const { dependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  visit(
    root,
    Object.keys(dependencies).filter((name) => !BUILD_ONLY_NPM.has(name)),
  );
  return sorted(found.values());
}

async function currentNotices() {
  return renderNotices([
    { title: "Rust crates", packages: (await rustPackages()).map((entry) => withTexts(entry)) },
    { title: "npm packages", packages: npmPackages().map((entry) => withTexts(entry)) },
  ]);
}

/** Writes `notices` to `path`, or with `check` only compares. Returns the exit code. */
export function writeOrCheck(notices, { check, path = NOTICES }) {
  if (!check) {
    writeFileSync(path, notices);
    return 0;
  }
  if (existsSync(path) && readFileSync(path, "utf8") === notices) return 0;
  console.error(
    "THIRD-PARTY-NOTICES.txt does not match the installed packages. Run pnpm install and pnpm notices:generate, then commit the file.",
  );
  return 1;
}

if (isEntrypoint(import.meta.url)) {
  try {
    process.exitCode = writeOrCheck(await currentNotices(), {
      check: process.argv.includes("--check"),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
