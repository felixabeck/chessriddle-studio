/**
 * The failure matrix for this artefact (push-review-policy.md section 2).
 *
 * The enumeration follows the throw sites and the filesystem/configuration operations in this
 * file, including the operations awaited by runBranchCoverage. Rows below are staged in
 * scripts/coverage-report-tests.mjs against scratch inputs and fake command results, except row
 * 29, which runs the copied entrypoint against a private project root, and the later CLI failures
 * explicitly marked argued. A direct exported-function call is a real caller.
 * recordBranchRejection records the message AND rejected-promise status of its async call;
 * recordBranchThrow records the message AND synchronous-throw status of its helper call.
 *
 *  #  site                         distinguishing message                         observed status
 * --- ---------------------------- ---------------------------------------------- ------------------
 *  1  run / spawn failure           spawn <rustup|cargo|merge> ENOENT               rejected promise
 *  2  run / killed command          <command> died with SIGTERM: <command> <argv>  rejected promise
 *  3  run / nonzero status          <command> exited with status 23                rejected promise
 *     Rows 1-3 each stage tool resolution, Cargo, and profile merge separately.
 *  4  coverageTools / metadata      Cannot determine sysroot and host for          synchronous throw
 *                                  coverage toolchain <pinned toolchain>
 *  5  coverageTools / runner error  pinned toolchain missing                       synchronous throw
 *  6  clearStaleRawProfiles/unlink  EACCES: permission denied, unlink '<profile>'   rejected promise
 *  7  clear / unreadable walk       EACCES: permission denied, scandir '<target>'   rejected promise
 *  8  assert / unreadable walk      EACCES: permission denied, scandir '<target>'   rejected promise
 *  9  clear / descendant readdir    ENOENT: no such file or directory, scandir      rejected promise
 *                                  '<target>/disappeared'
 * 10  assert / descendant readdir   same descendant ENOENT, on the second walk     rejected promise
 * 11  assert / survivor refusal     Rust coverage left stale raw profiles: <path>  rejected promise
 *     Row 11 calls only runBranchCoverage, returns [] then [<absolute path>] from listProfiles,
 *     and proves Cargo never starts. Both walk errors and the removal error also prove that.
 * 12  post-Cargo profile walk       ENOTDIR: not a directory, scandir '<path>'      rejected promise
 * 13  no new profiles               Rust coverage produced no raw profiles         rejected promise
 * 14  dependencies / readdir        ENOENT: ... scandir '<target>/missing-deps'     rejected promise
 * 15  executable / stat             EACCES: ... stat '<deps>/chessriddle_studio-deadbeef'   rejected promise
 * 16  executable selection          Rust coverage test executable of <crate root>    rejected promise
 *                                  was not found (each root staged)
 * 16a dep-info / readFile           ENOENT: ... open '<executable>.d'               rejected promise
 * 17  configuration / readFile      ENOENT: ... open '<root>/missing-config.json'   rejected promise
 * 18  configuration / JSON.parse    Expected property name ... in JSON ...         rejected promise
 * 19  configuration / exclusion     Cannot read properties ... (sources, some,     rejected promise
 *     filter (eight wrong shapes)   exclude, map, pattern, length), or
 *                                  coverageConfig.sources.some / source.exclude.map
 *                                  is not a function
 * 20  source filesBelow walk        ENOENT: ... scandir '<root>/src-tauri/src'      rejected promise
 * 21  source selection              Rust coverage found no sources to export       rejected promise
 * 22  exportLcovOrDiagnose / crash   llvm-cov segfaulted while exporting these       synchronous throw
 *                                  sources: ... src-tauri/src/db/schema.rs
 * 23  export / spawn error          spawn llvm-cov ENOENT                          synchronous throw
 * 24  export / nonzero status       llvm-cov died with status 23 while exporting    synchronous throw
 *                                  LCOV
 * 25  export / unisolated signal    llvm-cov died with SIGSEGV while exporting LCOV synchronous throw
 * 26  empty export                  Rust branch coverage export was empty          rejected promise
 * 27  output / writeFile            ENOENT: ... open '<root>/absent/lcov.info'      rejected promise
 * 28  missing branch records        Rust coverage export contains no branch data   rejected promise
 * 29  CLI tool-resolution spawn     spawnSync rustup ENOENT                        exit 1
 *     Row 29 copies this entrypoint and its local modules into a private project root, plants one
 *     exclusively-created profile in that root's coverage target, compares the complete profile
 *     path set and planted bytes around the missing-rustup spawn, and cleans up the owned root.
 *
 * CLI spawns past tool resolution are argued, not staged: the copied entrypoint binds its private
 * coverage target and can clear its planted profile before a later CLI failure or start Cargo.
 * Each rejection above, including the new survivor refusal, escapes main's top-level await as
 * Node's uncaught rejection, whose CLI exit is 1. That exit is described from the exported call,
 * not claimed as a second measured spawn.
 * The staged helper calls do not claim to exercise real Cargo/LLVM failures or a second writer
 * that creates a profile after the refusal walk. No lock is added for that existing race.
 */
import { spawnSync } from "node:child_process";
import { readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { excluded, normalisePath } from "./coverage-scope.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { filesBelow } from "./files-below.mjs";
import { parseRustHostMetadata } from "./rust-host.mjs";
import { RUST_COVERAGE_TOOLCHAIN } from "./toolchain-versions.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const toolchain = RUST_COVERAGE_TOOLCHAIN;

function attempt(command, argumentsList, options = {}) {
  return spawnSync(command, argumentsList, {
    cwd: projectRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

function run(command, argumentsList, options = {}, runAttempt = attempt) {
  const result = runAttempt(command, argumentsList, options);
  if (result.status !== 0) {
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    // A process killed by a signal reports status null, which on its own names
    // neither the signal nor the command that died.
    if (result.signal)
      throw new Error(
        `${command} died with ${result.signal}: ${command} ${argumentsList.join(" ")}`,
      );
    throw new Error(`${command} exited with status ${result.status}`);
  }
  return result.stdout ?? "";
}

export function coverageTools(runCommand = run) {
  const rustc = ["run", toolchain, "rustc"];
  const sysroot = runCommand("rustup", [...rustc, "--print", "sysroot"]).trim();
  const rustcMetadata = runCommand("rustup", [...rustc, "-vV"]);
  const host = parseRustHostMetadata(rustcMetadata);
  if (!sysroot || !host)
    throw new Error(`Cannot determine sysroot and host for coverage toolchain ${toolchain}`);
  const directory = resolve(sysroot, "lib", "rustlib", host, "bin");
  const suffix = host.split("-").includes("windows") ? ".exe" : "";
  return {
    llvmProfdata: resolve(directory, `llvm-profdata${suffix}`),
    llvmCov: resolve(directory, `llvm-cov${suffix}`),
  };
}

// Cargo names a test executable after its crate with hyphens replaced by underscores, so the
// library's and the binary's are both `deps/chessriddle_studio-<hash>`. The dep-info file beside
// each one names the crate root it was built from.
const COVERAGE_CRATE_ROOTS = ["src/lib.rs", "src/main.rs"];
const COVERAGE_EXECUTABLE_PREFIX = "chessriddle_studio-";

export function isCoverageExecutable(name, details, platform = process.platform) {
  const pattern =
    platform === "win32"
      ? new RegExp(`^${COVERAGE_EXECUTABLE_PREFIX}[0-9a-f]+\\.exe$`)
      : new RegExp(`^${COVERAGE_EXECUTABLE_PREFIX}[0-9a-f]+$`);
  return (
    pattern.test(name) && details.isFile() && (platform === "win32" || (details.mode & 0o111) !== 0)
  );
}

/**
 * The newest test executable of each crate. Only this script builds into the coverage target, always
 * with the same arguments, so an older executable comes from older sources or an older toolchain.
 */
async function coverageExecutables(dependencies) {
  const newest = new Map();
  for (const entry of await readdir(dependencies)) {
    if (!entry.startsWith(COVERAGE_EXECUTABLE_PREFIX)) continue;
    const path = resolve(dependencies, entry);
    const details = await stat(path);
    if (!isCoverageExecutable(entry, details)) continue;
    const depInfo = await readFile(path.replace(/(?:\.exe)?$/u, ".d"), "utf8");
    const inputs = depInfo.split("\n", 1)[0].replaceAll("\\", "/").split(/\s+/u);
    // The first input is the crate root; a test can include the other crate's root as text.
    const root = COVERAGE_CRATE_ROOTS.find(
      (candidate) => inputs[1] === candidate || inputs[1]?.endsWith(`/${candidate}`),
    );
    if (root !== undefined && !(newest.get(root)?.modified > details.mtimeMs))
      newest.set(root, { path, modified: details.mtimeMs });
  }
  return COVERAGE_CRATE_ROOTS.map((root) => {
    if (!newest.has(root))
      throw new Error(`Rust coverage test executable of ${root} was not found`);
    return newest.get(root).path;
  });
}

const PACKAGE_BUILD = /Cs[0-9A-Za-z]+_(?=18chessriddle_studio)/gu;
// A crate hash is matched as a whole, because it can end like a back reference. Two digits reach
// the first 3,906 bytes of a name; a longer match would start inside an identifier.
const HASH_OR_BACK_REFERENCE = /Cs[0-9A-Za-z]+_|B([0-9A-Za-z]{0,2})_/gu;
const BASE_62 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * A mangled (v0) name without this package's crate hashes. A back reference `B<number>_` is the
 * offset of an earlier part of the name, so it moves back by the hashes removed before that part.
 * A reference with one digit more in one build than in the other shifts everything behind it, so
 * such a name can stay counted twice: 2 of 57,663 functions on 2026-12-28.
 */
export function nameWithoutBuild(name) {
  const start = name.indexOf("_R") + 2;
  const hashes = [...name.matchAll(PACKAGE_BUILD)].map(({ index, 0: text }) => ({
    offset: index - start,
    length: text.length,
  }));
  return name.replace(HASH_OR_BACK_REFERENCE, (text, digits, index) => {
    if (digits === undefined)
      return hashes.some(({ offset }) => offset === index - start) ? "" : text;
    const value = [...digits].reduce((sum, digit) => sum * 62 + BASE_62.indexOf(digit), 0);
    const target = digits === "" ? 0 : value + 1;
    // Only an earlier part can be referenced; anything else is a piece of an identifier.
    if (target >= index - start) return text;
    const removed = hashes.filter(({ offset }) => offset < target);
    return `B<${removed.reduce((offset, { length }) => offset - length, target)}>`;
  });
}

/**
 * The library is in both executables, built once with its tests and once for the application, and
 * its functions carry a different crate hash in each. Record such a function once, with the calls
 * of both, as the lines and branches already are. Only names with one declaration followed by one
 * count are merged and every other line stays as exported, so that the report still refuses a
 * malformed one. The FNF and FNH totals no longer hold and are dropped.
 */
export function mergeLibraryBuilds(lcov) {
  return lcov.replaceAll("\r\n", "\n").replace(/^SF:[\s\S]*?^end_of_record$/gmu, (record) => {
    const lines = record.split("\n").filter((line) => !/^FN[FH]:/u.test(line));
    const functions = new Map();
    for (const [index, line] of lines.entries()) {
      const [, kind, number, name] = /^(FN|FNDA):(\d+),(.+)$/u.exec(line) ?? [];
      if (name === undefined || name.search(PACKAGE_BUILD) < 0) continue;
      const entry = functions.get(name) ?? { FN: [], FNDA: [] };
      entry[kind].push({ index, number });
      functions.set(name, entry);
    }
    const kept = new Map();
    const removed = new Set();
    for (const [name, { FN, FNDA }] of functions) {
      const wellFormed =
        FN.length === 1 &&
        FNDA.length === 1 &&
        FN[0].index < FNDA[0].index &&
        /^(?:0|[1-9]\d*)$/u.test(FNDA[0].number);
      if (!wellFormed) continue;
      const calls = Number(FNDA[0].number);
      const key = `${FN[0].number},${nameWithoutBuild(name)}`;
      const first = kept.get(key);
      if (first === undefined) {
        kept.set(key, { name, calls, index: FNDA[0].index });
        continue;
      }
      first.calls += calls;
      lines[first.index] = `FNDA:${first.calls},${first.name}`;
      removed.add(FN[0].index).add(FNDA[0].index);
    }
    return lines.filter((_, index) => !removed.has(index)).join("\n");
  });
}

/** One argv for both the bulk export and the per-source crash probe. */
export function llvmCovExportArgs(profilePath, [executable, ...objects], sources) {
  return [
    "export",
    "-format=lcov",
    `-instr-profile=${profilePath}`,
    executable,
    ...objects.flatMap((object) => ["-object", object]),
    "-sources",
    ...sources,
  ];
}

export function probeCrashingSources(runAttempt, llvmCov, profilePath, executables, sources) {
  return sources.filter(
    (source) =>
      runAttempt(llvmCov, llvmCovExportArgs(profilePath, executables, [source])).signal != null,
  );
}

export function formatExportCrashMessage(offenders, toRelativePath) {
  return [
    "llvm-cov segfaulted while exporting these sources:",
    ...offenders.map((source) => `  ${toRelativePath(source)}`),
    "This is the --branch coverage crash in upstream llvm/llvm-project#119558.",
    "Declare them in backend-coverage-areas.json exclude, with a reason.",
  ].join("\n");
}

export function exportLcovOrDiagnose(
  runAttempt,
  llvmCov,
  profilePath,
  executables,
  sources,
  { toRelativePath = (source) => source } = {},
) {
  const exported = runAttempt(llvmCov, llvmCovExportArgs(profilePath, executables, sources));
  if (exported.signal) {
    const offenders = probeCrashingSources(runAttempt, llvmCov, profilePath, executables, sources);
    if (offenders.length > 0) {
      throw new Error(formatExportCrashMessage(offenders, toRelativePath));
    }
  }
  if (exported.status !== 0) {
    if (exported.stderr) process.stderr.write(exported.stderr);
    if (exported.error) throw exported.error;
    throw new Error(
      `${llvmCov} died with ${exported.signal ?? `status ${exported.status}`} while exporting LCOV`,
    );
  }
  return exported.stdout ?? "";
}

const rawProfilesBelow = (directory) => filesBelow(directory, (path) => path.endsWith(".profraw"));

async function staleRawProfiles(directory, listProfiles) {
  try {
    return await listProfiles(directory);
  } catch (error) {
    // A descendant can disappear during the recursive walk. Only the root's own
    // missing-directory error means there is nothing to clear or refuse.
    if (error.code === "ENOENT" && error.path === resolve(directory)) return [];
    throw error;
  }
}

export async function clearStaleRawProfiles(directory, listProfiles = rawProfilesBelow) {
  for (const path of await staleRawProfiles(directory, listProfiles)) await unlink(path);
}

export async function assertNoStaleRawProfiles(directory, listProfiles = rawProfilesBelow) {
  const profiles = await staleRawProfiles(directory, listProfiles);
  if (profiles.length > 0)
    throw new Error(`Rust coverage left stale raw profiles: ${profiles.sort().join(", ")}`);
}

export async function runBranchCoverage({
  projectRoot: root = projectRoot,
  manifestPath = resolve(root, "src-tauri/Cargo.toml"),
  coverageTarget = resolve(root, "src-tauri/target/llvm-cov-target"),
  dependencies = resolve(coverageTarget, "debug/deps"),
  outputPath = resolve(root, "backend-coverage/lcov.info"),
  profilePath = resolve(root, "backend-coverage/src-tauri.profdata"),
  coverageConfigPath = resolve(root, "backend-coverage-areas.json"),
  runAttempt = attempt,
  runCommand = (command, args, options) => run(command, args, options, runAttempt),
  listProfiles = rawProfilesBelow,
} = {}) {
  const { llvmProfdata, llvmCov } = coverageTools(runCommand);
  await clearStaleRawProfiles(coverageTarget, listProfiles);
  await assertNoStaleRawProfiles(coverageTarget, listProfiles);
  runCommand(
    "cargo",
    [
      `+${toolchain}`,
      "llvm-cov",
      "--manifest-path",
      manifestPath,
      "--lib",
      "--bin",
      "chessriddle-studio",
      "--locked",
      "--branch",
      "--no-report",
    ],
    { stdio: "inherit" },
  );

  const profiles = await listProfiles(coverageTarget);
  if (profiles.length === 0) throw new Error("Rust coverage produced no raw profiles");
  runCommand(llvmProfdata, ["merge", "-sparse", "-o", profilePath, ...profiles]);

  const executables = await coverageExecutables(dependencies);

  // Under --branch coverage, llvm-cov segfaults in
  // CoverageMapping::getInstantiationGroups on certain sources, so those have to stay
  // out of the export. Upstream llvm/llvm-project#119558 (open since Dec 2024, still
  // present in LLVM 22.1) is tracking it: it fires only with --branch, and the crashing
  // files there are macro-expanded code (#[async_trait] impls) that carry plenty of
  // coverage records. So do NOT assume the trigger is "a file with no records" — that
  // happens to describe this crate's three, and would not describe a macro-heavy file
  // added later. Measured here: db/schema.rs (a Diesel table! block) crashes any export
  // it takes part in, while engine/mod.rs and infra/mod.rs crash only when exported on
  // their own. All three are declared in backend-coverage-areas.json's exclude list.
  // This is NOT a limit on how many sources one invocation can take: one export over
  // the remaining sources yields byte-identical LCOV to one export per source.
  const coverageConfig = JSON.parse(await readFile(coverageConfigPath, "utf8"));
  const sources = (await filesBelow(resolve(root, "src-tauri/src"), (path) => path.endsWith(".rs")))
    .filter((path) => {
      const relativePath = normalisePath(path, root);
      return !coverageConfig.sources.some((source) => excluded(relativePath, source));
    })
    .sort();
  if (sources.length === 0) throw new Error("Rust coverage found no sources to export");

  // Name the sources that actually crash instead of failing with a bare "exited with
  // status null": re-probing each one costs well under a second and runs only on this
  // path. It reports what crashed, without assuming why.
  const exported = exportLcovOrDiagnose(runAttempt, llvmCov, profilePath, executables, sources, {
    toRelativePath: (source) => normalisePath(source, root),
  });
  const lcov = mergeLibraryBuilds(exported);
  const sourceCount = lcov.match(/^SF:/gm)?.length ?? 0;
  if (sourceCount === 0) throw new Error("Rust branch coverage export was empty");
  await writeFile(outputPath, `${lcov.trimEnd()}\n`);

  const branchRecords = lcov.match(/^BRDA:/gm)?.length ?? 0;
  if (branchRecords === 0) throw new Error("Rust coverage export contains no branch data");
  console.log(`Rust LCOV: ${sourceCount} sources, ${branchRecords} branch records`);
}

async function main() {
  await runBranchCoverage();
}

if (isEntrypoint(import.meta.url)) {
  await main();
}
