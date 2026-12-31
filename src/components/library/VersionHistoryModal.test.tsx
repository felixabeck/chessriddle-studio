import type { DatabaseHandle, FileVersion, FileWorkspaceHandle, VersionList } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import enUS from "@/translation/en-US.json";
import { MantineProvider } from "@mantine/core";
import i18next from "i18next";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parentFolderOf } from "@/components/files/file";
import type { Entry } from "@/components/files/file";
import { fileWriteRevision } from "@/platform/fileWrites";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { createDatabaseTab } from "@/components/databases/openDatabaseTab";
import { databaseTabStore } from "@/state/store/database";
import { resetDatabaseTabs } from "@/tests/databaseTabs";
import type { SuccessDatabaseInfo } from "@/utils/db";
import useSWR from "swr";
import { VersionHistoryModal } from "./VersionHistoryModal";
import { versionNameStamp } from "./versionTime";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

const tauriMock = vi.hoisted(() => ({
  listVersions: vi.fn(),
  restoreFileVersion: vi.fn(),
  restoreDatabaseVersion: vi.fn(),
  restoreVersionAsCopy: vi.fn(),
  setDatabaseVersionHistory: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({ tauri: tauriMock }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("@/components/common/AppModal", () => ({
  default: ({
    opened,
    onClose,
    children,
  }: {
    opened: boolean;
    onClose: () => void;
    children: ReactNode;
  }) =>
    opened ? (
      <div role="dialog">
        <button onClick={onClose}>Close dialog</button>
        {children}
      </div>
    ) : null,
}));

const file: FileWorkspaceHandle = { id: { id: "file-1" }, kind: "fileWorkspace" } as never;
const database: DatabaseHandle = { id: { id: "db-1" }, kind: "database" } as never;

function version(id: string, overrides: Partial<FileVersion> = {}): FileVersion {
  return {
    id,
    createdAt: "2026-11-30T09:15:00Z",
    gameCount: 12,
    size: 2048,
    hasPractice: false,
    reason: "edit",
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await i18next.use(initReactI18next).init({
    lng: "en-US",
    resources: { "en-US": enUS },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  for (const mock of Object.values(tauriMock)) mock.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(node: ReactNode) {
  await act(async () => {
    root.render(
      <MantineProvider>
        <I18nextProvider i18n={i18next}>{node}</I18nextProvider>
      </MantineProvider>,
    );
  });
}

function button(label: string, index = 0): HTMLButtonElement {
  const matches = [...container.querySelectorAll("button")].filter(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!matches[index]) throw new Error(`no button ${label}`);
  return matches[index];
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
  });
}

describe("VersionHistoryModal", () => {
  it("restores a PGN version after confirming and reloads the list", async () => {
    const list: VersionList = {
      enabled: true,
      versions: [version("v2", { reason: "beforeRestore" }), version("v1", { hasPractice: true })],
    };
    tauriMock.listVersions.mockResolvedValue(list);
    tauriMock.restoreFileVersion.mockResolvedValue(null);
    const before = fileWriteRevision(file);
    // The file's views read again only once the listing has its new game count.
    const onChanged = vi.fn(async () => expect(fileWriteRevision(file)).toBe(before));
    await render(
      <VersionHistoryModal
        opened
        onClose={() => {}}
        source={{ kind: "file", file }}
        name="Repertoire White"
        copyDestination={() => {
          throw new Error("unused");
        }}
        onChanged={onChanged}
      />,
    );
    expect(tauriMock.listVersions).toHaveBeenCalledWith({ kind: "file", file });
    expect(container.textContent).toContain("Before a restore");
    expect(container.textContent).toContain("Games: 12");
    expect(container.textContent).toContain("with practice progress");

    await click(button("Restore", 1));
    expect(tauriMock.restoreFileVersion).not.toHaveBeenCalled();
    expect(container.textContent).toContain("so you can undo this");
    expect(container.textContent).toContain("Practice progress goes back to that state too.");

    await click(button("Restore"));
    expect(tauriMock.restoreFileVersion).toHaveBeenCalledWith(file, "v1");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(fileWriteRevision(file)).toBe(before + 1);
    expect(tauriMock.listVersions).toHaveBeenCalledTimes(2);
  });

  it("asks before restoring a database whose current state cannot be saved", async () => {
    tauriMock.listVersions.mockResolvedValue({ enabled: true, versions: [version("d1")] });
    tauriMock.restoreDatabaseVersion
      .mockResolvedValueOnce("safetyVersionFailed")
      .mockResolvedValueOnce("restored");
    const onChanged = vi.fn();
    const tab = createDatabaseTab({
      database: { type: "success", file: database } as SuccessDatabaseInfo,
    })!;
    databaseTabStore(tab)!.getState().setGamesSelectedGameId(5);
    const readGames = vi.fn(async () => "games");
    function OpenList() {
      useSWR(["games", database, {}], readGames);
      return null;
    }
    await render(
      <>
        <OpenList />
        <VersionHistoryModal
          opened
          onClose={() => {}}
          source={{ kind: "database", file: database }}
          name="Tournament games"
          copyDestination={() => {
            throw new Error("unused");
          }}
          onChanged={onChanged}
        />
      </>,
    );
    readGames.mockClear();
    await click(button("Restore"));
    await click(button("Restore"));
    expect(tauriMock.restoreDatabaseVersion).toHaveBeenLastCalledWith(database, "d1", false);
    expect(onChanged).not.toHaveBeenCalled();
    expect(container.textContent).toContain("The database may be damaged");

    await click(button("Restore anyway"));
    expect(tauriMock.restoreDatabaseVersion).toHaveBeenLastCalledWith(database, "d1", true);
    expect(onChanged).toHaveBeenCalledTimes(1);
    // The restored content has its own numbers: an open tab reads again and selects nothing.
    expect(readGames).toHaveBeenCalledTimes(1);
    expect(databaseTabStore(tab)!.getState().games.selectedGameId).toBeUndefined();
    resetDatabaseTabs();
  });

  it("switches database history and shows the off state", async () => {
    tauriMock.listVersions
      .mockResolvedValueOnce({ enabled: false, versions: [] })
      .mockResolvedValueOnce({ enabled: true, versions: [] });
    tauriMock.setDatabaseVersionHistory.mockResolvedValue(null);
    await render(
      <VersionHistoryModal
        opened
        onClose={() => {}}
        source={{ kind: "database", file: database }}
        name="Tournament games"
        copyDestination={() => {
          throw new Error("unused");
        }}
        onChanged={() => {}}
      />,
    );
    expect(container.textContent).toContain("Version history is off for this database.");
    const toggle = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await click(toggle);
    expect(tauriMock.setDatabaseVersionHistory).toHaveBeenCalledWith(database, true);
    expect(tauriMock.listVersions).toHaveBeenCalledTimes(2);
  });

  it("restores a version as a copy at the caller's destination", async () => {
    const listed = version("v1");
    tauriMock.listVersions.mockResolvedValue({ enabled: true, versions: [listed] });
    tauriMock.restoreVersionAsCopy.mockResolvedValue({ kind: "file", entry: { name: "copy" } });
    const destination = {
      kind: "file" as const,
      workspace: file,
      parent: file,
      name: "copy",
      metadata: { type: "repertoire" as const, tags: [] },
    };
    const onChanged = vi.fn();
    await render(
      <VersionHistoryModal
        opened
        onClose={() => {}}
        source={{ kind: "file", file }}
        name="Repertoire White"
        copyDestination={() => destination}
        onChanged={onChanged}
      />,
    );
    await click(button("Restore as copy"));
    expect(tauriMock.restoreVersionAsCopy).toHaveBeenCalledWith(
      { kind: "file", file },
      "v1",
      destination,
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("does not reload when the parent re-renders with an equal source", async () => {
    tauriMock.listVersions.mockResolvedValue({ enabled: true, versions: [version("v1")] });
    const view = (name: string) => (
      <VersionHistoryModal
        opened
        onClose={() => {}}
        source={{ kind: "file", file }}
        name={name}
        copyDestination={() => {
          throw new Error("unused");
        }}
        onChanged={() => {}}
      />
    );
    await render(view("Repertoire White"));
    await render(view("Repertoire White (renamed)"));
    expect(tauriMock.listVersions).toHaveBeenCalledTimes(1);
  });

  it("shows the restored state when a restore was applied but not confirmed on disk", async () => {
    tauriMock.listVersions.mockResolvedValue({ enabled: true, versions: [version("v1")] });
    // The shape a native command rejects with (Error::CommittedDurabilityUncertain).
    tauriMock.restoreFileVersion.mockRejectedValue({
      tag: "backend-error",
      category: "durability",
      message: "Committed but durability uncertain: practice state",
    });
    const before = fileWriteRevision(file);
    // A failing Library refresh must not hide the restore's own outcome.
    const onChanged = vi.fn().mockRejectedValue(new Error("refresh failed"));
    await render(
      <VersionHistoryModal
        opened
        onClose={() => {}}
        source={{ kind: "file", file }}
        name="Repertoire White"
        copyDestination={() => {
          throw new Error("unused");
        }}
        onChanged={onChanged}
      />,
    );
    await click(button("Restore"));
    await click(button("Restore"));
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(fileWriteRevision(file)).toBe(before + 1);
    expect(tauriMock.listVersions).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain("so you can undo this");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Do not retry");
  });

  it("drops a failure's message when the restore question opens or is cancelled", async () => {
    tauriMock.listVersions.mockResolvedValue({ enabled: true, versions: [version("v1")] });
    tauriMock.restoreVersionAsCopy.mockRejectedValue(new Error("disk full"));
    await render(
      <VersionHistoryModal
        opened
        onClose={() => {}}
        source={{ kind: "file", file }}
        name="Repertoire White"
        copyDestination={() => ({}) as never}
        onChanged={vi.fn()}
      />,
    );
    await click(button("Restore as copy"));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    await click(button("Restore"));
    expect(container.textContent).toContain("so you can undo this");
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // And a failed restore's message does not stay over the list once the question is left.
    tauriMock.restoreFileVersion.mockRejectedValue(new Error("disk full"));
    for (const leave of ["Cancel", "Close dialog"]) {
      await click(button("Restore"));
      expect(container.querySelector('[role="alert"]')).not.toBeNull();
      await click(button(leave));
      expect(container.querySelector('[role="alert"]')).toBeNull();
      // Back to the question from the list, for the next way out.
      expect(button("Restore as copy")).toBeDefined();
      await click(button("Restore"));
    }
  });

  it("announces that the versions could not be read", async () => {
    tauriMock.listVersions.mockRejectedValue(new Error("store unreadable"));
    await render(
      <VersionHistoryModal
        opened
        onClose={() => {}}
        source={{ kind: "file", file }}
        name="Repertoire White"
        copyDestination={() => {
          throw new Error("unused");
        }}
        onChanged={vi.fn()}
      />,
    );
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });
});

describe("version helpers", () => {
  it("names a copy with a file-name-safe local timestamp", () => {
    expect(versionNameStamp("2026-11-30T09:05:00")).toBe("2026-11-30 09.05");
  });

  it("finds a file's folder, falling back to the workspace root", () => {
    const rootHandle = { id: { id: "root" } } as FileWorkspaceHandle;
    const folder = { id: { id: "folder" } } as FileWorkspaceHandle;
    const nested = { id: { id: "nested" } } as FileWorkspaceHandle;
    const top = { id: { id: "top" } } as FileWorkspaceHandle;
    const entries = [
      { type: "file", handle: top, name: "top" },
      {
        type: "directory",
        handle: folder,
        name: "Openings",
        lastModified: 0,
        children: [{ type: "file", handle: nested, name: "nested" }],
      },
    ] as unknown as Entry[];
    const key = fileWorkspaceKey;
    expect(parentFolderOf(entries, key(nested), rootHandle)).toBe(folder);
    expect(parentFolderOf(entries, key(top), rootHandle)).toBe(rootHandle);
  });
});
