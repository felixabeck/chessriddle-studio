import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { appendFile, chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, inflateSync } from "node:zlib";
import {
  ASSERTION_SESSION_OPEN_PHRASE,
  BOARD_TAB_STOP_SELECTOR,
  COACH_NOTEBOOK_GAME_NOTE,
  COACH_NOTEBOOK_LESSON,
  COACH_NOTEBOOK_LESSON_FEN,
  COACH_NOTEBOOK_PRINCIPLE,
  COACH_REVIEW_PLAYER_NAME,
  COACH_TRAINING_SESSIONS,
  COACH_TRAINING_SUGGESTED_AREAS,
  FLOWS,
  STARTUP_RECONCILIATION_LATENCY_PHRASE,
  assertCoachNotebookLessonDefaults,
  assertPrivateSecretServiceIsolation,
  assertStoredReviewWithoutNewAnalysis,
  countPgnMoves,
  REPERTOIRE_SCALE_EDIT_BOUNDS,
  repertoireScaleEditExceeded,
  REPERTOIRE_SCALE_STEP_BOUNDS,
  repertoireScaleStepExceeded,
  scaleRepertoireGames,
  scaleRepertoireMovetext,
  scaleRepertoireTree,
  buildCoachReviewSeedGames,
  assertCoachReviewGameFacts,
  assertEveryReviewedGameHasASheet,
  downgradeReviewCacheToVersion2,
  readReviewCacheAnalyses,
  readReviewCacheSchema,
  readReviewCacheSheets,
  createScoresheetTestPng,
  createSinceOpenLogReader,
  evaluateCoachProfileCoachNotes,
  evaluateCoachNotebookGameNotesView,
  evaluateCoachNotebookPersistedView,
  evaluateCoachPersonalIntroState,
  evaluateNoteImportWithoutConnection,
  evaluateImportedLessonPosition,
  COACH_IMPORTED_LESSON,
  COACH_REFUSED_IMPORTED_LESSON_TITLE,
  evaluateCoachReviewPollState,
  evaluateCoachTrainingPlanView,
  evaluateCoachTrainingSuggestionEditor,
  evaluateCoachTrainingThisWeekView,
  evaluateWorkspaceRestoreSnapshot,
  flowList,
  generatePrivateDbusConfig,
  hasSecretServiceSearchItemsMatch,
  mainlineMovesFromTree,
  isOpenedDatabaseTabPath,
  openAssertionSession,
  openedDatabaseTabRecord,
  parseBusctlReadAliasOutput,
  requirePrivateSecretServicePrerequisites,
  selectedFlow,
  shownMoveText,
  treeNodeAtPath,
  verifyConversionCancellationContract,
  waitForStartupReconciliation,
} from "./verify-app.mjs";
import {
  Session,
  APP_BINARY,
  appProcesses,
  cleanUpResources,
  cleanUpWithProfiles,
  createSharedShutdown,
  requirePrerequisites,
} from "./app-driver.mjs";

async function conversionContractCase(breakAssertion) {
  const reports = [];
  const retired = new Set();
  const cancelled = new Set();
  let nextTicket = 0;
  let count = 0;
  let revision = 0;
  let paired = false;
  const invoke = async (command, args) => {
    if (command === "prepare_conversion") return `ticket:${++nextTicket}`;
    if (command === "cancel_conversion") {
      if (retired.has(args.ticket)) return breakAssertion === "CC5";
      cancelled.add(args.ticket);
      return true;
    }
    if (command === "release_conversion") {
      retired.add(args.ticket);
      return null;
    }
    if (command === "convert_pgn") {
      if (cancelled.has(args.ticket) && breakAssertion !== "CC1")
        throw { category: "cancellation" };
      if (paired && breakAssertion === "CC4") throw new Error("retry refused");
      count += breakAssertion === "CC0" && count === 0 ? 2 : 1;
      revision++;
      return null;
    }
    throw new Error(`unexpected command ${command}`);
  };
  await verifyConversionCancellationContract({
    invoke,
    seed: { id: "seed" },
    source: { id: "large" },
    database: { id: "database" },
    snapshot: async () => ({
      count,
      revision,
      games: paired && breakAssertion === "CC3" ? "changed content" : "seed content",
    }),
    cancelledPair: async () => {
      paired = true;
      retired.add("running");
      retired.add("queued");
      return {
        started: true,
        tickets: ["running", "queued"],
        acknowledged: [true, true],
        running: { category: breakAssertion === "CC2" ? "success" : "cancellation" },
        queued: { category: "cancellation" },
      };
    },
    report: (condition, label, detail) => reports.push({ condition, label, detail }),
  });
  return reports;
}

test("shownMoveText writes expected moves with the figurines the app shows", () => {
  assert.equal(shownMoveText("2. Nf3"), "2. ♘f3");
  assert.equal(shownMoveText("2... Nc6 3. Bc4 Bc5"), "2... ♘c6 3. ♗c4 ♗c5");
  assert.equal(shownMoveText("Nbxd7 Qh5+ Rae1 Kxf2"), "♘bxd7 ♕h5+ ♖ae1 ♔xf2");
  assert.equal(shownMoveText("1. e4 exd5 O-O"), "1. e4 exd5 O-O");
  assert.equal(shownMoveText("Calculation error"), "Calculation error");
});

test("conversion harness runs its six native-outcome assertions without starting an application on import", async () => {
  const reports = await conversionContractCase();
  assert.equal(reports.length, 6);
  assert.ok(
    reports.every(({ condition }) => condition),
    JSON.stringify(reports),
  );
});

for (const assertion of ["CC0", "CC1", "CC2", "CC3", "CC4", "CC5"]) {
  test(`conversion harness distinguishes ${assertion} failure from its successful assertions`, async () => {
    const reports = await conversionContractCase(assertion);
    const report = reports.find(({ label }) => label.startsWith(`${assertion} `));
    assert.equal(report.condition, false);
    assert.equal(typeof report.detail, "string");
    assert.ok(report.detail.length > 0);
  });
}

test("prerequisites check the selected application even when the default binary is absent", (t) => {
  const application = join(tmpdir(), "app-driver-selected-application");
  const missingApplication = join(tmpdir(), "app-driver-missing-application");
  const exists = t.mock.method(
    fs,
    "existsSync",
    (path) => path === "/usr/bin/WebKitWebDriver" || path === application,
  );
  const execute = t.mock.method(childProcess, "execFileSync", () => Buffer.alloc(0));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  assert.equal(fs.existsSync(APP_BINARY), false);
  assert.doesNotThrow(() => requirePrerequisites(application));
  assert.deepEqual(
    execute.mock.calls.map(({ arguments: [command, args] }) => [command, args]),
    [
      ["sh", ["-c", "command -v tauri-driver"]],
      ["sh", ["-c", "command -v kwin_wayland"]],
      ["sh", ["-c", "command -v wl-copy"]],
      ["gst-inspect-1.0", ["--exists", "fakeaudiosink"]],
    ],
  );
  assert.ok(exists.mock.calls.some(({ arguments: [path] }) => path === application));
  assert.throws(
    () => requirePrerequisites(missingApplication),
    (error) =>
      error.message.includes(`${missingApplication} — build it with: agent-gate pnpm build`),
  );
  assert.throws(
    () => requirePrerequisites(),
    (error) => error.message.includes(`${APP_BINARY} — build it with: agent-gate pnpm build`),
  );
});

test("prerequisites report wl-copy with its wl-clipboard install hint when missing", (t) => {
  const application = join(tmpdir(), "app-driver-wl-copy-test-app");
  t.mock.method(
    fs,
    "existsSync",
    (path) => path === "/usr/bin/WebKitWebDriver" || path === application,
  );
  t.mock.method(childProcess, "execFileSync", (command, args) => {
    if (command === "sh" && args[1] === "command -v wl-copy") {
      throw new Error("wl-copy missing");
    }
    return Buffer.alloc(0);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  assert.throws(
    () => requirePrerequisites(application),
    (error) => error.message.includes("wl-copy — install with: sudo apt install wl-clipboard"),
  );
});

test("openedDatabaseTabRecord matches the shown tab id, not the database id in the path", () => {
  const database = { id: { id: "db-1" }, kind: "database" };
  const other = { id: { id: "db-2" }, kind: "database" };
  const linked = { id: { id: "db-1" }, kind: "linked" };
  const tabId = "fc99aff2-97eb-427f-9dce-e8e9bbe7f5ee";
  const otherTabId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const pageTabs = {
    pages: [],
    databases: [
      { id: otherTabId, database: other },
      { id: tabId, database },
    ],
  };
  assert.equal(openedDatabaseTabRecord(pageTabs, `/database-tabs/${tabId}`, database)?.id, tabId);
  assert.equal(openedDatabaseTabRecord(pageTabs, `/database-tabs/${tabId}/`, database)?.id, tabId);
  assert.equal(openedDatabaseTabRecord(pageTabs, `/database-tabs/${otherTabId}`, database), null);
  assert.equal(openedDatabaseTabRecord(pageTabs, `/databases/${database.id.id}`, database), null);
  assert.equal(openedDatabaseTabRecord(pageTabs, `/database-tabs/${tabId}`, other), null);
  assert.equal(openedDatabaseTabRecord(pageTabs, `/database-tabs/${tabId}`, linked), null);
  assert.equal(openedDatabaseTabRecord(null, `/database-tabs/${tabId}`, database), null);
  assert.equal(
    openedDatabaseTabRecord({ pages: [], databases: [] }, `/database-tabs/${tabId}`, database),
    null,
  );
  assert.equal(
    openedDatabaseTabRecord(
      { pages: [], databases: { id: tabId, database } },
      `/database-tabs/${tabId}`,
      database,
    ),
    null,
  );
  assert.equal(isOpenedDatabaseTabPath(`/database-tabs/${tabId}`), true);
  assert.equal(isOpenedDatabaseTabPath(`/databases/${database.id.id}`), false);
});

test("every verify-app flow is selected by its own flag, excludes every other one and is listed", () => {
  const argv = (...flags) => ["node", "scripts/verify-app.mjs", ...flags];
  assert.equal(selectedFlow(argv()), null);
  const flags = FLOWS.map(({ flag }) => flag);
  assert.equal(new Set(flags).size, flags.length);
  assert.ok(flags.includes("--book-reader"));
  const listed = flowList().split("\n");
  for (const flow of FLOWS) {
    assert.equal(selectedFlow(argv(flow.flag)), flow);
    assert.equal(typeof flow.run, "function");
    assert.ok(flow.summary.length > 0);
    assert.ok(listed.includes(flow.flag));
    for (const other of flags.filter((flag) => flag !== flow.flag)) {
      assert.throws(() => selectedFlow(argv(flow.flag, other)), /mutually exclusive/u);
    }
  }
});

test("--list prints the flows without checking prerequisites or starting anything", () => {
  const output = childProcess.execFileSync(
    process.execPath,
    [fileURLToPath(new URL("./verify-app.mjs", import.meta.url)), "--list"],
    // No command is found on this PATH, so a prerequisite check or a start would fail.
    { encoding: "utf8", env: { ...process.env, PATH: "/nonexistent" } },
  );
  assert.equal(output, `${flowList()}\n`);
});

test("countPgnMoves counts SAN moves and skips headers, numbers, comments, variations' brackets and results", () => {
  const pgn = `[Event "x"]
[Result "*"]

1. e4 {[%crname Open%20game] a comment} e5 (1... c5 2. Nf3) 2. Nf3 Nc6 (2... d6) 3. Bb5 1-0`;
  assert.equal(countPgnMoves(pgn), 8);
  assert.equal(countPgnMoves("1. d4 1/2-1/2"), 1);
  assert.equal(countPgnMoves("1. e4 e5 2... Nc6 *"), 3);
});

test("a --repertoire-scale step fails the first bound it exceeds and passes within all of them", () => {
  const bounds = { maxGapMs: 100, notationMs: 100, tableMs: 400 };
  const within = { ply: 5, notationMs: 40, tableMs: 300, maxGapMs: 100 };
  assert.equal(repertoireScaleStepExceeded(within, bounds), null);
  assert.equal(
    repertoireScaleStepExceeded({ ...within, maxGapMs: 101 }, bounds),
    "maxGapMs 101 > 100",
  );
  assert.equal(
    repertoireScaleStepExceeded({ ...within, notationMs: 120 }, bounds),
    "notationMs 120 > 100",
  );
  assert.equal(
    repertoireScaleStepExceeded({ ...within, tableMs: 401 }, bounds),
    "tableMs 401 > 400",
  );
  assert.equal(
    repertoireScaleStepExceeded({ ...within, notationMs: null }, bounds),
    "never showed the step in the notation",
  );
  assert.equal(
    repertoireScaleStepExceeded({ ...within, tableMs: null }, bounds),
    "never showed the new position's moves in the Repertoire panel's table",
  );
  // The step bounds are the edit's notation and gap bounds, and its count bound for the table.
  assert.deepEqual(REPERTOIRE_SCALE_STEP_BOUNDS, {
    maxGapMs: REPERTOIRE_SCALE_EDIT_BOUNDS.maxGapMs,
    notationMs: REPERTOIRE_SCALE_EDIT_BOUNDS.notationMs,
    tableMs: REPERTOIRE_SCALE_EDIT_BOUNDS.countMs,
  });
});

test("a --repertoire-scale edit fails the first bound it exceeds and passes within all of them", () => {
  const bounds = { maxGapMs: 100, notationMs: 100, countMs: 400 };
  const within = { view: "build", firstFrameMs: 40, notationMs: 40, countMs: 300, maxGapMs: 100 };
  assert.equal(repertoireScaleEditExceeded(within, bounds), null);
  assert.equal(
    repertoireScaleEditExceeded({ ...within, maxGapMs: 101 }, bounds),
    "maxGapMs 101 > 100",
  );
  assert.equal(
    repertoireScaleEditExceeded({ ...within, notationMs: 120 }, bounds),
    "notationMs 120 > 100",
  );
  assert.equal(
    repertoireScaleEditExceeded({ ...within, countMs: 401 }, bounds),
    "countMs 401 > 400",
  );
  assert.equal(
    repertoireScaleEditExceeded({ ...within, notationMs: null }, bounds),
    "never showed the edit in the notation",
  );
  assert.equal(
    repertoireScaleEditExceeded({ ...within, countMs: null }, bounds),
    "never showed the new move count",
  );
  // The shipped bounds hold the base commit's Build-view edits (377-616 ms on a quiet machine) out.
  assert.ok(REPERTOIRE_SCALE_EDIT_BOUNDS.maxGapMs < 377);
  assert.ok(REPERTOIRE_SCALE_EDIT_BOUNDS.notationMs < 377);
});

test("the --repertoire-scale tree has at least 6,000 moves and its movetext holds every one of them", () => {
  const { root, count } = scaleRepertoireTree();
  assert.ok(count >= 6_000, `only ${count} moves`);
  let nodes = 0;
  const walk = (node) => {
    for (const child of node.children) {
      nodes += 1;
      walk(child);
    }
  };
  walk(root);
  assert.equal(nodes, count);
  const movetext = scaleRepertoireMovetext(root);
  assert.equal(countPgnMoves(`${movetext} *`), count);
  assert.match(movetext, /\{\[%crname Line%20\d+\]\}/u);
  // Deterministic: a second run writes the same repertoire.
  assert.equal(scaleRepertoireMovetext(scaleRepertoireTree().root), movetext);
});

test("the --repertoire-scale tree splits into at least 60 games that together hold every move", () => {
  const { root, count } = scaleRepertoireTree();
  const games = scaleRepertoireGames(root, 60);
  assert.ok(games.length >= 60, `only ${games.length} games`);
  for (const game of games) assert.match(game, /^1\. /u);
  // Every move stands in at least one game; the moves before the split depth repeat per game.
  assert.ok(games.reduce((sum, game) => sum + countPgnMoves(`${game} *`), 0) >= count);
  // Deterministic: a second run writes the same games.
  assert.deepEqual(scaleRepertoireGames(scaleRepertoireTree().root, 60), games);
});

test("the --repertoire-lists tree has above 9,800 moves and two White replies at ply 12 only", () => {
  const { root, count } = scaleRepertoireTree({
    maxPly: 15,
    whiteWidth: (ply) => (ply === 12 ? 2 : 1),
  });
  assert.ok(count >= 9_800, `only ${count} moves`);
  const widths = new Map();
  const walk = (node, ply) => {
    if (ply % 2 === 0 && node.children.length > 0) {
      widths.set(ply, Math.max(widths.get(ply) ?? 0, node.children.length));
    }
    for (const child of node.children) walk(child, ply + 1);
  };
  walk(root, 0);
  assert.equal(widths.get(12), 2);
  for (const [ply, width] of widths) if (ply !== 12) assert.equal(width, 1, `ply ${ply}`);
});

test("createScoresheetTestPng produces a valid 64x64 RGBA PNG with valid chunk CRCs and inflated scanlines", () => {
  const png = createScoresheetTestPng(64, 64);
  assert.deepEqual(
    png.subarray(0, 8),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );

  let offset = 8;
  const chunks = [];
  while (offset < png.length) {
    assert.ok(offset + 12 <= png.length, `truncated PNG chunk header at ${offset}`);
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    assert.ok(dataEnd + 4 <= png.length, `truncated PNG chunk ${type} at ${offset}`);
    const data = png.subarray(dataStart, dataEnd);
    const actualCrc = png.readUInt32BE(dataEnd);
    const expectedCrc = crc32(png.subarray(offset + 4, dataEnd)) >>> 0;
    assert.equal(actualCrc, expectedCrc, `CRC mismatch for chunk ${type}`);
    chunks.push({ type, data });
    offset = dataEnd + 4;
  }

  assert.equal(chunks[0]?.type, "IHDR");
  assert.equal(chunks[0].data.length, 13);
  assert.equal(chunks[0].data.readUInt32BE(0), 64);
  assert.equal(chunks[0].data.readUInt32BE(4), 64);
  assert.equal(chunks[0].data[8], 8); // 8-bit depth
  assert.equal(chunks[0].data[9], 6); // RGBA
  assert.equal(chunks[chunks.length - 1]?.type, "IEND");
  assert.equal(chunks[chunks.length - 1].data.length, 0);

  const idatBytes = Buffer.concat(
    chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.data),
  );
  assert.ok(idatBytes.length > 0);
  const inflated = inflateSync(idatBytes);
  assert.equal(inflated.length, 64 * (1 + 64 * 4));
});

test("generatePrivateDbusConfig puts listen under the profile without any servicedir", () => {
  const profile = join(tmpdir(), "verify-private-dbus-profile");
  const config = generatePrivateDbusConfig({ profileDirectory: profile });
  assert.match(config, /<type>session<\/type>/u);
  assert.match(config, /<auth>EXTERNAL<\/auth>/u);
  assert.match(config, new RegExp(`<listen>unix:dir=${join(profile, "dbus")}</listen>`, "u"));
  assert.equal(config.includes("<servicedir"), false);
  assert.equal(config.includes("<standard_session_servicedirs"), false);

  assert.throws(
    () =>
      generatePrivateDbusConfig({
        profileDirectory: profile,
        listenDirectory: `${profile}-sibling/dbus`,
      }),
    /must be inside profile/u,
  );
});

test("assertPrivateSecretServiceIsolation accepts private isolated dirs and rejects inherited or escaped inputs", () => {
  const profile = join(tmpdir(), "verify-isolation-profile");
  const listenDirectory = join(profile, "dbus");
  const controlDirectory = join(profile, "keyring-control");
  const privateAddress = `unix:path=${join(listenDirectory, "dbus-test")},guid=1234`;

  assert.doesNotThrow(() =>
    assertPrivateSecretServiceIsolation({
      profileDirectory: profile,
      privateAddress,
      inheritedAddress: "unix:path=/run/user/1000/bus",
      listenDirectory,
      controlDirectory,
    }),
  );

  assert.throws(
    () =>
      assertPrivateSecretServiceIsolation({
        profileDirectory: profile,
        privateAddress,
        inheritedAddress: privateAddress,
        listenDirectory,
        controlDirectory,
      }),
    /matches the inherited session bus/u,
  );

  assert.throws(
    () =>
      assertPrivateSecretServiceIsolation({
        profileDirectory: profile,
        privateAddress: "tcp:host=127.0.0.1,port=1234",
        inheritedAddress: "unix:path=/run/user/1000/bus",
        listenDirectory,
        controlDirectory,
      }),
    /must start with "unix:"/u,
  );

  assert.throws(
    () =>
      assertPrivateSecretServiceIsolation({
        profileDirectory: profile,
        privateAddress,
        inheritedAddress: "unix:path=/run/user/1000/bus",
        listenDirectory: `${profile}-sibling/dbus`,
        controlDirectory,
      }),
    /listen directory .* outside profile/u,
  );

  assert.throws(
    () =>
      assertPrivateSecretServiceIsolation({
        profileDirectory: profile,
        privateAddress,
        inheritedAddress: "unix:path=/run/user/1000/bus",
        listenDirectory: profile,
        controlDirectory,
      }),
    /listen directory .* outside profile/u,
  );

  assert.throws(
    () =>
      assertPrivateSecretServiceIsolation({
        profileDirectory: profile,
        privateAddress,
        inheritedAddress: "unix:path=/run/user/1000/bus",
        listenDirectory,
        controlDirectory: profile,
      }),
    /keyring control directory .* outside profile/u,
  );

  assert.throws(
    () =>
      assertPrivateSecretServiceIsolation({
        profileDirectory: profile,
        privateAddress,
        inheritedAddress: "unix:path=/run/user/1000/bus",
        listenDirectory,
        controlDirectory: "/run/user/1000/keyring",
      }),
    /keyring control directory .* outside profile/u,
  );
});

test("requirePrivateSecretServicePrerequisites passes when tools exist and reports apt hint when gnome-keyring-daemon is missing", (t) => {
  const execute = t.mock.method(childProcess, "execFileSync", () => Buffer.alloc(0));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  assert.doesNotThrow(() => requirePrivateSecretServicePrerequisites());
  assert.deepEqual(
    execute.mock.calls.map(({ arguments: [command, args] }) => [command, args]),
    [
      ["sh", ["-c", "command -v dbus-daemon"]],
      ["sh", ["-c", "command -v gnome-keyring-daemon"]],
      ["sh", ["-c", "command -v busctl"]],
    ],
  );

  t.mock.restoreAll();
  t.mock.method(childProcess, "execFileSync", (command, args) => {
    if (command === "sh" && args[1] === "command -v gnome-keyring-daemon") {
      throw new Error("gnome-keyring-daemon missing");
    }
    return Buffer.alloc(0);
  });
  syncBuiltinESMExports();

  assert.throws(
    () => requirePrivateSecretServicePrerequisites(),
    (error) =>
      error.message.startsWith("missing prerequisites:") &&
      error.message.includes("gnome-keyring-daemon — install with: sudo apt install gnome-keyring"),
  );
});

test("busctl JSON parsers handle valid payloads, root-only paths, malformed JSON, and unexpected payloads", () => {
  assert.equal(parseBusctlReadAliasOutput(JSON.stringify({ type: "o", data: ["/"] })), null);
  assert.equal(
    parseBusctlReadAliasOutput(
      JSON.stringify({ type: "o", data: ["/org/freedesktop/secrets/collection/login"] }),
    ),
    "/org/freedesktop/secrets/collection/login",
  );
  assert.throws(() => parseBusctlReadAliasOutput("{not-json"), /malformed busctl ReadAlias JSON/u);
  assert.throws(
    () => parseBusctlReadAliasOutput(JSON.stringify({ type: "o", data: ["not-a-path"] })),
    /unexpected busctl ReadAlias payload/u,
  );
  assert.throws(
    () => parseBusctlReadAliasOutput(JSON.stringify({ type: "o", data: [] })),
    /unexpected busctl ReadAlias payload/u,
  );

  assert.equal(
    hasSecretServiceSearchItemsMatch(JSON.stringify({ type: "aoao", data: [[], []] })),
    false,
  );
  assert.equal(
    hasSecretServiceSearchItemsMatch(JSON.stringify({ type: "aoao", data: [["/"], ["/"]] })),
    false,
  );
  assert.equal(
    hasSecretServiceSearchItemsMatch(
      JSON.stringify({ type: "aoao", data: [["/org/freedesktop/secrets/collection/login/1"], []] }),
    ),
    true,
  );
  assert.equal(
    hasSecretServiceSearchItemsMatch(
      JSON.stringify({ type: "aoao", data: [[], ["/org/freedesktop/secrets/collection/login/2"]] }),
    ),
    true,
  );
  assert.throws(
    () => hasSecretServiceSearchItemsMatch("{not-json"),
    /malformed busctl SearchItems JSON/u,
  );
  assert.throws(
    () => hasSecretServiceSearchItemsMatch(JSON.stringify({ type: "aoao", data: [[]] })),
    /unexpected busctl SearchItems payload/u,
  );
  assert.throws(
    () => hasSecretServiceSearchItemsMatch(JSON.stringify({ type: "aoao", data: ["bad", []] })),
    /unexpected busctl SearchItems payload/u,
  );
});

/** Imports a fresh app-driver whose every started process is `child`. */
async function driverWithChild(t, child, query) {
  let driver;
  t.after(async () => {
    try {
      await driver?.shutdown();
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });
  const spawn = t.mock.method(childProcess, "spawn", () => child);
  syncBuiltinESMExports();
  driver = await import(`./app-driver.mjs?${query}`);
  return { driver, spawn };
}

test("startCompositor starts KWin with a home of its own and no session bus, and removes the home", async (t) => {
  const child = {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
  };
  // All four must be set for their removal to show; a normal session sets none of them.
  const homes = ["XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"];
  const inherited = { ...process.env };
  t.after(() => {
    for (const name of homes) {
      if (name in inherited) process.env[name] = inherited[name];
      else delete process.env[name];
    }
  });
  for (const name of homes) process.env[name] = `/fixture/${name}`;
  const { driver, spawn } = await driverWithChild(t, child, "compositor=environment");
  child.stderr.write('Accepting client connections on sockets: QList("wayland-7")\n');
  const { socket } = await driver.startCompositor();
  assert.equal(socket, "wayland-7");

  const [command, args, { env }] = spawn.mock.calls[0].arguments;
  assert.equal(command, "kwin_wayland");
  assert.ok(args.includes("--no-lockscreen"));
  assert.ok(env.HOME.startsWith(join(tmpdir(), "chessfable-verify-kwin-")));
  assert.equal(fs.existsSync(env.HOME), true);
  // Everything else of the session stays, such as PATH and XDG_RUNTIME_DIR.
  const expected = { ...process.env, HOME: env.HOME, DBUS_SESSION_BUS_ADDRESS: "disabled:" };
  for (const name of homes) delete expected[name];
  assert.deepEqual(env, expected);

  await driver.shutdown();
  assert.equal(fs.existsSync(env.HOME), false);
});

test("startCompositor reports a KWin that exits early with its own output", async (t) => {
  let reads = 0;
  const child = {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    // Alive at the first look, gone at the second.
    get exitCode() {
      return ++reads > 1 ? 1 : null;
    },
    signalCode: null,
  };
  const { driver } = await driverWithChild(t, child, "compositor=exits");
  child.stderr.write("no session bus\n");
  await assert.rejects(
    driver.startCompositor(),
    /kwin_wayland exited before its socket was ready \(exit code 1, signal none\): no session bus/u,
  );
});

for (const cpuRendering of [undefined, "0"]) {
  test(`startDriver spawns with CPU rendering ${cpuRendering === undefined ? "enabled by default" : "explicitly disabled"}`, async (t) => {
    const variable = "WEBKIT_SKIA_ENABLE_CPU_RENDERING";
    const hadVariable = Object.hasOwn(process.env, variable);
    const originalValue = process.env[variable];
    const child = {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null,
      signalCode: null,
    };
    let driver;
    let profile;
    t.after(async () => {
      try {
        await driver?.shutdown();
        assert.equal(child.stdout.destroyed, true);
        assert.equal(child.stderr.destroyed, true);
        if (profile) assert.equal(fs.existsSync(profile), false);
      } finally {
        t.mock.restoreAll();
        syncBuiltinESMExports();
        if (hadVariable) process.env[variable] = originalValue;
        else delete process.env[variable];
      }
    });

    if (cpuRendering === undefined) delete process.env[variable];
    else process.env[variable] = cpuRendering;
    const spawn = t.mock.method(childProcess, "spawn", () => child);
    let statusRequests = 0;
    const fetch = t.mock.method(globalThis, "fetch", async () => {
      if (++statusRequests === 1) {
        throw new Error("connect ECONNREFUSED 127.0.0.1:4444");
      }
      return { ok: true, body: null };
    });
    syncBuiltinESMExports();
    driver = await import(`./app-driver.mjs?cpu-rendering=${cpuRendering ?? "default"}`);
    await driver.startDriver({ waylandDisplay: "offscreen-test-display" });

    assert.equal(spawn.mock.calls.length, 1);
    const [command, args, options] = spawn.mock.calls[0].arguments;
    profile = options.env.HOME;
    assert.equal(command, "tauri-driver");
    assert.deepEqual(args, ["--port", "4444", "--native-port", "4445"]);
    assert.equal(options.env[variable], cpuRendering ?? "1");
    assert.equal(options.env.WAYLAND_DISPLAY, "offscreen-test-display");
    assert.equal(options.env.GST_PLUGIN_FEATURE_RANK, "fakeaudiosink:MAX");
    assert.equal(options.env.LANG, "en_US.UTF-8");
    assert.equal(options.env.LC_ALL, "en_US.UTF-8");
    // The compositor's missing session bus is its own: the app keeps the desktop's.
    assert.equal(options.env.DBUS_SESSION_BUS_ADDRESS, process.env.DBUS_SESSION_BUS_ADDRESS);
    assert.notEqual(profile, process.env.HOME);
    assert.ok(profile.startsWith(join(tmpdir(), "chessfable-verify-")));
    assert.equal(fs.existsSync(profile), true);
    for (const name of ["XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]) {
      assert.equal(Object.hasOwn(options.env, name), false);
    }
    assert.deepEqual(
      fetch.mock.calls.map(({ arguments: [url] }) => url),
      ["http://127.0.0.1:4444/status", "http://127.0.0.1:4444/status"],
    );
  });
}

test("startDriver passes profileDirectory to env override callback and applies its entries", async (t) => {
  const spawned = [];
  let driver;
  const profiles = [];
  t.after(async () => {
    try {
      await driver?.shutdown();
      for (const profile of profiles) assert.equal(fs.existsSync(profile), false);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  let driverSpawned = false;
  t.mock.method(childProcess, "spawn", (_cmd, _args, options) => {
    const child = {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null,
      signalCode: null,
    };
    driverSpawned = true;
    spawned.push({ child, options });
    return child;
  });
  t.mock.method(globalThis, "fetch", async () => {
    if (!driverSpawned) {
      throw new Error("connect ECONNREFUSED 127.0.0.1:4444");
    }
    return { ok: true, body: null };
  });
  syncBuiltinESMExports();
  driver = await import("./app-driver.mjs?env-override=callback");

  let observedHome;
  const fnResult = await driver.startDriver({
    waylandDisplay: "override-display",
    env: async ({ profileDirectory: home, env: baseEnv }) => {
      observedHome = home;
      assert.equal(baseEnv.HOME, home);
      assert.equal(fs.existsSync(home), true);
      return {
        PATH: `${join(home, "bin")}:${baseEnv.PATH ?? ""}`,
        XDG_CONFIG_HOME: join(home, "custom-xdg"),
      };
    },
  });
  profiles.push(fnResult.profileDirectory);
  assert.equal(observedHome, fnResult.profileDirectory);
  assert.equal(spawned.length, 1);
  assert.equal(
    spawned[0].options.env.PATH.startsWith(`${join(fnResult.profileDirectory, "bin")}:`),
    true,
  );
  assert.equal(
    spawned[0].options.env.XDG_CONFIG_HOME,
    join(fnResult.profileDirectory, "custom-xdg"),
  );
  assert.equal(
    fnResult.appEnvironment.XDG_CONFIG_HOME,
    join(fnResult.profileDirectory, "custom-xdg"),
  );

  for (const [label, invalidReturn] of [
    ["null", null],
    ["string", "not-an-object"],
    ["array", ["not", "an", "object"]],
  ]) {
    await driver.shutdown();
    driverSpawned = false;
    driver = await import(`./app-driver.mjs?env-override-invalid=${label}`);
    await assert.rejects(
      () =>
        driver.startDriver({
          waylandDisplay: `override-display-${label}`,
          env: () => invalidReturn,
        }),
      (error) =>
        error instanceof TypeError &&
        /startDriver env override callback must return a plain object/u.test(error.message),
    );
  }
});

async function webdriverServer() {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const requestBody = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const application = requestBody?.capabilities?.alwaysMatch?.["tauri:options"]?.application;
    const send = (status, body, contentType = "application/json") => {
      response.writeHead(status, { "content-type": contentType });
      response.end(body);
    };

    if (request.url === "/session") {
      if (application === "malformed") return send(200, "not json", "text/plain");
      if (application === "missing-envelope") return send(200, JSON.stringify({}));
      if (application === "missing-session-id") {
        return send(200, JSON.stringify({ value: { capabilities: {} } }));
      }
      if (application === "http-failure") {
        return send(500, JSON.stringify({ value: { error: "session not created" } }));
      }
      return send(200, JSON.stringify({ value: { sessionId: "fixture-session" } }));
    }

    if (request.url?.endsWith("/null")) return send(200, JSON.stringify({ value: null }));
    if (request.url?.endsWith("/screenshot")) {
      return send(200, JSON.stringify({ value: "x".repeat(128 * 1024) }));
    }
    if (request.url?.endsWith("/malformed")) return send(200, "{", "text/plain");
    if (request.url?.endsWith("/missing")) return send(200, JSON.stringify({ result: null }));
    if (request.url?.endsWith("/failure")) {
      return send(404, JSON.stringify({ value: { error: "unknown command" } }));
    }
    return send(404, JSON.stringify({ value: { error: "unknown route" } }));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return { server, port: server.address().port };
}

test("Session rejects malformed protocol results and accepts an explicit null value", async (t) => {
  const { server, port } = await webdriverServer();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, options) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1" && url.port === "4444") url.port = String(port);
    return realFetch(url, options);
  };
  t.after(async () => {
    globalThis.fetch = realFetch;
    await new Promise((resolve) => server.close(resolve));
  });

  await assert.rejects(
    Session.open("malformed"),
    /POST \/session -> HTTP 200: malformed JSON response/u,
  );
  await assert.rejects(
    Session.open("missing-envelope"),
    /POST \/session -> HTTP 200: response is missing the value envelope/u,
  );
  await assert.rejects(
    Session.open("missing-session-id"),
    /POST \/session -> HTTP 200: response is missing a valid session id/u,
  );
  await assert.rejects(
    Session.open("http-failure"),
    /POST \/session -> HTTP 500: WebDriver request failed/u,
  );

  const session = await Session.open("valid");
  assert.equal(await session.call("GET", "/null"), null);
  assert.equal((await session.screenshot()).length, 128 * 1024);
  await assert.rejects(
    session.call("POST", "/malformed"),
    /POST \/malformed -> HTTP 200: malformed JSON response/u,
  );
  await assert.rejects(
    session.call("GET", "/missing"),
    /GET \/missing -> HTTP 200: response is missing the value envelope/u,
  );
  await assert.rejects(
    session.call("DELETE", "/failure"),
    /DELETE \/failure -> HTTP 404: WebDriver request failed/u,
  );
});

test("appProcesses reports ps execution and parse failures instead of process absence", async () => {
  const fixtureDirectory = await mkdtemp(join(tmpdir(), "app-driver-ps-"));
  const ps = join(fixtureDirectory, "ps");
  const originalPath = process.env.PATH;
  try {
    await writeFile(ps, "#!/bin/sh\nexit 23\n");
    await chmod(ps, 0o755);
    process.env.PATH = fixtureDirectory;
    assert.throws(appProcesses, (error) => {
      assert.match(error.message, /could not inspect application processes with ps/u);
      assert.ok(error.cause);
      return true;
    });

    await writeFile(ps, "#!/bin/sh\nprintf 'not-a-process-row\\n'\n");
    assert.throws(appProcesses, (error) => {
      assert.match(error.message, /could not inspect application processes with ps/u);
      assert.match(error.cause.message, /malformed process row/u);
      return true;
    });
  } finally {
    process.env.PATH = originalPath;
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

test("appProcesses reads a process list above Node's default buffer", async () => {
  const fixtureDirectory = await mkdtemp(join(tmpdir(), "app-driver-ps-"));
  const originalPath = process.env.PATH;
  try {
    const rows = join(fixtureDirectory, "rows");
    await writeFile(
      rows,
      `1 0 ${"x".repeat(2 * 1024 * 1024)}\n2 1 /usr/libexec/WebKitWebProcess 7\n`,
    );
    const ps = join(fixtureDirectory, "ps");
    await writeFile(ps, `#!/bin/sh\nexec /bin/cat '${rows}'\n`);
    await chmod(ps, 0o755);
    process.env.PATH = fixtureDirectory;
    assert.deepEqual(appProcesses(), [{ pid: 2, ppid: 1, cmd: "/usr/libexec/WebKitWebProcess 7" }]);
  } finally {
    process.env.PATH = originalPath;
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

function fakeChild(pid, destroyed) {
  return {
    pid,
    stdout: { destroy: () => destroyed.push(`stdout:${pid}`) },
    stderr: { destroy: () => destroyed.push(`stderr:${pid}`) },
  };
}

test("cleanup rejects surviving groups after attempting every owned resource", async () => {
  const signals = [];
  const destroyed = [];
  let profileRemoved = false;

  await assert.rejects(
    cleanUpResources({
      children: [fakeChild(12001, destroyed), fakeChild(12002, destroyed)],
      profileToRemove: "/fixture/profile",
      signalGroup: (pid, signal) => signals.push(`${pid}:${signal}`),
      waitForGroup: async (pid) => pid === 12002,
      groupExists: (pid) => pid === 12001,
      removeProfile: async () => {
        profileRemoved = true;
      },
    }),
    /process groups still alive after SIGKILL: 12001/u,
  );

  assert.deepEqual(signals, ["12001:SIGTERM", "12002:SIGTERM", "12001:SIGKILL"]);
  assert.deepEqual(destroyed, ["stdout:12001", "stderr:12001", "stdout:12002", "stderr:12002"]);
  assert.equal(profileRemoved, true);
});

test("successful cleanup is shared and idempotent", async () => {
  const destroyed = [];
  let cleanupCalls = 0;
  const shutdown = createSharedShutdown(async () => {
    cleanupCalls += 1;
    await cleanUpResources({
      children: [fakeChild(13001, destroyed)],
      signalGroup: () => true,
      waitForGroup: async () => true,
      groupExists: () => false,
    });
  });

  const first = shutdown();
  const second = shutdown();
  assert.strictEqual(first, second);
  await Promise.all([first, second]);
  assert.equal(cleanupCalls, 1);
  assert.deepEqual(destroyed, ["stdout:13001", "stderr:13001"]);
});

// Revert proof (2026-10-08): only the helper body used the old try/finally + Promise.all form.
// node --test scripts/app-driver-tests.mjs exited 1 on this test at assert.ok(error instanceof AggregateError).
// The helper was restored byte-for-byte, then all five tests passed.
test("cleanup aggregates the original failure and profile removal failures after attempting every profile", async () => {
  const cleanupError = new Error("injected child cleanup failure");
  const removalError = new Error("injected profile removal failure");
  const removed = [];
  await assert.rejects(
    cleanUpWithProfiles(
      async () => {
        throw cleanupError;
      },
      ["/fixture/failing-profile", "/fixture/successful-profile"],
      async (profile) => {
        removed.push(profile);
        if (profile === "/fixture/failing-profile") throw removalError;
      },
    ),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [cleanupError, removalError]);
      assert.strictEqual(error.errors[0], cleanupError);
      assert.strictEqual(error.errors[1], removalError);
      assert.match(error.message, /injected child cleanup failure/u);
      assert.match(error.message, /injected profile removal failure/u);
      assert.match(error.message, /could not remove temporary profile \/fixture\/failing-profile/u);
      return true;
    },
  );
  assert.deepEqual(removed, ["/fixture/failing-profile", "/fixture/successful-profile"]);
});

function captureConsole(t) {
  const logs = [];
  const errors = [];
  t.mock.method(console, "log", (message) => {
    logs.push(String(message));
  });
  t.mock.method(console, "error", (message) => {
    errors.push(String(message));
  });
  return { logs, errors };
}

function seededRegistry(ids) {
  return { entries: ids.map((id) => ({ id: { id } })), image_cleanup: [] };
}

async function timeoutAfterProbes(label, probe, times = 2) {
  for (let remaining = times; remaining > 0; remaining -= 1) await probe();
  throw new Error(`timed out waiting for ${label}`);
}

function sequentialNow(values) {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)];
    index += 1;
    return value;
  };
}

test("startup reconciliation wait omits a timeout so waitFor keeps its default bound", async (t) => {
  captureConsole(t);
  let captured;
  const registry = seededRegistry(["verify-owned-root"]);
  await waitForStartupReconciliation({
    label: "bound fixture",
    readRegistry: async () => registry,
    isReconciled: () => true,
    waitFor: async (...args) => {
      captured = args;
      return registry;
    },
    session: { execute: async () => ({}) },
    readLogSinceOpen: async () => "",
    driverDiagnostics: () => "",
  });
  assert.equal(captured.length, 2);
  assert.equal(captured[0], "bound fixture");
  assert.equal(typeof captured[1], "function");
});

test("late startup-probe removal resolves with the registry and emits the latency line", async (t) => {
  const { logs } = captureConsole(t);
  let reads = 0;
  const result = await waitForStartupReconciliation({
    label: "late removal fixture",
    readRegistry: async () => {
      reads += 1;
      return reads >= 3
        ? seededRegistry(["verify-owned-root"])
        : seededRegistry(["verify-unowned-book"]);
    },
    isReconciled: (registry) => !registry.entries.some(({ id }) => id.id === "verify-unowned-book"),
    waitFor: async (label, probe) => {
      for (;;) {
        const value = await probe();
        if (value) return value;
      }
    },
    now: sequentialNow([1_000, 1_337]),
    session: { execute: async () => ({}) },
    readLogSinceOpen: async () => "",
    driverDiagnostics: () => "",
  });
  assert.equal(reads, 3);
  assert.ok(result.entries.some(({ id }) => id.id === "verify-owned-root"));
  assert.equal(
    logs.some(
      (line) =>
        line.startsWith("  .. ") &&
        line.includes(STARTUP_RECONCILIATION_LATENCY_PHRASE) &&
        line.includes("late removal fixture") &&
        line.includes("337 ms"),
    ),
    true,
    logs.join("\n"),
  );
});

test("registry read and parse failures during polling neither abort nor succeed", async (t) => {
  captureConsole(t);
  const events = [];
  const result = await waitForStartupReconciliation({
    label: "parse-error fixture",
    readRegistry: async () => {
      if (events.length === 0) {
        events.push("throw");
        throw new SyntaxError("unexpected token in path-authority.json");
      }
      events.push("unreconciled");
      return seededRegistry(["verify-unowned-book"]);
    },
    isReconciled: (registry) => !registry.entries.some(({ id }) => id.id === "verify-unowned-book"),
    waitFor: async (label, probe) => {
      const first = await probe();
      events.push(first === false ? "observed-false" : "observed-success");
      const second = await probe();
      events.push(second === false ? "observed-false" : "observed-success");
      throw new Error(`timed out waiting for ${label}`);
    },
    now: sequentialNow([5_000, 5_040]),
    session: { execute: async () => ({ readyState: "loading" }) },
    readLogSinceOpen: async () => "",
    driverDiagnostics: () => "driver-ok",
  }).then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
  assert.equal(result.ok, false);
  assert.match(result.error.message, /timed out waiting for parse-error fixture after 40 ms/u);
  assert.match(
    result.error.message,
    /last read\/parse error: unexpected token in path-authority.json/u,
  );
  assert.match(result.error.message, /probe verify-unowned-book present/u);
  assert.deepEqual(events, [
    "throw",
    "observed-false",
    "unreconciled",
    "observed-false",
    "unreconciled",
  ]);

  const successEvents = [];
  const reconciled = seededRegistry(["verify-owned-root"]);
  const recovered = await waitForStartupReconciliation({
    label: "parse-error then success fixture",
    readRegistry: async () => {
      if (!successEvents.includes("throw")) {
        successEvents.push("throw");
        throw new SyntaxError("unexpected token in path-authority.json");
      }
      if (!successEvents.includes("unparseable")) {
        successEvents.push("unparseable");
        throw new SyntaxError("unparseable path-authority.json");
      }
      successEvents.push("reconciled");
      return reconciled;
    },
    isReconciled: (registry) => !registry.entries.some(({ id }) => id.id === "verify-unowned-book"),
    waitFor: async (label, probe) => {
      for (let remaining = 8; remaining > 0; remaining -= 1) {
        const value = await probe();
        successEvents.push(value === false ? "observed-false" : "observed-success");
        if (value) return value;
      }
      throw new Error(`timed out waiting for ${label}`);
    },
    now: sequentialNow([5_100, 5_180]),
    session: { execute: async () => ({ readyState: "loading" }) },
    readLogSinceOpen: async () => "",
    driverDiagnostics: () => "driver-ok",
  });
  assert.equal(recovered, reconciled);
  assert.deepEqual(successEvents, [
    "throw",
    "observed-false",
    "unparseable",
    "observed-false",
    "reconciled",
    "observed-success",
  ]);
});

test("startup reconciliation timeout carries every diagnostic field including the open-offset log", async (t) => {
  captureConsole(t);
  const sinceOpen = "[2026-10-31][encroissant][ERROR] since-open bootstrap rejection";
  await assert.rejects(
    waitForStartupReconciliation({
      label: "full evidence fixture",
      probeId: "verify-unowned-book",
      orphanImageId: "orphan-image",
      readRegistry: async () => ({
        entries: [{ id: { id: "verify-unowned-book" } }, { id: { id: "orphan-image" } }],
        image_cleanup: [{ id: { id: "orphan-image" } }],
      }),
      isReconciled: () => false,
      waitFor: timeoutAfterProbes,
      now: sequentialNow([2_000, 2_321]),
      session: {
        execute: async () => ({
          readyState: "interactive",
          hasTauri: false,
          windowControlsMounted: false,
          bodyText: "renderer body text for the probe",
        }),
      },
      readLogSinceOpen: async () => sinceOpen,
      driverDiagnostics: () => "tauri-driver fixture output",
    }),
    (error) => {
      assert.match(error.message, /timed out waiting for full evidence fixture after 321 ms/u);
      assert.match(error.message, /probe verify-unowned-book present/u);
      assert.match(error.message, /orphan image orphan-image present/u);
      assert.match(error.message, /since-open bootstrap rejection/u);
      assert.match(error.message, /readyState":"interactive"/u);
      assert.match(error.message, /hasTauri":false/u);
      assert.match(error.message, /windowControlsMounted":false/u);
      assert.match(error.message, /renderer body text for the probe/u);
      assert.match(error.message, /tauri-driver fixture output/u);
      return true;
    },
  );
});

test("startup reconciliation timeout keeps an early error line ahead of a 4 KiB info tail", async (t) => {
  captureConsole(t);
  const early = "[2026-10-31][encroissant][ERROR] StartupEngineCompletionError bootstrap rejection";
  const info = `[2026-10-31][encroissant][INFO] ${"n".repeat(80)}\n`.repeat(70);
  const logText = `${early}\n${info}`;
  assert.ok(Buffer.byteLength(logText) > 4096);
  await assert.rejects(
    waitForStartupReconciliation({
      label: "early-error log fixture",
      readRegistry: async () => seededRegistry(["verify-unowned-book"]),
      isReconciled: () => false,
      waitFor: timeoutAfterProbes,
      now: sequentialNow([8_000, 8_010]),
      session: { execute: async () => ({ readyState: "loading" }) },
      readLogSinceOpen: async () => logText,
      driverDiagnostics: () => "",
    }),
    (error) => {
      assert.match(error.message, /StartupEngineCompletionError bootstrap rejection/u);
      assert.match(error.message, /application-log errors\/warnings/u);
      assert.match(error.message, /application-log tail \(last 4 KiB\)/u);
      return true;
    },
  );
});

test("log-read failure still yields the startup reconciliation timeout error", async (t) => {
  captureConsole(t);
  await assert.rejects(
    waitForStartupReconciliation({
      label: "log-read fixture",
      readRegistry: async () => seededRegistry(["verify-unowned-book"]),
      isReconciled: () => false,
      waitFor: timeoutAfterProbes,
      now: sequentialNow([3_000, 3_050]),
      session: { execute: async () => ({ readyState: "complete" }) },
      readLogSinceOpen: async () => {
        throw new Error("log file unreadable");
      },
      driverDiagnostics: () => "driver still present",
    }),
    (error) => {
      assert.match(error.message, /timed out waiting for log-read fixture after 50 ms/u);
      assert.match(error.message, /application-log unavailable \(log file unreadable\)/u);
      assert.match(error.message, /driver still present/u);
      return true;
    },
  );
});

test("renderer reject still yields the startup reconciliation timeout error", async (t) => {
  captureConsole(t);
  await assert.rejects(
    waitForStartupReconciliation({
      label: "renderer-reject fixture",
      readRegistry: async () => seededRegistry(["verify-unowned-book"]),
      isReconciled: () => false,
      waitFor: timeoutAfterProbes,
      now: sequentialNow([4_000, 4_012]),
      session: {
        execute: async () => {
          throw new Error("WebDriver execute failed");
        },
      },
      readLogSinceOpen: async () => "",
      driverDiagnostics: () => "driver-ok",
    }),
    (error) => {
      assert.match(error.message, /timed out waiting for renderer-reject fixture after 12 ms/u);
      assert.match(error.message, /renderer: unavailable \(WebDriver execute failed\)/u);
      return true;
    },
  );
});

test("renderer hang still yields the startup reconciliation timeout error", async (t) => {
  captureConsole(t);
  await assert.rejects(
    waitForStartupReconciliation({
      label: "renderer-hang fixture",
      readRegistry: async () => seededRegistry(["verify-unowned-book"]),
      isReconciled: () => false,
      waitFor: timeoutAfterProbes,
      now: sequentialNow([6_000, 6_018]),
      rendererTimeoutMs: 20,
      session: { execute: () => new Promise(() => {}) },
      readLogSinceOpen: async () => "",
      driverDiagnostics: () => "driver-ok",
    }),
    (error) => {
      assert.match(error.message, /timed out waiting for renderer-hang fixture after 18 ms/u);
      assert.match(error.message, /renderer: unavailable \(renderer probe timed out\)/u);
      return true;
    },
  );
});

test("unreadable registry still yields the startup reconciliation timeout error", async (t) => {
  captureConsole(t);
  await assert.rejects(
    waitForStartupReconciliation({
      label: "unreadable registry fixture",
      readRegistry: async () => {
        throw new Error("EACCES path-authority.json");
      },
      isReconciled: () => true,
      waitFor: timeoutAfterProbes,
      now: sequentialNow([7_000, 7_044]),
      session: { execute: async () => ({ readyState: "loading" }) },
      readLogSinceOpen: async () => "",
      driverDiagnostics: () => "driver-ok",
    }),
    (error) => {
      assert.match(error.message, /timed out waiting for unreadable registry fixture after 44 ms/u);
      assert.match(error.message, /registry: unreadable \(EACCES path-authority.json\)/u);
      assert.match(error.message, /last read\/parse error: EACCES path-authority.json/u);
      return true;
    },
  );
});

test("assertion-session open prints the shared open line", async (t) => {
  const { logs } = captureConsole(t);
  const session = { id: "fixture-session" };
  const opened = await openAssertionSession({
    label: "fixture open",
    openSession: async () => session,
    createLogReader: async () => async () => "BEFORE_OPEN_SECRET",
    driverDiagnostics: () => "unused driver",
  });
  assert.equal(opened.session, session);
  assert.equal(typeof opened.readLogSinceOpen, "function");
  assert.equal(
    logs.some(
      (line) =>
        line.startsWith("  .. ") &&
        line.includes(ASSERTION_SESSION_OPEN_PHRASE) &&
        line.includes("fixture open"),
    ),
    true,
    logs.join("\n"),
  );
});

test("failing assertion-session open reports driver output and the since-open log", async (t) => {
  const { logs, errors } = captureConsole(t);
  await assert.rejects(
    openAssertionSession({
      label: "fixture reopen",
      openSession: async () => {
        throw new Error("session not created");
      },
      createLogReader: async () => async () => "SINCE_OPEN_MARKER application log",
      driverDiagnostics: () => "DRIVER_OUTPUT_MARKER tauri-driver",
    }),
    (error) => {
      assert.equal(error.message, "session not created");
      return true;
    },
  );
  assert.equal(
    logs.some(
      (line) => line.includes(ASSERTION_SESSION_OPEN_PHRASE) && line.includes("fixture reopen"),
    ),
    true,
    logs.join("\n"),
  );
  const dumped = errors.join("\n");
  assert.match(dumped, /DRIVER_OUTPUT_MARKER tauri-driver/u);
  assert.match(dumped, /SINCE_OPEN_MARKER application log/u);
});

test("failing assertion-session open still throws when the since-open log cannot be read", async (t) => {
  const { errors } = captureConsole(t);
  await assert.rejects(
    openAssertionSession({
      label: "log-fail reopen",
      openSession: async () => {
        throw new Error("open failed");
      },
      createLogReader: async () => async () => {
        throw new Error("log unreadable");
      },
      driverDiagnostics: () => "driver-ok",
    }),
    (error) => error.message === "open failed",
  );
  const dumped = errors.join("\n");
  assert.match(dumped, /driver-ok/u);
  assert.match(dumped, /unavailable \(log unreadable\)/u);
});

test("reopen diagnostics exclude log bytes written before that open", async (t) => {
  const { errors } = captureConsole(t);
  const directory = await mkdtemp(join(tmpdir(), "verify-app-log-offset-"));
  const logFile = join(directory, "chessriddle-studio.log");
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(logFile, "BEFORE_FIRST_OPEN\n");
  const first = await openAssertionSession({
    label: "first",
    createLogReader: () => createSinceOpenLogReader(logFile),
    openSession: async () => {
      await appendFile(logFile, "[ERROR] AFTER_FIRST_OPEN\n");
      return { id: "first" };
    },
    driverDiagnostics: () => "",
  });
  await appendFile(logFile, "BEFORE_REOPEN_SECRET\n");
  await assert.rejects(
    openAssertionSession({
      label: "reopen",
      createLogReader: () => createSinceOpenLogReader(logFile),
      openSession: async () => {
        await appendFile(logFile, "[ERROR] AFTER_REOPEN_OPEN\n");
        throw new Error("session not created");
      },
      driverDiagnostics: () => "driver-ok",
    }),
    (error) => error.message === "session not created",
  );
  const openDump = errors.join("\n");
  assert.match(openDump, /AFTER_REOPEN_OPEN/u);
  assert.equal(openDump.includes("BEFORE_REOPEN_SECRET"), false);
  assert.equal(openDump.includes("BEFORE_FIRST_OPEN"), false);
  assert.equal(openDump.includes("AFTER_FIRST_OPEN"), false);

  await appendFile(logFile, "STILL_BEFORE_SECOND_REOPEN\n");
  const second = await openAssertionSession({
    label: "second reopen",
    createLogReader: () => createSinceOpenLogReader(logFile),
    openSession: async () => {
      await appendFile(logFile, "[ERROR] AFTER_SECOND_REOPEN_OPEN\n");
      return { id: "second" };
    },
    driverDiagnostics: () => "",
  });
  await appendFile(logFile, "[ERROR] AFTER_SECOND_REOPEN_WAIT\n");
  await assert.rejects(
    waitForStartupReconciliation({
      label: "reopen wait fixture",
      readRegistry: async () => seededRegistry(["verify-unowned-book"]),
      isReconciled: () => false,
      waitFor: timeoutAfterProbes,
      now: sequentialNow([9_000, 9_025]),
      session: { execute: async () => ({ readyState: "loading" }) },
      readLogSinceOpen: second.readLogSinceOpen,
      driverDiagnostics: () => "driver-ok",
    }),
    (error) => {
      assert.match(error.message, /AFTER_SECOND_REOPEN_OPEN/u);
      assert.match(error.message, /AFTER_SECOND_REOPEN_WAIT/u);
      assert.equal(error.message.includes("STILL_BEFORE_SECOND_REOPEN"), false);
      assert.equal(error.message.includes("BEFORE_REOPEN_SECRET"), false);
      assert.equal(error.message.includes("AFTER_FIRST_OPEN"), false);
      assert.equal(error.message.includes("BEFORE_FIRST_OPEN"), false);
      return true;
    },
  );
  assert.equal(typeof first.readLogSinceOpen, "function");
});

test("board tab stop selector returns the active tab, not the first tab", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(`<!DOCTYPE html><header>
    <div role="tablist">
      <button role="tab" tabindex="-1" data-name="first">First</button>
      <button role="tab" tabindex="0" data-name="active">Active</button>
      <button role="tab" tabindex="-1" data-name="later">Later</button>
    </div>
  </header>`);
  const stop = dom.window.document.querySelector(BOARD_TAB_STOP_SELECTOR);
  const first = dom.window.document.querySelector('header [role="tablist"] [role="tab"]');
  assert.equal(stop?.getAttribute("data-name"), "active");
  assert.equal(first?.getAttribute("data-name"), "first");
  assert.notEqual(stop, first);
});

test("since-open log reader treats a missing file as empty and surfaces other read errors", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "verify-app-log-reader-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const missing = join(directory, "missing.log");
  const missingReader = await createSinceOpenLogReader(missing);
  assert.equal(await missingReader(), "");

  const logFile = join(directory, "chessriddle-studio.log");
  await writeFile(logFile, "seed\n");
  const reader = await createSinceOpenLogReader(logFile);
  await rm(logFile);
  await mkdir(logFile);
  await assert.rejects(reader, (error) => error.code === "EISDIR");
});

test("workspace restore helpers extract mainline moves, resolve paths and detect each mismatch", () => {
  const root = {
    san: null,
    children: [
      {
        san: "e4",
        children: [
          {
            san: "e5",
            children: [{ san: "d4", children: [] }],
          },
        ],
      },
    ],
  };
  assert.deepEqual(mainlineMovesFromTree(root), ["e4", "e5", "d4"]);
  assert.equal(treeNodeAtPath(root, []), root);
  assert.equal(treeNodeAtPath(root, [0, 0])?.san, "e5");
  assert.equal(treeNodeAtPath(root, [0, 0, 0])?.san, "d4");
  assert.equal(treeNodeAtPath(root, [0, 1]), null);

  const expected = {
    tabOrder: ["tab-1", "tab-2"],
    tabTypes: ["analysis", "new"],
    activeTab: "tab-1",
    moves: ["e4", "e5", "d4"],
    notation: "1.e4e52.d4",
    position: [0, 0],
    currentMoveSan: "e5",
  };
  const validSnapshot = {
    tabs: [
      { value: "tab-1", type: "analysis" },
      { value: "tab-2", type: "new" },
    ],
    domTabs: [
      { id: "tab-1", selected: true },
      { id: "tab-2", selected: false },
    ],
    workspace: { activeTab: "tab-1" },
    moves: ["e4", "e5", "d4"],
    panelText: "Info1.e4e52.d4",
    tree: { dirty: true },
    position: [0, 0],
    currentMoveSan: "e5",
    currentMoveText: "e5",
  };

  const passing = evaluateWorkspaceRestoreSnapshot(validSnapshot, expected);
  assert.deepEqual(
    Object.values(passing).map((verdict) => verdict.ok),
    [true, true, true, true],
  );

  assert.equal(
    evaluateWorkspaceRestoreSnapshot(
      {
        ...validSnapshot,
        tabs: [validSnapshot.tabs[1], validSnapshot.tabs[0]],
        domTabs: [validSnapshot.domTabs[1], validSnapshot.domTabs[0]],
      },
      expected,
    ).tabsAndOrder.ok,
    false,
  );
  assert.equal(
    evaluateWorkspaceRestoreSnapshot(
      {
        ...validSnapshot,
        workspace: { activeTab: "tab-2" },
        domTabs: [
          { id: "tab-1", selected: false },
          { id: "tab-2", selected: true },
        ],
      },
      expected,
    ).activeTab.ok,
    false,
  );
  assert.equal(
    evaluateWorkspaceRestoreSnapshot({ ...validSnapshot, moves: ["e4", "e5"] }, expected).moveList
      .ok,
    false,
  );
  assert.equal(
    evaluateWorkspaceRestoreSnapshot({ ...validSnapshot, tree: { dirty: false } }, expected)
      .moveList.ok,
    false,
  );
  assert.equal(
    evaluateWorkspaceRestoreSnapshot(
      { ...validSnapshot, position: [0, 0, 0], currentMoveSan: "d4", currentMoveText: "d4" },
      expected,
    ).currentMove.ok,
    false,
  );
  assert.equal(
    evaluateWorkspaceRestoreSnapshot({ ...validSnapshot, currentMoveText: "d4" }, expected)
      .currentMove.ok,
    false,
  );
});

test("coach-review seed games provide at least 6 recent legal own games within 10-400 plies", async () => {
  const { Chess } = await import("chessops");
  const { parseSan } = await import("chessops/san");
  const now = new Date("2026-11-28T12:00:00.000Z");
  const games = buildCoachReviewSeedGames(now);
  assert.ok(games.length >= 6);

  for (const game of games) {
    const userSideCount =
      (game.white === COACH_REVIEW_PLAYER_NAME ? 1 : 0) +
      (game.black === COACH_REVIEW_PLAYER_NAME ? 1 : 0);
    assert.equal(userSideCount, 1);
    assert.match(game.date, /^2026\.11\.\d{2}$/u);

    const movetext = game.pgn
      .split("\n\n")[1]
      .replace(/\s+(?:1-0|0-1|1\/2-1\/2|\*)\s*$/u, "")
      .replace(/\d+\.+\s*/gu, "")
      .trim()
      .split(/\s+/u);
    assert.ok(movetext.length >= 10 && movetext.length <= 400, `ply count=${movetext.length}`);

    const position = Chess.default();
    for (const san of movetext) {
      const move = parseSan(position, san);
      assert.ok(move, `illegal move ${san} in coach-review fixture`);
      position.play(move);
    }
  }
});

test("coach-review seed games carry both ratings and a Lichess Site", () => {
  const games = buildCoachReviewSeedGames(new Date("2026-11-28T12:00:00.000Z"));
  for (const game of games) {
    assert.match(game.pgn, /^\[Site "https:\/\/lichess\.org\/verify\d+"\]$/mu);
    const userIsWhite = game.white === COACH_REVIEW_PLAYER_NAME;
    const whiteElo = Number(/\[WhiteElo "(\d+)"\]/u.exec(game.pgn)[1]);
    const blackElo = Number(/\[BlackElo "(\d+)"\]/u.exec(game.pgn)[1]);
    assert.equal(userIsWhite ? whiteElo : blackElo, game.userRating);
    assert.equal(userIsWhite ? blackElo : whiteElo, game.opponentRating);
    // Both inside 1..=MAX_GAME_RATING (4,000), so the cache accepts them.
    for (const rating of [game.userRating, game.opponentRating]) {
      assert.ok(Number.isInteger(rating) && rating >= 1 && rating <= 4000, `rating ${rating}`);
    }
  }
});

test("assertCoachReviewGameFacts accepts matching rows and refuses each kind of mismatch", () => {
  const games = buildCoachReviewSeedGames(new Date("2026-11-28T12:00:00.000Z"));
  const rowFor = (game, overrides = {}) => ({
    contentId: "0".repeat(64),
    document: JSON.stringify({
      userSide: game.white === COACH_REVIEW_PLAYER_NAME ? "white" : "black",
      white: game.white,
      black: game.black,
    }),
    userRating: game.userRating,
    opponentRating: game.opponentRating,
    platform: "lichess",
    ...overrides,
  });
  const rows = games.map((game) => rowFor(game));
  assert.doesNotThrow(() => assertCoachReviewGameFacts(rows, games));
  assert.throws(
    () => assertCoachReviewGameFacts(rows.slice(1), games),
    /expected 6 reviewed rows/u,
  );
  assert.throws(() => assertCoachReviewGameFacts(undefined, games), /expected 6 reviewed rows/u);
  for (const overrides of [
    { userRating: games[0].userRating + 1 },
    { opponentRating: undefined },
    { platform: "other" },
  ]) {
    const broken = [rowFor(games[0], overrides), ...rows.slice(1)];
    assert.throws(() => assertCoachReviewGameFacts(broken, games), /expected \d+\/\d+\/lichess/u);
  }
  const stranger = rowFor({ ...games[0], white: COACH_REVIEW_PLAYER_NAME, black: "Stranger" });
  assert.throws(
    () => assertCoachReviewGameFacts([stranger, ...rows.slice(1)], games),
    /unknown opponent Stranger/u,
  );
});

test("downgradeReviewCacheToVersion2 drops the sheet trigger and table, sets version 2 and keeps every analysis", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const directory = await mkdtemp(join(tmpdir(), "coach-cache-downgrade-"));
  try {
    const path = join(directory, "reviews.db3");
    const database = new DatabaseSync(path);
    database.exec(
      "CREATE TABLE Analyses (AnalysisKey TEXT PRIMARY KEY NOT NULL, RulesVersion INTEGER NOT NULL, Document TEXT NOT NULL, UpdatedAt INTEGER NOT NULL); " +
        "CREATE TABLE GameSummaries (SourceId TEXT NOT NULL, ContentId TEXT NOT NULL, State TEXT NOT NULL, RulesVersion INTEGER NOT NULL, DateKey TEXT, GameTime TEXT, TimeClass TEXT, UserSide TEXT, RowNumberHint INTEGER NOT NULL, FailedAttempts INTEGER NOT NULL, UnseenPasses INTEGER NOT NULL, Document TEXT NOT NULL, UpdatedAt INTEGER NOT NULL, UserRating INTEGER, OpponentRating INTEGER, Platform TEXT, RepertoireKey TEXT, PRIMARY KEY (SourceId, ContentId)); " +
        "CREATE TABLE GameSheets (SourceId TEXT NOT NULL, ContentId TEXT NOT NULL, SheetVersion INTEGER NOT NULL, SheetAttempts INTEGER NOT NULL, AnalysisKey TEXT, Players TEXT, OpponentLower TEXT, UserResult TEXT, OpeningLower TEXT, Eco TEXT, Line TEXT, Sheet TEXT, PRIMARY KEY (SourceId, ContentId)); " +
        "CREATE INDEX GameSheetsContentId ON GameSheets(ContentId); " +
        "CREATE TRIGGER GameSummariesDeleteSheet AFTER DELETE ON GameSummaries BEGIN DELETE FROM GameSheets WHERE SourceId = old.SourceId AND ContentId = old.ContentId; END; " +
        "CREATE TABLE SwitchedOffSources (SourceId TEXT PRIMARY KEY NOT NULL); " +
        "INSERT INTO Analyses VALUES ('k1', 1, '{\"derived\":1}', 4); " +
        "INSERT INTO GameSummaries VALUES ('s', 'a', 'reviewed', 1, NULL, NULL, NULL, 'white', 1, 0, 0, '{}', 5, 1850, 1900, 'lichess', 'r'); " +
        "INSERT INTO GameSummaries VALUES ('s', 'b', 'reviewed', 1, NULL, NULL, NULL, 'white', 2, 0, 0, '{}', 6, NULL, NULL, 'other', NULL); " +
        "INSERT INTO GameSheets VALUES ('s', 'a', 1, 0, 'k1', 'Me – You', 'you', 'win', NULL, NULL, 'line', 'sheet'); " +
        "PRAGMA user_version = 9;",
    );
    database.close();
    assert.deepEqual(readReviewCacheSheets(path), [
      { contentId: "a", sheetVersion: 1, hasSheet: true, players: "Me – You" },
      { contentId: "b", sheetVersion: null, hasSheet: false, players: null },
    ]);
    assert.throws(
      () => assertEveryReviewedGameHasASheet(readReviewCacheSheets(path), 2),
      /reviewed games without a sheet/u,
    );
    assert.throws(
      () => assertEveryReviewedGameHasASheet(readReviewCacheSheets(path), 3),
      /expected 3 reviewed rows/u,
    );
    const analyses = readReviewCacheAnalyses(path);
    assert.deepEqual(analyses, [{ key: "k1", document: '{"derived":1}', updatedAt: 4 }]);

    downgradeReviewCacheToVersion2(path);
    const schema = readReviewCacheSchema(path);
    assert.equal(schema.version, 2);
    assert.deepEqual(schema.tables, ["Analyses", "GameSummaries"]);
    assert.ok(schema.columns.includes("Platform"));
    assert.ok(!schema.columns.includes("RepertoireKey"));
    assert.deepEqual(readReviewCacheAnalyses(path), analyses);
    const check = new DatabaseSync(path, { readOnly: true });
    const triggers = check
      .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger'")
      .get().n;
    const summaries = check.prepare("SELECT COUNT(*) AS n FROM GameSummaries").get().n;
    check.close();
    assert.equal(triggers, 0);
    assert.equal(summaries, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("assertStoredReviewWithoutNewAnalysis accepts matching pre-click timestamp and rejects in-progress or fresh timestamps", () => {
  assert.doesNotThrow(() =>
    assertStoredReviewWithoutNewAnalysis({
      treeReport: { inProgress: false, operationId: null, summary: { createdAt: 1000 } },
      storedAnalyzedAt: 1000,
      beforeClickAt: 2000,
    }),
  );
  assert.throws(
    () =>
      assertStoredReviewWithoutNewAnalysis({
        treeReport: { inProgress: true, operationId: "op-1", summary: { createdAt: 1000 } },
        storedAnalyzedAt: 1000,
        beforeClickAt: 2000,
      }),
    /in progress/u,
  );
  assert.throws(
    () =>
      assertStoredReviewWithoutNewAnalysis({
        treeReport: { inProgress: false, operationId: "op-1", summary: { createdAt: 1000 } },
        storedAnalyzedAt: 1000,
        beforeClickAt: 2000,
      }),
    /operationId/u,
  );
  assert.throws(
    () =>
      assertStoredReviewWithoutNewAnalysis({
        treeReport: { inProgress: false, operationId: null, summary: { createdAt: 2500 } },
        storedAnalyzedAt: 1000,
        beforeClickAt: 2000,
      }),
    /does not match pre-click stored analyzedAt/u,
  );
  assert.throws(
    () =>
      assertStoredReviewWithoutNewAnalysis({
        treeReport: { inProgress: false, operationId: null, summary: { createdAt: 3000 } },
        storedAnalyzedAt: 3000,
        beforeClickAt: 2000,
      }),
    /not earlier than click/u,
  );
});

test("evaluateCoachReviewPollState fails fast on idle with non-zero failed count and terminal statuses", () => {
  assert.equal(
    evaluateCoachReviewPollState(
      {
        rowCount: 0,
        hasMetrics: false,
        statusText: "Up to date. Waiting for new games.",
        cacheUnavailableText: "",
        reviewedCountText: "0 games reviewed",
        failedCountText: "0 could not be reviewed",
      },
      6,
    ),
    false,
  );
  assert.equal(
    evaluateCoachReviewPollState(
      {
        rowCount: 6,
        hasMetrics: true,
        statusText: "Up to date. Waiting for new games.",
        cacheUnavailableText: "",
        reviewedCountText: "6 games reviewed",
        failedCountText: "0 could not be reviewed",
      },
      6,
    ),
    true,
  );
  assert.throws(
    () =>
      evaluateCoachReviewPollState(
        {
          rowCount: 4,
          hasMetrics: false,
          statusText: "Up to date. Waiting for new games.",
          cacheUnavailableText: "",
          reviewedCountText: "4 games reviewed",
          failedCountText: "2 could not be reviewed",
        },
        6,
      ),
    /Up to date\. Waiting for new games\..*4 games reviewed; 2 could not be reviewed/u,
  );
  assert.throws(
    () =>
      evaluateCoachReviewPollState(
        {
          rowCount: 0,
          hasMetrics: false,
          statusText: "Stopped after repeated engine errors.",
          cacheUnavailableText: "",
          reviewedCountText: "0 games reviewed",
          failedCountText: "3 could not be reviewed",
        },
        6,
      ),
    /Stopped after repeated engine errors\..*0 games reviewed; 3 could not be reviewed/u,
  );
  assert.throws(
    () =>
      evaluateCoachReviewPollState(
        {
          rowCount: 0,
          hasMetrics: false,
          statusText: "Idle",
          cacheUnavailableText: "The review store is unavailable right now.",
          reviewedCountText: "0 games reviewed",
          failedCountText: "0 could not be reviewed",
        },
        6,
      ),
    /Coach cache unavailable/u,
  );
});

test("coach-notebook helpers validate non-starting lesson defaults and persisted view", () => {
  assert.doesNotThrow(() =>
    assertCoachNotebookLessonDefaults({
      positionFen: COACH_NOTEBOOK_LESSON_FEN,
      hasBoardPreview: true,
    }),
  );
  assert.throws(
    () =>
      assertCoachNotebookLessonDefaults({
        positionFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        hasBoardPreview: true,
      }),
    /standard starting FEN/u,
  );
  assert.throws(
    () =>
      assertCoachNotebookLessonDefaults({
        positionFen: "not a fen",
        hasBoardPreview: true,
      }),
    /invalid FEN/u,
  );
  assert.throws(
    () =>
      assertCoachNotebookLessonDefaults({
        positionFen: COACH_NOTEBOOK_LESSON_FEN,
        hasBoardPreview: false,
      }),
    /mini board preview/u,
  );

  assert.doesNotThrow(() =>
    evaluateCoachNotebookPersistedView({
      focusedText: `In focus\n${COACH_NOTEBOOK_PRINCIPLE.title}\nList checks, captures, and threats.`,
      principleTabText: "Principles 1",
      // The body keeps the letters the user typed; only the move line shows figurines.
      lessonsTabText: `${COACH_NOTEBOOK_LESSON.title}\n2... ♘c6 3. ♗c4 ♗c5\n${COACH_NOTEBOOK_LESSON.body}`,
      lessonHasBoard: true,
      lessonLineText: shownMoveText("2... Nc6 3. Bc4 Bc5"),
    }),
  );
  // The app shows figurines, so a letter-SAN line is not what a saved lesson card displays.
  assert.throws(
    () =>
      evaluateCoachNotebookPersistedView({
        focusedText: `In focus\n${COACH_NOTEBOOK_PRINCIPLE.title}\nList checks, captures, and threats.`,
        principleTabText: "Principles 1",
        lessonsTabText: `${COACH_NOTEBOOK_LESSON.title}\n2... Nc6 3. Bc4 Bc5`,
        lessonHasBoard: true,
        lessonLineText: "2... Nc6 3. Bc4 Bc5",
      }),
    /formatted move line/u,
  );
  assert.throws(
    () =>
      evaluateCoachNotebookPersistedView({
        focusedText: "In focus",
        principleTabText: "Principles 1",
        lessonsTabText: COACH_NOTEBOOK_LESSON.title,
        lessonHasBoard: true,
        lessonLineText: "2... Nc6",
      }),
    /shows the saved principle/u,
  );
  assert.throws(
    () =>
      evaluateCoachNotebookPersistedView({
        focusedText: `${COACH_NOTEBOOK_PRINCIPLE.title} checks`,
        principleTabText: "Principles 1",
        lessonsTabText: `${COACH_NOTEBOOK_LESSON.title} Nc6`,
        lessonHasBoard: false,
        lessonLineText: "2... Nc6",
      }),
    /mini board/u,
  );
});

test("coach-notebook helper validates Game notes tab card and mistake tally counts with bars", () => {
  const validCard = [
    "? – ?",
    COACH_NOTEBOOK_GAME_NOTE.conclusion,
    ...COACH_NOTEBOOK_GAME_NOTE.takeaways.flatMap((t) => [
      shownMoveText(t.moveLabel),
      t.category,
      t.text,
    ]),
  ].join("\n");
  const validView = {
    tabText: "Game notes 1",
    cards: [validCard],
    tallyColumns: [
      "Own candidate move missed",
      "Opponent's candidate move missed",
      "Calculation error",
      "Evaluation error",
    ],
    tallyTotalValues: ["0", "0", "1", "1"],
    tallyTotalBars: [false, false, true, true],
    tallyGameRows: [
      {
        cellValues: ["0", "0", "1", "1"],
        cellTinted: [false, false, true, true],
      },
    ],
  };

  assert.doesNotThrow(() => evaluateCoachNotebookGameNotesView(validView));
  assert.throws(
    () => evaluateCoachNotebookGameNotesView({ ...validView, tabText: "Game notes 0" }),
    /missing count 1/u,
  );
  assert.throws(
    () => evaluateCoachNotebookGameNotesView({ ...validView, cards: ["other note"] }),
    /missing saved game note conclusion/u,
  );
  assert.throws(
    () =>
      evaluateCoachNotebookGameNotesView({
        ...validView,
        cards: [`? – ?\n${COACH_NOTEBOOK_GAME_NOTE.conclusion}`],
      }),
    /missing takeaway/u,
  );
  assert.throws(
    () =>
      evaluateCoachNotebookGameNotesView({
        ...validView,
        tallyColumns: ["Own candidate move missed", "Evaluation error"],
      }),
    /missing category column "Calculation error"/u,
  );
  assert.throws(
    () =>
      evaluateCoachNotebookGameNotesView({
        ...validView,
        tallyTotalValues: ["0", "0", "0", "1"],
      }),
    /total for "Calculation error" expected "1", got 0/u,
  );
  assert.throws(
    () =>
      evaluateCoachNotebookGameNotesView({
        ...validView,
        tallyTotalBars: [false, false, false, true],
      }),
    /total bar for "Calculation error" is missing/u,
  );
  assert.throws(
    () =>
      evaluateCoachNotebookGameNotesView({
        ...validView,
        tallyGameRows: [
          {
            cellValues: ["0", "0", "1", "0"],
            cellTinted: [false, false, true, false],
          },
        ],
      }),
    /missing game row with tinted count 1 in both categories/u,
  );
});

test("coach-training helpers validate suggestion editor, plan view, and This week view", () => {
  const validAreas = COACH_TRAINING_SUGGESTED_AREAS.map((area) => ({
    name: area.name,
    target: area.minutesPerWeek,
  }));
  assert.doesNotThrow(() =>
    evaluateCoachTrainingSuggestionEditor({
      bannerText: "A simple template for 5 h/week. It knows nothing about you; change anything.",
      areas: validAreas,
    }),
  );
  // The old wording of the starting suggestion no longer passes.
  assert.throws(
    () =>
      evaluateCoachTrainingSuggestionEditor({
        bannerText: "Starting suggestion for 5 h/week. Edit anything before saving.",
        areas: validAreas,
      }),
    /does not describe the simple template/u,
  );
  assert.throws(
    () =>
      evaluateCoachTrainingSuggestionEditor({
        bannerText: "Starting suggestion",
        areas: validAreas,
      }),
    /missing 5 hours/u,
  );
  assert.throws(
    () =>
      evaluateCoachTrainingSuggestionEditor({
        bannerText: "A simple template for 5 h/week. It knows nothing about you; change anything.",
        areas: validAreas.map((a, idx) => (idx === 2 ? { ...a, target: "45" } : a)),
      }),
    /expected Play \(75\)/u,
  );

  const validPlanItems = COACH_TRAINING_SUGGESTED_AREAS.map(
    (area) => `${area.name}\n${area.minutesPerWeek} min / week`,
  );
  assert.doesNotThrow(() => evaluateCoachTrainingPlanView({ areaItems: validPlanItems }));
  assert.throws(
    () => evaluateCoachTrainingPlanView({ areaItems: validPlanItems.slice(0, 3) }),
    /expected 4 areas/u,
  );
  assert.throws(
    () =>
      evaluateCoachTrainingPlanView({
        areaItems: validPlanItems.map((item, idx) => (idx === 1 ? "Study" : item)),
      }),
    /expected Study with 75 min \/ week/u,
  );

  const validWeek = {
    sessionCountText: "2 sessions",
    areaRows: [
      {
        text: "Calculation\n45 / 75 min",
        hasBar: true,
        hasReference: true,
      },
      {
        text: "Study\n0 / 75 min",
        hasBar: false,
        hasReference: true,
      },
      {
        text: "Play\n0 / 75 min",
        hasBar: false,
        hasReference: true,
      },
      {
        text: "Fix\n0 / 75 min",
        hasBar: false,
        hasReference: true,
      },
    ],
    withoutAreaText: "No area\n30 min",
    totalText: "Total\n75 / 300 min",
    noteCards: [
      `Nov 29, 2026\n30 min\n${COACH_TRAINING_SESSIONS[1].text}`,
      `Nov 29, 2026\n45 min\nCalculation\n${COACH_TRAINING_SESSIONS[0].text}`,
    ],
  };
  assert.doesNotThrow(() => evaluateCoachTrainingThisWeekView(validWeek));
  assert.doesNotThrow(() =>
    evaluateCoachTrainingThisWeekView({
      ...validWeek,
      noteCards: [
        "Nov 29, 2026\n30 MIN\n\n\nEndgame study over the board without an area.\n",
        "Nov 29, 2026\n45 MIN\nCALCULATION\n\n\nCalculated candidate moves and checks for 45 minutes.\n",
      ],
    }),
  );
  assert.throws(
    () => evaluateCoachTrainingThisWeekView({ ...validWeek, sessionCountText: "1 session" }),
    /missing "2 sessions"/u,
  );
  assert.throws(
    () =>
      evaluateCoachTrainingThisWeekView({
        ...validWeek,
        areaRows: [
          {
            text: "Calculation\n0 / 75 min",
            hasBar: false,
            hasReference: true,
          },
        ],
      }),
    /45 \/ 75 min/u,
  );
  assert.throws(
    () =>
      evaluateCoachTrainingThisWeekView({
        ...validWeek,
        areaRows: validWeek.areaRows.map((row) =>
          row.text.includes("Calculation") ? { ...row, hasBar: false } : row,
        ),
      }),
    /missing bar fill/u,
  );
  assert.throws(
    () =>
      evaluateCoachTrainingThisWeekView({
        ...validWeek,
        areaRows: validWeek.areaRows.map((row) =>
          row.text.includes("Calculation") ? { ...row, hasReference: false } : row,
        ),
      }),
    /missing target reference tick/u,
  );
  assert.throws(
    () => evaluateCoachTrainingThisWeekView({ ...validWeek, withoutAreaText: "No area\n0 min" }),
    /No area 30 min/u,
  );
  assert.throws(
    () => evaluateCoachTrainingThisWeekView({ ...validWeek, totalText: "Total\n45 / 300 min" }),
    /75 \/ 300 min/u,
  );
  assert.throws(
    () => evaluateCoachTrainingThisWeekView({ ...validWeek, noteCards: [validWeek.noteCards[0]] }),
    /expected 2 session note cards/u,
  );
  assert.throws(
    () =>
      evaluateCoachTrainingThisWeekView({
        ...validWeek,
        noteCards: [
          validWeek.noteCards[0],
          `Nov 29, 2026\n45 MIN\n\n\n${COACH_TRAINING_SESSIONS[0].text}`,
        ],
      }),
    /missing Calculation session note card/u,
  );
  assert.throws(
    () =>
      evaluateCoachTrainingThisWeekView({
        ...validWeek,
        noteCards: [
          validWeek.noteCards[0],
          "Nov 29, 2026\n45 MIN\nCALCULATION\n\n\nOther note text.",
        ],
      }),
    /missing Calculation session note card/u,
  );
  assert.throws(
    () =>
      evaluateCoachTrainingThisWeekView({
        ...validWeek,
        noteCards: ["Nov 29, 2026\n30 MIN\n\n\nOther work", validWeek.noteCards[1]],
      }),
    /missing without-area session note card/u,
  );
});

test("coach-notebook helpers validate the empty Coach's notes on Profile and personal intro card without connection", () => {
  const validCoachNotes = {
    notebookTabPresent: false,
    profileNotesPresent: true,
    emptyCardVisible: true,
    entryCardCount: 0,
  };
  assert.doesNotThrow(() => evaluateCoachProfileCoachNotes(validCoachNotes));
  assert.throws(
    () => evaluateCoachProfileCoachNotes({ ...validCoachNotes, notebookTabPresent: true }),
    /Notebook still shows a Coach's notes tab/u,
  );
  assert.throws(
    () => evaluateCoachProfileCoachNotes({ ...validCoachNotes, profileNotesPresent: false }),
    /Profile is missing the Coach's notes/u,
  );
  assert.throws(
    () => evaluateCoachProfileCoachNotes({ ...validCoachNotes, emptyCardVisible: false }),
    /empty state card/u,
  );
  assert.throws(
    () => evaluateCoachProfileCoachNotes({ ...validCoachNotes, entryCardCount: 1 }),
    /expected 0 entry cards/u,
  );

  const validIntro = {
    introCardVisible: true,
    hasOpenSettingsButton: true,
    headerNavPresent: true,
    headerHasAskCoachButton: false,
  };
  assert.doesNotThrow(() => evaluateCoachPersonalIntroState(validIntro));
  assert.throws(
    () => evaluateCoachPersonalIntroState({ ...validIntro, introCardVisible: false }),
    /introduction card is missing/u,
  );
  assert.throws(
    () => evaluateCoachPersonalIntroState({ ...validIntro, hasOpenSettingsButton: false }),
    /Open settings/u,
  );
  assert.throws(
    () => evaluateCoachPersonalIntroState({ ...validIntro, headerNavPresent: false }),
    /Header navigation element is missing/u,
  );
  assert.throws(
    () => evaluateCoachPersonalIntroState({ ...validIntro, headerHasAskCoachButton: true }),
    /Ask the Coach/u,
  );

  const validImport = {
    dialogVisible: true,
    gateText: "Import notes\nConnect an AI provider in Settings to import notes.\nOpen settings",
    hasOpenSettingsButton: true,
    hasReadButton: false,
    hasSourceStep: false,
  };
  assert.doesNotThrow(() => evaluateNoteImportWithoutConnection(validImport));
  assert.throws(
    () => evaluateNoteImportWithoutConnection({ ...validImport, dialogVisible: false }),
    /did not open/u,
  );
  assert.throws(
    () => evaluateNoteImportWithoutConnection({ ...validImport, gateText: "Import notes" }),
    /showed/u,
  );
  assert.throws(
    () => evaluateNoteImportWithoutConnection({ ...validImport, hasOpenSettingsButton: false }),
    /Open settings/u,
  );
  assert.throws(
    () => evaluateNoteImportWithoutConnection({ ...validImport, hasReadButton: true }),
    /read button/u,
  );
  assert.throws(
    () => evaluateNoteImportWithoutConnection({ ...validImport, hasSourceStep: true }),
    /source/u,
  );
});

test("coach-notebook helper checks the imported lesson's stored position and the refused batch", () => {
  const lesson = {
    kind: "lesson",
    writer: "user",
    title: COACH_IMPORTED_LESSON.title,
    positionFen: COACH_IMPORTED_LESSON.positionFen,
    orientation: COACH_IMPORTED_LESSON.orientation,
  };
  const other = {
    kind: "lesson",
    writer: "user",
    title: "Defending e5",
    positionFen: null,
    orientation: null,
  };
  assert.doesNotThrow(() => evaluateImportedLessonPosition([other, lesson]));
  assert.throws(() => evaluateImportedLessonPosition([other]), /found 0/u);
  assert.throws(
    () => evaluateImportedLessonPosition([{ ...lesson, positionFen: null }]),
    /stored the position/u,
  );
  assert.throws(
    () => evaluateImportedLessonPosition([{ ...lesson, orientation: "white" }]),
    /stored the orientation/u,
  );
  assert.throws(
    () =>
      evaluateImportedLessonPosition([
        lesson,
        { ...other, title: COACH_REFUSED_IMPORTED_LESSON_TITLE },
      ]),
    /refused import save/u,
  );
});
