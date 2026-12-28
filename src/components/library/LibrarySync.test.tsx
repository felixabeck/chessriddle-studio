import type {
  DatabaseHandle,
  FileWorkspaceHandle,
  LibrarySyncError,
  LibrarySyncFile,
  LibrarySyncFileStatus,
  LibrarySyncSnapshot,
  LibrarySyncState,
} from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import beBY from "@/translation/be-BY.json";
import deDE from "@/translation/de-DE.json";
import enGB from "@/translation/en-GB.json";
import enUS from "@/translation/en-US.json";
import esES from "@/translation/es-ES.json";
import frFR from "@/translation/fr-FR.json";
import itIT from "@/translation/it-IT.json";
import koKR from "@/translation/ko-KR.json";
import nbNO from "@/translation/nb-NO.json";
import plPL from "@/translation/pl-PL.json";
import ptPT from "@/translation/pt-PT.json";
import ruRU from "@/translation/ru-RU.json";
import trTR from "@/translation/tr-TR.json";
import ukUA from "@/translation/uk-UA.json";
import zhCN from "@/translation/zh-CN.json";
import zhTW from "@/translation/zh-TW.json";
import { MantineProvider } from "@mantine/core";
import i18next from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LibrarySyncControl } from "./LibrarySyncControl";
import { LibrarySyncDialog, type TrashActionFor } from "./LibrarySyncDialog";
import type { UseLibrarySyncResult } from "./useLibrarySync";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

const hookMock = vi.hoisted(() => ({
  useLibrarySync: vi.fn(),
}));

vi.mock("./useLibrarySync", () => ({
  useLibrarySync: hookMock.useLibrarySync,
}));

const workspace: FileWorkspaceHandle = { id: { id: "ws-1" }, kind: "fileWorkspace" };
const otherWorkspace: FileWorkspaceHandle = { id: { id: "ws-2" }, kind: "fileWorkspace" };

function fileHandle(id: string): FileWorkspaceHandle {
  return { id: { id }, kind: "fileWorkspace" };
}

function databaseHandle(id: string): DatabaseHandle {
  return { id: { id }, kind: "database" };
}

function makeFile(
  id: string,
  name: string,
  status: LibrarySyncFileStatus,
  selected = true,
  folderLabel = "",
): LibrarySyncFile {
  return {
    handle: fileHandle(id),
    name,
    folderLabel,
    selected,
    status,
  };
}

function makeDatabase(
  id: string,
  name: string,
  status: LibrarySyncFileStatus,
  selected = true,
): LibrarySyncFile {
  return {
    handle: databaseHandle(id),
    name,
    folderLabel: "",
    selected,
    status,
  };
}

function makeSnapshot(
  state: LibrarySyncState,
  files: LibrarySyncFile[] = [],
  {
    available = true,
    active = state.status !== "off",
    ws = workspace,
    remoteFiles = [],
  }: {
    available?: boolean;
    active?: boolean;
    ws?: FileWorkspaceHandle;
    remoteFiles?: LibrarySyncSnapshot["remoteFiles"];
  } = {},
): LibrarySyncSnapshot {
  return {
    workspace: ws,
    revision: 1,
    available,
    active,
    state,
    files,
    remoteFiles,
  };
}

function makeHookResult(overrides: Partial<UseLibrarySyncResult> = {}): UseLibrarySyncResult {
  return {
    snapshot: makeSnapshot({ status: "off" }),
    busy: false,
    error: null,
    turnOn: vi.fn(async () => {}),
    turnOff: vi.fn(async () => {}),
    setFileSelected: vi.fn(async () => {}),
    syncNow: vi.fn(async () => {}),
    getRemote: vi.fn(async () => {}),
    resolveConflict: vi.fn(async () => {}),
    answerDatabaseFolder: vi.fn(async () => {}),
    ...overrides,
  };
}

const i18nInstance = i18next.createInstance();

beforeAll(async () => {
  await i18nInstance.use(initReactI18next).init({
    lng: "en-US",
    fallbackLng: "en-US",
    resources: {
      "en-US": { translation: enUS.translation },
    },
    interpolation: { escapeValue: false },
  });
});

let host: HTMLDivElement;
let root: Root;

async function renderControl(ws: FileWorkspaceHandle | null = workspace) {
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18nInstance}>
        <MantineProvider>
          <div data-sync-host>
            <LibrarySyncControl workspace={ws} trashActionFor={() => null} />
          </div>
        </MantineProvider>
      </I18nextProvider>,
    );
  });
}

async function clickElement(element: HTMLElement | null | undefined) {
  expect(element).toBeTruthy();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function findButton(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll("button")].find((btn) => btn.textContent?.includes(text));
}

describe("LibrarySync translations", () => {
  it("pins the exact Sync with ChessRiddle button label across all required languages", () => {
    const expected: Record<string, string> = {
      "en-US": "Sync with ChessRiddle",
      "en-GB": "Sync with ChessRiddle",
      "de-DE": "Mit ChessRiddle synchronisieren",
      "es-ES": "Sincronizar con ChessRiddle",
      "fr-FR": "Synchroniser avec ChessRiddle",
      "it-IT": "Sincronizza con ChessRiddle",
      "ko-KR": "ChessRiddle과 동기화",
      "pl-PL": "Synchronizuj z ChessRiddle",
      "pt-PT": "Sincronizar com o ChessRiddle",
      "ru-RU": "Синхронизировать с ChessRiddle",
      "tr-TR": "ChessRiddle ile senkronize et",
      "zh-CN": "与 ChessRiddle 同步",
    };
    const catalogs: Record<string, Record<string, string>> = {
      "en-US": enUS.translation,
      "en-GB": enGB.translation,
      "de-DE": deDE.translation,
      "es-ES": esES.translation,
      "fr-FR": frFR.translation,
      "it-IT": itIT.translation,
      "ko-KR": koKR.translation,
      "pl-PL": plPL.translation,
      "pt-PT": ptPT.translation,
      "ru-RU": ruRU.translation,
      "tr-TR": trTR.translation,
      "zh-CN": zhCN.translation,
    };
    for (const [locale, label] of Object.entries(expected)) {
      expect(catalogs[locale]["Library.Sync.Action"]).toBe(label);
    }

    for (const catalog of [beBY, nbNO, ukUA, zhTW]) {
      expect(catalog.translation["Library.Sync.Action"].trim().length).toBeGreaterThan(0);
    }
  });
});

describe("LibrarySyncControl", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("renders nothing when workspace is null, snapshot is null, or available is false", async () => {
    const syncHost = () => host.querySelector("[data-sync-host]")!;

    hookMock.useLibrarySync.mockReturnValue(makeHookResult({ snapshot: null }));
    await renderControl(workspace);
    expect(syncHost().innerHTML).toBe("");

    hookMock.useLibrarySync.mockReturnValue(
      makeHookResult({ snapshot: makeSnapshot({ status: "off" }, [], { available: false }) }),
    );
    await renderControl(workspace);
    expect(syncHost().innerHTML).toBe("");

    hookMock.useLibrarySync.mockReturnValue(makeHookResult());
    await renderControl(null);
    expect(syncHost().innerHTML).toBe("");
  });

  it.each<[LibrarySyncState, string]>([
    [{ status: "off" }, "Off"],
    [{ status: "otherFolder" }, "Other folder"],
    [{ status: "syncing", done: 2, total: 5 }, "2 of 5"],
    [{ status: "synced" }, "Synced"],
    [{ status: "attention", count: 1 }, "1 file not synced"],
    [{ status: "attention", count: 3 }, "3 files not synced"],
    [{ status: "removing", done: 1, total: 4 }, "Removing 1 of 4"],
    [{ status: "offline" }, "Offline"],
    [{ status: "serverBusy" }, "Server busy"],
    [{ status: "serverError" }, "Sync error"],
    [{ status: "signInNeeded" }, "Sign in again"],
    [{ status: "unavailable" }, "Not available yet"],
    [{ status: "folderUnavailable" }, "Folder unavailable"],
    [{ status: "databaseFolderUnavailable" }, "Database folder unavailable"],
    [{ status: "databaseFolderChanged", count: 2 }, "Database folder changed"],
    [{ status: "localError" }, "Local error"],
    [{ status: "keyringError" }, "Keyring error"],
  ])("shows button state badge %s -> %s", async (state, expectedBadge) => {
    hookMock.useLibrarySync.mockReturnValue(makeHookResult({ snapshot: makeSnapshot(state) }));
    await renderControl(workspace);
    const button = host.querySelector("button");
    expect(button?.textContent).toContain("Sync with ChessRiddle");
    expect(button?.textContent).toContain(expectedBadge);
  });

  it.each<[LibrarySyncError, string]>([
    ["localStorage", "Local error"],
    ["invalidWorkspace", "Folder unavailable"],
    ["unavailable", "Not available yet"],
    ["busy", "Synced"],
    ["notActive", "Synced"],
  ])(
    "maps command error %s on button badge to %s without overriding transient errors",
    async (error, expectedBadge) => {
      hookMock.useLibrarySync.mockReturnValue(
        makeHookResult({
          snapshot: makeSnapshot({ status: "synced" }),
          error,
        }),
      );
      await renderControl(workspace);
      expect(host.querySelector("button")?.textContent).toContain(expectedBadge);
    },
  );

  it("opens the dialog lazily, wires setFileSelected and syncNow through the control, and closes when unavailable", async () => {
    const f1 = makeFile("f-1", "Repertoire", { kind: "synced" }, true);
    const setFileSelected = vi.fn(async () => {});
    const syncNow = vi.fn(async () => {});
    hookMock.useLibrarySync.mockReturnValue(
      makeHookResult({
        snapshot: makeSnapshot({ status: "synced" }, [f1]),
        setFileSelected,
        syncNow,
      }),
    );
    await renderControl(workspace);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    await clickElement(host.querySelector("button"));
    await act(async () => {
      await Promise.resolve();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();

    await clickElement(dialog!.querySelector<HTMLInputElement>('input[type="checkbox"]'));
    expect(setFileSelected).toHaveBeenCalledWith(f1.handle, false);

    await clickElement(findButton("Sync now"));
    expect(syncNow).toHaveBeenCalledTimes(1);

    hookMock.useLibrarySync.mockReturnValue(
      makeHookResult({ snapshot: makeSnapshot({ status: "off" }, [], { available: false }) }),
    );
    await renderControl(workspace);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe("LibrarySyncDialog", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  async function renderDialog(
    snapshot: LibrarySyncSnapshot,
    overrides: Partial<{
      busy: boolean;
      error: UseLibrarySyncResult["error"];
      onTurnOn: UseLibrarySyncResult["turnOn"];
      onTurnOff: UseLibrarySyncResult["turnOff"];
      onSetFileSelected: UseLibrarySyncResult["setFileSelected"];
      onSyncNow: UseLibrarySyncResult["syncNow"];
      onGetRemote: UseLibrarySyncResult["getRemote"];
      onResolveConflict: UseLibrarySyncResult["resolveConflict"];
      onAnswerDatabaseFolder: UseLibrarySyncResult["answerDatabaseFolder"];
      trashActionFor: TrashActionFor;
      onClose: () => void;
    }> = {},
  ) {
    const props = {
      opened: true,
      onClose: overrides.onClose ?? vi.fn(),
      snapshot,
      busy: overrides.busy ?? false,
      error: overrides.error ?? null,
      onTurnOn: overrides.onTurnOn ?? vi.fn(async () => {}),
      onTurnOff: overrides.onTurnOff ?? vi.fn(async () => {}),
      onSetFileSelected: overrides.onSetFileSelected ?? vi.fn(async () => {}),
      onSyncNow: overrides.onSyncNow ?? vi.fn(async () => {}),
      onGetRemote: overrides.onGetRemote ?? vi.fn(async () => {}),
      onResolveConflict: overrides.onResolveConflict ?? vi.fn(async () => {}),
      onAnswerDatabaseFolder: overrides.onAnswerDatabaseFolder ?? vi.fn(async () => {}),
      trashActionFor: overrides.trashActionFor ?? (() => null),
    };
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18nInstance}>
          <MantineProvider>
            <LibrarySyncDialog {...props} />
          </MantineProvider>
        </I18nextProvider>,
      );
    });
    return props;
  }

  it("lists website files this device lacks and gets the checked ones", async () => {
    const onGetRemote = vi.fn(async () => {});
    await renderDialog(
      makeSnapshot({ status: "synced" }, [], {
        remoteFiles: [
          { id: "id-1", name: "Tournament", source: "database", status: { kind: "available" } },
          { id: "id-2", name: "Openings", source: "file", status: { kind: "available" } },
          {
            id: "id-3",
            name: "Broken",
            source: "file",
            status: { kind: "failed", problem: "invalid" },
          },
        ],
      }),
      { onGetRemote },
    );
    expect(document.body.textContent).toContain("On ChessRiddle, not on this device (3)");
    expect(document.body.textContent).toContain("Game database");
    expect(document.body.textContent).toContain("Downloaded file cannot be read");
    const openings = [...document.querySelectorAll("label")].find(
      (label) => label.textContent === "Openings",
    );
    await act(async () => {
      openings?.click();
    });
    const get = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Get from ChessRiddle",
    );
    await act(async () => {
      get?.click();
    });
    expect(onGetRemote).toHaveBeenCalledWith(["id-1", "id-3"]);
  });

  it("shows a conflict and passes the chosen version with the conflict's own token", async () => {
    const onResolveConflict = vi.fn(async () => {});
    const conflicted = makeFile("f-1", "Tournament", {
      kind: "conflict",
      serverVersion: 7,
      localSha: "abc",
      lastAttempt: { kind: "websiteRefused", status: "invalidPgn" },
      sameName: false,
    });
    await renderDialog(makeSnapshot({ status: "attention", count: 1 }, [conflicted]), {
      onResolveConflict,
    });
    expect(document.body.textContent).toContain("Changed on another device");
    const choose = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Choose version",
    );
    await act(async () => {
      choose?.click();
    });
    expect(document.body.textContent).toContain(
      "ChessRiddle did not accept your version. Could not be read as PGN",
    );
    const keepBoth = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Keep both",
    );
    await act(async () => {
      keepBoth?.click();
    });
    expect(onResolveConflict).toHaveBeenCalledWith(conflicted.handle, "keepBoth", 7, "abc");
  });

  it("offers to upload a file removed on another computer again or to move it to the trash", async () => {
    const file = makeFile("f-1", "Openings", { kind: "removedElsewhere" });
    const database = makeDatabase("db-1", "Club Games", { kind: "removedElsewhere" });
    const calls: string[] = [];
    const trashed = Promise.withResolvers<void>();
    const onSetFileSelected = vi.fn(async () => {});
    const trashActionFor = vi.fn<TrashActionFor>(() => () => {
      calls.push("trash");
      return trashed.promise;
    });
    await renderDialog(makeSnapshot({ status: "attention", count: 2 }, [file, database]), {
      onSetFileSelected,
      onSyncNow: vi.fn(async () => {
        calls.push("sync");
      }),
      trashActionFor,
    });
    const buttons = (label: string) =>
      [...document.querySelectorAll("button")].filter((button) => button.textContent === label);
    expect(buttons("Upload again")).toHaveLength(2);
    // A database has no trash.
    expect(buttons("Move to trash")).toHaveLength(1);

    await clickElement(buttons("Upload again")[1]);
    expect(onSetFileSelected).toHaveBeenCalledWith(database.handle, true);

    await clickElement(buttons("Move to trash")[0]);
    expect(trashActionFor).toHaveBeenLastCalledWith(file.handle);
    expect(document.body.textContent).toContain("Move Openings to trash?");
    expect(calls).toEqual([]);
    await clickElement(buttons("Delete")[0]);
    // Sync looks at the folder only once the file is in the trash.
    expect(calls).toEqual(["trash"]);
    await act(async () => trashed.resolve());
    expect(calls).toEqual(["trash", "sync"]);
    expect(document.body.textContent).not.toContain("Move Openings to trash?");
  });

  it("keeps the question open without a sync when the file could not go to the trash", async () => {
    const onSyncNow = vi.fn(async () => {});
    await renderDialog(
      makeSnapshot({ status: "attention", count: 1 }, [
        makeFile("f-1", "Openings", { kind: "removedElsewhere" }),
      ]),
      {
        onSyncNow,
        trashActionFor: () => async () => {
          throw new Error("trash failed");
        },
      },
    );
    await clickElement(findButton("Move to trash"));
    await clickElement(findButton("Delete"));
    expect(document.body.textContent).toContain("Move Openings to trash?");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "could not be completed",
    );
    expect(onSyncNow).not.toHaveBeenCalled();
  });

  it("does not ask about the trash again after the synced files were removed meanwhile", async () => {
    const attention = makeSnapshot({ status: "attention", count: 1 }, [
      makeFile("f-1", "Openings", { kind: "removedElsewhere" }),
    ]);
    const overrides = { trashActionFor: () => async () => {} };
    await renderDialog(attention, overrides);
    await clickElement(findButton("Move to trash"));
    expect(document.body.textContent).toContain("Move Openings to trash?");
    await renderDialog(makeSnapshot({ status: "removing", done: 0, total: 1 }), overrides);
    await renderDialog(attention, overrides);
    expect(findButton("Upload again")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Move Openings to trash?");
  });

  it("offers no trash for a file the Library does not list", async () => {
    await renderDialog(
      makeSnapshot({ status: "attention", count: 1 }, [
        makeFile("f-1", "Openings", { kind: "removedElsewhere" }),
      ]),
    );
    expect(findButton("Upload again")).toBeTruthy();
    expect(findButton("Move to trash")).toBeUndefined();
  });

  it("says that a website file only has the same name and when to keep both", async () => {
    const conflicted = makeFile("f-1", "Tournament", {
      kind: "conflict",
      serverVersion: 7,
      localSha: "abc",
      lastAttempt: null,
      sameName: true,
    });
    await renderDialog(makeSnapshot({ status: "attention", count: 1 }, [conflicted]), {});
    expect(document.body.textContent).toContain("Same name, different content");
    expect(document.body.textContent).not.toContain("Changed on another device");
    const choose = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Choose version",
    );
    await act(async () => {
      choose?.click();
    });
    expect(document.body.textContent).toContain(
      '"Tournament" on this device and the file with this name on ChessRiddle have different content.',
    );
    expect(document.body.textContent).toContain('If they are different files, choose "Keep both".');
    expect(document.body.textContent).not.toContain("Changed on two devices");
  });

  it("renders sync-off explanation, limits, file checkboxes, oversized marker, and deselected turn-on", async () => {
    const f1 = makeFile("f-1", "Sicilian", { kind: "pending" }, true, "Openings");
    const f2 = makeFile("f-2", "Mega", { kind: "tooLarge" }, true);
    const onTurnOn = vi.fn(async () => {});

    await renderDialog(makeSnapshot({ status: "off" }, [f1, f2], { active: false }), { onTurnOn });

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Selected PGN files and game databases");
    expect(dialog.textContent).toContain("private Library on ChessRiddle");
    expect(dialog.textContent).toContain("website only reads them");
    expect(dialog.textContent).toContain("Downloaded game histories are not synced.");
    expect(dialog.textContent).toContain("100 files, 5 MB, 40,000 moves and 5,000 games per file");
    expect(dialog.textContent).toContain("Openings");
    expect(dialog.textContent).toContain("Too large");

    const checkboxes = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes.every((cb) => cb.checked)).toBe(true);

    await clickElement(checkboxes[1]);
    expect(checkboxes[1].checked).toBe(false);

    await clickElement(findButton("Turn on sync"));
    expect(onTurnOn).toHaveBeenCalledWith([f2.handle]);
  });

  it("renders mixed PGN and DatabaseHandle rows, seeds unchecked over-cap DBs with Too many games badge, allows checking them, and re-seeds on active->false", async () => {
    const pgn = makeFile("f-1", "Sicilian", { kind: "pending" }, true, "Openings");
    const personalDb = makeDatabase("db-1", "Club Games", { kind: "pending" }, true);
    const megaDb = makeDatabase("db-2", "Mega Database", { kind: "tooManyGames" }, false);
    const onTurnOn = vi.fn(async () => {});
    const onSetFileSelected = vi.fn(async () => {});

    await renderDialog(
      makeSnapshot({ status: "off" }, [pgn, personalDb, megaDb], { active: false }),
      { onTurnOn, onSetFileSelected },
    );

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Club Games");
    expect(dialog.textContent).toContain("Mega Database");
    expect(dialog.textContent).toContain("Too many games");

    const checkboxes = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(checkboxes).toHaveLength(3);
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(true);
    expect(checkboxes[2].checked).toBe(false);

    // Turning on as-is sends Mega Database in deselected.
    await clickElement(findButton("Turn on sync"));
    expect(onTurnOn).toHaveBeenLastCalledWith([megaDb.handle]);

    // Checking Mega Database before Turn on omits it from deselected (user explicitly opted in).
    await clickElement(checkboxes[2]);
    expect(checkboxes[2].checked).toBe(true);
    await clickElement(findButton("Turn on sync"));
    expect(onTurnOn).toHaveBeenLastCalledWith([]);

    // Active mode: toggling a DatabaseHandle row forwards the exact DatabaseHandle.
    await renderDialog(
      makeSnapshot(
        { status: "synced" },
        [
          { ...pgn, status: { kind: "synced" } },
          { ...personalDb, status: { kind: "synced" } },
          { ...megaDb, selected: false, status: { kind: "tooManyGames" } },
        ],
        { active: true },
      ),
      { onTurnOn, onSetFileSelected },
    );
    const activeBoxes = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    await clickElement(activeBoxes[1]);
    expect(onSetFileSelected).toHaveBeenCalledWith(personalDb.handle, false);

    // Turning off with Keep while dialog stays open (active -> false) re-seeds unchecked Mega.
    await renderDialog(
      makeSnapshot({ status: "off" }, [pgn, personalDb, megaDb], { active: false }),
      { onTurnOn, onSetFileSelected },
    );
    const afterKeepBoxes = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(afterKeepBoxes[0].checked).toBe(true);
    expect(afterKeepBoxes[1].checked).toBe(true);
    expect(afterKeepBoxes[2].checked).toBe(false);
    expect(dialog.textContent).toContain("Too many games");
  });

  it("renders empty off folder message when there are no PGN files or databases yet", async () => {
    await renderDialog(makeSnapshot({ status: "off" }, [], { active: false }));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("No PGN files or game databases yet.");
    expect(findButton("Turn on sync")).toBeDefined();
  });

  it("renders off-mode folderUnavailable without file list, Turn on sync, Sync now, or Turn off sync", async () => {
    await renderDialog(makeSnapshot({ status: "folderUnavailable" }, [], { active: false }));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("This Library folder is currently unavailable.");
    expect(dialog.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(findButton("Turn on sync")).toBeUndefined();
    expect(findButton("Sync now")).toBeUndefined();
    expect(findButton("Turn off sync")).toBeUndefined();
  });

  it("renders every file status vocabulary item in plain words when sync is on", async () => {
    const statuses: [LibrarySyncFileStatus, string][] = [
      [{ kind: "synced" }, "Synced"],
      [{ kind: "pending" }, "Waiting"],
      [{ kind: "uploading" }, "Uploading"],
      [{ kind: "notSelected" }, "Not selected"],
      [{ kind: "tooLarge" }, "Too large"],
      [{ kind: "tooManyMoves" }, "Too many moves"],
      [{ kind: "tooManyGames" }, "Too many games"],
      [
        { kind: "invalidPgn", gameNumber: 4, problem: null, header: null },
        "Game 4 could not be read",
      ],
      [
        { kind: "invalidPgn", gameNumber: null, problem: null, header: null },
        "Could not be read as PGN",
      ],
      [{ kind: "unsupportedVariant" }, "Variant not supported"],
      [{ kind: "tooComplex" }, "Too complex"],
      [{ kind: "commentTooLong" }, "Comment too long"],
      [{ kind: "empty" }, "No games"],
      [{ kind: "libraryFull" }, "Library is full"],
      [{ kind: "storageFull" }, "Storage is full"],
      [{ kind: "unreadable" }, "File could not be read"],
      [{ kind: "rejected" }, "Not accepted by the website"],
      [{ kind: "removedElsewhere" }, "Removed on another computer"],
    ];

    const files = statuses.map(([status, _text], index) =>
      makeFile(`f-${index}`, `File ${index}`, status, status.kind !== "notSelected"),
    );

    await renderDialog(makeSnapshot({ status: "attention", count: 12 }, files));

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("12 files could not be synced.");
    for (const [, expectedText] of statuses) {
      expect(dialog.textContent).toContain(expectedText);
    }
  });

  it("shows a new file without games as having none, without a warning", async () => {
    await renderDialog(
      makeSnapshot({ status: "synced" }, [
        makeFile("f-1", "Endgames", { kind: "noGamesYet" }, true),
      ]),
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    const badge = dialog.querySelector(".mantine-Badge-root")!;
    expect(badge.textContent).toBe("No games");
    expect(badge.getAttribute("style")).toContain("gray");
  });

  it("names the top folder of own online games translated, other folders by their name on disk", async () => {
    i18nInstance.addResourceBundle("de-DE", "translation", deDE.translation);
    await i18nInstance.changeLanguage("de-DE");
    try {
      await renderDialog(
        makeSnapshot({ status: "synced" }, [
          makeFile("f-1", "Lichess", { kind: "synced" }, true, "Online games/2025"),
          makeFile("f-2", "Verein", { kind: "synced" }, true, "Club/Online games"),
        ]),
      );
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain("Online-Partien/2025");
      expect(dialog.textContent).toContain("Club/Online games");
      expect(dialog.textContent).not.toContain("Online games/2025");
    } finally {
      await i18nInstance.changeLanguage("en-US");
    }
  });

  it("names the rejected game and the reason under the file", async () => {
    const files = [
      makeFile("f-full", "Turnierpartien", {
        kind: "invalidPgn",
        gameNumber: 65,
        problem: "illegalMove",
        header: {
          white: "Müller",
          black: "Beck",
          event: "Club championship",
          date: "2026.10.12",
          round: "3",
        },
      }),
      makeFile("f-reason", "Reason only", {
        kind: "invalidPgn",
        gameNumber: 2,
        problem: "invalidPosition",
        header: null,
      }),
      makeFile("f-white", "White only", {
        kind: "invalidPgn",
        gameNumber: 7,
        problem: null,
        header: { white: "Müller", black: null, event: null, date: null, round: null },
      }),
      makeFile("f-empty", "Empty game", {
        kind: "invalidPgn",
        gameNumber: 4,
        problem: "emptyGame",
        header: null,
      }),
      makeFile("f-none", "Nothing known", {
        kind: "invalidPgn",
        gameNumber: 9,
        problem: null,
        header: null,
      }),
    ];
    await renderDialog(makeSnapshot({ status: "attention", count: 5 }, files));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Game 65 could not be read");
    expect(dialog.textContent).toContain(
      "Müller – Beck, Club championship, 2026.10.12, Round 3 · Illegal move",
    );
    expect(dialog.textContent).toContain("Invalid starting position");
    expect(dialog.textContent).toContain("No headers and no moves");
    expect(dialog.textContent).toContain("Müller – ?");
  });

  it.each<[LibrarySyncState, string]>([
    [{ status: "syncing", done: 2, total: 4 }, "Syncing 2 of 4…"],
    [{ status: "synced" }, "All selected files are synced."],
    [{ status: "attention", count: 1 }, "1 file could not be synced."],
    [{ status: "attention", count: 2 }, "2 files could not be synced."],
    [{ status: "offline" }, "Offline. Sync will continue when ChessRiddle is reachable."],
    [{ status: "serverBusy" }, "ChessRiddle is busy. Sync will retry automatically."],
    [
      { status: "serverError" },
      "ChessRiddle could not complete the request. Sync will retry automatically.",
    ],
    [
      { status: "signInNeeded" },
      "Your ChessRiddle session expired. Sign in again under Accounts to continue syncing.",
    ],
    [{ status: "unavailable" }, "Library sync is not available on ChessRiddle yet."],
    [
      { status: "folderUnavailable" },
      "This Library folder is currently unavailable. No files were removed from ChessRiddle.",
    ],
    [
      { status: "databaseFolderUnavailable" },
      "The database folder is currently unavailable, so its databases are not synced. Nothing was removed from ChessRiddle.",
    ],
    [
      { status: "databaseFolderChanged", count: 2 },
      "Synced databases that are not in the new database folder: 2. Database sync is paused until you choose.",
    ],
    [{ status: "localError" }, "Could not read or save local sync state."],
    [
      { status: "keyringError" },
      'This computer\'s keyring could not be read or written, so sync cannot use your ChessRiddle sign-in. Unlock the keyring, then choose "Sync now".',
    ],
    [
      { status: "otherFolder" },
      "Sync is on for another Library folder. Turn off sync there before turning it on for this folder.",
    ],
    [{ status: "removing", done: 0, total: 0 }, "Removing synced files from ChessRiddle (0 of 0)…"],
  ])("renders state summary for %s", async (state, expectedText) => {
    await renderDialog(makeSnapshot(state));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(expectedText);
  });

  it.each<[LibrarySyncError, string]>([
    ["busy", "Sync is busy. Try again in a moment."],
    ["localStorage", "Could not read or save local sync state."],
    [
      "invalidWorkspace",
      "This Library folder is currently unavailable. No files were removed from ChessRiddle.",
    ],
    ["notActive", "Sync is currently turned off."],
    ["unavailable", "Library sync is not available on ChessRiddle yet."],
  ])("renders command error alert for %s", async (error, expectedText) => {
    await renderDialog(makeSnapshot({ status: "synced" }), { error });
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(expectedText);
  });

  it.each(["keep", "remove"] as const)(
    "sends the %s answer for databases missing from the new folder, and only then asks",
    async (answer) => {
      const onAnswerDatabaseFolder = vi.fn(async () => {});
      await renderDialog(makeSnapshot({ status: "databaseFolderChanged", count: 2 }), {
        onAnswerDatabaseFolder,
      });
      const label = answer === "keep" ? "Keep copies" : "Remove copies";
      const button = () =>
        [...document.querySelectorAll('[role="dialog"] button')].find(
          (candidate) => candidate.textContent === label,
        ) as HTMLButtonElement | undefined;
      await act(async () => button()!.click());
      expect(onAnswerDatabaseFolder).toHaveBeenCalledExactlyOnceWith(answer);

      await renderDialog(makeSnapshot({ status: "databaseFolderUnavailable" }));
      expect(button()).toBeUndefined();
    },
  );

  it("handles file selection toggle, Sync now, busy disabling, and Turn off keep/remove confirmation", async () => {
    const f1 = makeFile("f-1", "Repertoire", { kind: "synced" }, true);
    const onSetFileSelected = vi.fn(async () => {});
    const onSyncNow = vi.fn(async () => {});
    const onTurnOff = vi.fn(async () => {});

    await renderDialog(makeSnapshot({ status: "synced" }, [f1]), {
      onSetFileSelected,
      onSyncNow,
      onTurnOff,
    });

    const dialog = document.querySelector('[role="dialog"]')!;
    const checkbox = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await clickElement(checkbox);
    expect(onSetFileSelected).toHaveBeenCalledWith(f1.handle, false);

    await clickElement(findButton("Sync now"));
    expect(onSyncNow).toHaveBeenCalledTimes(1);

    // Busy disables checkboxes and Turn off sync.
    await renderDialog(makeSnapshot({ status: "synced" }, [f1]), { busy: true });
    expect(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    expect(findButton("Turn off sync")!.disabled).toBe(true);

    await renderDialog(makeSnapshot({ status: "synced" }, [f1]), {
      onSetFileSelected,
      onSyncNow,
      onTurnOff,
    });

    await clickElement(findButton("Turn off sync"));
    const radios = [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios).toHaveLength(2);
    expect(radios[0].checked).toBe(true);
    expect(radios[1].checked).toBe(false);

    await clickElement(findButton("Turn off sync"));
    expect(onTurnOff).toHaveBeenCalledWith("keep");

    await clickElement(radios[1]);
    await clickElement(findButton("Turn off sync"));
    expect(onTurnOff).toHaveBeenCalledWith("remove");

    await clickElement(findButton("Cancel"));
    expect(dialog.querySelectorAll('input[type="radio"]')).toHaveLength(0);
  });

  it("resets local deselections and turn-off confirmation across workspace changes and state transitions", async () => {
    const f1 = makeFile("f-1", "Sicilian", { kind: "pending" }, true);

    // Off mode: deselect f1, then transition to active -> back to off resets deselections.
    await renderDialog(makeSnapshot({ status: "off" }, [f1], { active: false }));
    const checkbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await clickElement(checkbox);
    expect(checkbox.checked).toBe(false);

    await renderDialog(makeSnapshot({ status: "synced" }, [f1], { active: true }));
    await clickElement(findButton("Turn off sync"));
    expect(document.querySelectorAll('input[type="radio"]')).toHaveLength(2);

    // Transitioning to removing clears turnOffConfirm.
    await renderDialog(
      makeSnapshot({ status: "removing", done: 1, total: 2 }, [], { active: true }),
    );
    expect(document.querySelectorAll('input[type="radio"]')).toHaveLength(0);

    // Back to off: f1 is selected again.
    await renderDialog(makeSnapshot({ status: "off" }, [f1], { active: false }));
    expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);

    // Workspace change also resets turnOffConfirm.
    await renderDialog(makeSnapshot({ status: "synced" }, [f1], { active: true }));
    await clickElement(findButton("Turn off sync"));
    expect(document.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    await renderDialog(
      makeSnapshot({ status: "synced" }, [f1], { active: true, ws: otherWorkspace }),
    );
    expect(document.querySelectorAll('input[type="radio"]')).toHaveLength(0);
  });

  it("shows only Turn off sync with keep or remove choice in otherFolder mode", async () => {
    const onTurnOff = vi.fn(async () => {});
    await renderDialog(makeSnapshot({ status: "otherFolder" }), { onTurnOff });

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("another Library folder");
    expect(findButton("Sync now")).toBeUndefined();
    expect(findButton("Turn on sync")).toBeUndefined();

    await clickElement(findButton("Turn off sync"));
    const radios = [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios[0].checked).toBe(true);
    await clickElement(findButton("Turn off sync"));
    expect(onTurnOff).toHaveBeenCalledWith("keep");
  });

  it("shows progress and no other actions in removing mode, including total 0", async () => {
    await renderDialog(makeSnapshot({ status: "removing", done: 3, total: 10 }));

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Removing synced files from ChessRiddle (3 of 10)…");
    expect(dialog.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("30");
    expect(findButton("Sync now")).toBeUndefined();
    expect(findButton("Turn off sync")).toBeUndefined();
    expect(findButton("Turn on sync")).toBeUndefined();

    await renderDialog(makeSnapshot({ status: "removing", done: 0, total: 0 }));
    expect(dialog.textContent).toContain("Removing synced files from ChessRiddle (0 of 0)…");
    expect(dialog.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("0");
  });

  it("renders no checkboxes and keeps Turn off sync and Sync now for an active pausing snapshot with no files", async () => {
    const onSyncNow = vi.fn(async () => {});
    const onTurnOff = vi.fn(async () => {});
    await renderDialog(makeSnapshot({ status: "offline" }, [], { active: true }), {
      onSyncNow,
      onTurnOff,
    });

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(
      "Offline. Sync will continue when ChessRiddle is reachable.",
    );
    expect(dialog.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(findButton("Turn off sync")).toBeDefined();
    expect(findButton("Sync now")).toBeDefined();
  });
});
