import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { secondWindowViewAtom } from "@/state/secondWindow";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { ErrorCategory } from "@/bindings";
import englishCatalogue from "@/translation/en-US.json";

const mocks = vi.hoisted(() => ({
  language: "en-US",
  mutate: vi.fn(),
  mutateTrash: vi.fn(),
  trashData: { items: [] as Array<unknown>, olderCount: 0, cursor: null as unknown },
  trashError: undefined as unknown,
  listFileWorkspace: vi.fn(),
  listWorkspaceTrash: vi.fn(),
  emptyWorkspaceTrash: vi.fn(),
  trashWorkspaceEntry: vi.fn(),
  restoreWorkspaceTrashItem: vi.fn(),
  deleteWorkspaceTrashItem: vi.fn(),
  moveWorkspaceEntry: vi.fn(),
  createWorkspaceFile: vi.fn(),
  createWorkspaceDirectory: vi.fn(),
  renameWorkspaceFile: vi.fn(),
  renameWorkspaceFolder: vi.fn(),
  writeWorkspaceFileMetadata: vi.fn(),
  sharedColor: vi.fn(),
  setGamesOrientation: vi.fn(),
  issueFileWorkspace: vi.fn(),
  setWorkspace: vi.fn(),
  setWorkspaceDisplayName: vi.fn(),
  notify: vi.fn(),
  tabs: [] as Array<unknown>,
  setTabs: (update: unknown) => {
    mocks.tabs =
      typeof update === "function"
        ? (update as (tabs: Array<unknown>) => Array<unknown>)(mocks.tabs)
        : (update as Array<unknown>);
    return true;
  },
  recentFiles: [] as Array<{
    name: string;
    handle: { id: { id: string }; kind: string };
    type: string;
    lastOpened: number;
  }>,
  setRecentFiles: (update: unknown) => {
    mocks.recentFiles =
      typeof update === "function"
        ? (update as (files: typeof mocks.recentFiles) => typeof mocks.recentFiles)(
            mocks.recentFiles,
          )
        : (update as typeof mocks.recentFiles);
  },
  data: [] as Array<unknown> | undefined,
  cardMounts: [] as string[],
  error: undefined as unknown,
  realSWR: false,
  workspace: undefined as unknown,
}));
const stateAtoms = vi.hoisted(() => ({
  fileWorkspaceAtom: {},
  fileWorkspaceDisplayNameAtom: {},
  fontSizeAtom: {},
  tabsAtom: {},
  trainingPauseRevisionAtom: {},
  updateRecentFilesAtom: {},
}));

vi.mock("@/platform/tauri", async () => {
  const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
  return {
    ...actual,
    tauri: {
      listFileWorkspace: mocks.listFileWorkspace,
      listWorkspaceTrash: mocks.listWorkspaceTrash,
      emptyWorkspaceTrash: mocks.emptyWorkspaceTrash,
      trashWorkspaceEntry: mocks.trashWorkspaceEntry,
      restoreWorkspaceTrashItem: mocks.restoreWorkspaceTrashItem,
      deleteWorkspaceTrashItem: mocks.deleteWorkspaceTrashItem,
      moveWorkspaceEntry: mocks.moveWorkspaceEntry,
      createWorkspaceFile: mocks.createWorkspaceFile,
      createWorkspaceDirectory: mocks.createWorkspaceDirectory,
      renameWorkspaceFile: mocks.renameWorkspaceFile,
      renameWorkspaceFolder: mocks.renameWorkspaceFolder,
      writeWorkspaceFileMetadata: mocks.writeWorkspaceFileMetadata,
      setGamesOrientation: mocks.setGamesOrientation,
      issueFileWorkspace: mocks.issueFileWorkspace,
    },
  };
});
vi.mock("jotai", async (original) => ({
  ...(await original<typeof import("jotai")>()),
  useAtomValue: (atom: object) => {
    if (atom === stateAtoms.fontSizeAtom) return 100;
    if (atom === stateAtoms.tabsAtom) return mocks.tabs;
    if (atom === stateAtoms.trainingPauseRevisionAtom) return 0;
    if (atom === secondWindowViewAtom) return null;
    throw new Error("Unexpected atom");
  },
  useSetAtom: (atom: object) => {
    if (atom === stateAtoms.tabsAtom) return mocks.setTabs;
    if (atom === stateAtoms.updateRecentFilesAtom) return mocks.setRecentFiles;
    throw new Error("Unexpected atom");
  },
  useAtom: (atom: object) =>
    atom === stateAtoms.fileWorkspaceAtom
      ? [mocks.workspace === undefined ? workspace : mocks.workspace, mocks.setWorkspace]
      : ["", mocks.setWorkspaceDisplayName],
}));
vi.mock("@/state/atoms", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/atoms")>()),
  ...stateAtoms,
}));
vi.mock("swr", async () => {
  const actual = await vi.importActual<typeof import("swr")>("swr");
  return {
    ...actual,
    default: (...args: Parameters<typeof actual.default>) =>
      mocks.realSWR
        ? actual.default(...args)
        : Array.isArray(args[0]) && args[0][0] === "workspace-trash"
          ? { data: mocks.trashData, error: mocks.trashError, mutate: mocks.mutateTrash }
          : { data: mocks.data, error: mocks.error, mutate: mocks.mutate },
    useSWRConfig: () => {
      const config = actual.useSWRConfig();
      return mocks.realSWR ? config : { ...config, mutate: mocks.mutate };
    },
  };
});
vi.mock("react-i18next", async () => {
  const { default: catalogue } = await import("@/translation/en-US.json");
  const { default: german } = await import("@/translation/de-DE.json");
  return {
    useTranslation: () => ({
      i18n: { language: mocks.language },
      t: (key: string, options?: { defaultValue?: string; name?: string }) =>
        key === "Library.Folders.OnlineGames" && mocks.language === "de-DE"
          ? german.translation[key]
          : key === "Common.NameAlreadyUsed" || key.startsWith("Files.Refusal.")
            ? catalogue.translation[key as keyof typeof catalogue.translation]
            : options?.defaultValue?.replace("{{name}}", options.name || "") || key,
    }),
  };
});
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/i18n", () => ({
  default: {
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  },
}));
vi.mock("@mantine/core", async (importOriginal) => {
  const { createContext, useContext } = await import("react");
  const RadioContext = createContext({ value: "", onChange: (_value: string) => {} });
  const Radio = Object.assign(
    ({ value, label }: { value: string; label: string }) => {
      const group = useContext(RadioContext);
      return (
        <label>
          <input
            type="radio"
            value={value}
            checked={group.value === value}
            onChange={() => group.onChange(value)}
          />
          {label}
        </label>
      );
    },
    {
      Group: ({
        label,
        value,
        onChange,
        children,
      }: {
        label: string;
        value: string;
        onChange: (value: string) => void;
        children: React.ReactNode;
      }) => (
        <RadioContext.Provider value={{ value, onChange }}>
          <div role="radiogroup" aria-label={label}>
            {children}
          </div>
        </RadioContext.Provider>
      ),
    },
  );
  return {
    ...(await importOriginal<typeof import("@mantine/core")>()),
    Button: ({
      children,
      loading,
      leftSection: _leftSection,
      rightSection: _rightSection,
      ...props
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
      loading?: boolean;
      leftSection?: React.ReactNode;
      rightSection?: React.ReactNode;
    }) => (
      <button {...props} disabled={props.disabled || loading}>
        {children}
      </button>
    ),
    // The menu is always open here, so its items are plain buttons beside the target.
    Menu: (await import("@/tests/mantineMenuStub")).MenuStub,
    ActionIcon: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
      <button type="button" {...props}>
        {children}
      </button>
    ),
    // Tooltips need the Mantine provider this suite does without.
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    Center: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Input: ({
      leftSection: _leftSection,
      ...props
    }: React.InputHTMLAttributes<HTMLInputElement> & { leftSection?: React.ReactNode }) => (
      <input {...props} />
    ),
    Modal: ({
      opened,
      title,
      children,
      onClose,
    }: {
      opened: boolean;
      title: string;
      children: React.ReactNode;
      onClose: () => void;
    }) =>
      opened ? (
        <div role="dialog" aria-label={title}>
          <button onClick={onClose}>Close dialog</button>
          {children}
        </div>
      ) : null,
    Paper: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Box: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Radio,
    ScrollArea: {
      Autosize: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    },
    SegmentedControl: ({
      disabled,
      value,
      onChange,
      data,
    }: {
      disabled?: boolean;
      value?: string;
      onChange?: (value: string) => void;
      data?: { label: string; value: string }[];
    }) => (
      <fieldset aria-label="Color" disabled={disabled}>
        {(data ?? []).map((item) => (
          <button
            key={item.value}
            type="button"
            data-testid={`color-${item.value}`}
            aria-pressed={value === item.value}
            onClick={() => onChange?.(item.value)}
          >
            {item.label}
          </button>
        ))}
      </fieldset>
    ),
    Select: ({
      "aria-label": ariaLabel,
      label,
      value,
      onChange,
      data,
    }: {
      "aria-label"?: string;
      label?: string;
      value: string | null;
      onChange: (value: string | null) => void;
      data: { value: string; label: string }[];
    }) => (
      <select
        aria-label={ariaLabel ?? label}
        value={value ?? ""}
        onChange={(event) => onChange(event.currentTarget.value || null)}
      >
        <option value="" />
        {data.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    ),
    Alert: ({ children }: { children: React.ReactNode }) => <div role="alert">{children}</div>,
    SimpleGrid: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Badge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
    Stack: ({
      children,
      role,
      "aria-label": label,
      "data-section": section,
    }: React.HTMLAttributes<HTMLDivElement> & { "data-section"?: string }) => (
      <div role={role} aria-label={label} data-section={section}>
        {children}
      </div>
    ),
    Text: ({ children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
      <p {...props}>{children}</p>
    ),
    TextInput: ({
      label,
      error,
      ...props
    }: React.InputHTMLAttributes<HTMLInputElement> & { label?: string; error?: string }) => (
      <label>
        {label}
        <input aria-label={label} {...props} />
        {error && <span role="alert">{error}</span>}
      </label>
    ),
    Title: ({ children }: { children: React.ReactNode }) => <h1>{children}</h1>,
  };
});
vi.mock("./DirectoryTree", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./DirectoryTree")>()),
  default: ({
    files,
    setSelectedFile,
    selectedFile,
    onRequestMove,
    onMove,
    search,
    filter,
  }: {
    files: Array<unknown>;
    setSelectedFile: (entry: unknown) => void;
    selectedFile: { name?: string } | null;
    onRequestMove?: (entry: unknown) => void;
    onMove?: (entry: unknown, destination: unknown) => Promise<void> | void;
    search: string;
    filter: string;
  }) => (
    <>
      <span data-testid="tree" data-search={search} data-filter={filter} />
      <span data-testid="entries">
        {(files as { name: string }[]).map((file) => file.name).join(",")}
      </span>
      <output>{selectedFile?.name || "No selection"}</output>
      <button type="button" onClick={() => setSelectedFile(files[0])}>
        Select sample file
      </button>
      <button type="button" onClick={() => setSelectedFile(files[1])}>
        Select destination folder
      </button>
      <button type="button" onClick={() => onRequestMove?.(files[0])}>
        Context Move
      </button>
      <button type="button" onClick={() => onRequestMove?.(files[0])}>
        Keyboard M
      </button>
      <button type="button" onClick={() => onMove?.(files[0], files[1])}>
        Drag to folder
      </button>
      <button
        type="button"
        onClick={() => {
          void onMove?.(files[0], files[1]);
          void onMove?.(files[0], files[1]);
        }}
      >
        Drag twice
      </button>
    </>
  ),
}));

vi.mock("./repertoireColor", async (original) => ({
  ...(await original<typeof import("./repertoireColor")>()),
  repertoireSharedColor: mocks.sharedColor,
}));

vi.mock("./FileCard", async () => {
  const { useEffect, useRef } = await vi.importActual<typeof import("react")>("react");
  return {
    default: function FileCardStub({ selected }: { selected: { name: string } }) {
      const mountName = useRef(selected.name);
      useEffect(() => {
        mocks.cardMounts.push(mountName.current);
      }, []);
      return <section data-testid="file-card">{selected.name}</section>;
    },
  };
});

const workspace = { id: { id: "workspace-token" }, kind: "fileWorkspace" } as const;
const entry = {
  type: "file",
  handle: { id: { id: "entry-token" }, kind: "fileWorkspace" },
  name: "sample.pgn",
  numGames: 2,
  metadata: { type: "game", tags: [] },
  lastModified: 1,
};
const destination = {
  type: "directory",
  handle: { id: { id: "destination-token" }, kind: "fileWorkspace" as const },
  name: "Destination",
  children: [],
  lastModified: 1,
};

import { TauriCommandError } from "@/platform/tauri";
import { useFileWorkspace } from "./useFileWorkspace";
import { FileTrashNotice, FileTrashView } from "./FileTrash";
import { FileWorkspaceDetail } from "./FileWorkspaceDetail";
import { FileWorkspaceDialogs } from "./FileWorkspaceDialogs";
import { FileWorkspaceCreation, FileWorkspaceStatus } from "./FileWorkspaceStatus";
import DirectoryTree from "./DirectoryTree";
import { workspaceListingToEntries, type Directory, type Entry } from "./file";
import { Input, Select } from "@mantine/core";
import { SWRConfig, unstable_serialize, useSWRConfig } from "swr";
import { workspaceListingKey, type WorkspaceListingCache } from "@/utils/workspaceListing";
let controller!: ReturnType<typeof useFileWorkspace>;
function FilesPage() {
  const [selected, setSelected] = useState<Entry | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const source = useFileWorkspace(selected, setSelected);
  controller = source;
  return (
    <>
      <FileWorkspaceCreation files={source} onNewDatabaseFolder={() => {}} />
      <Input
        aria-label="Common.Search"
        value={search}
        onChange={(e) => setSearch(e.currentTarget.value)}
      />
      <Select
        label="Files.FileType"
        value={filter}
        onChange={(v) => setFilter(v ?? "")}
        data={["game", "repertoire", "tournament", "puzzle", "other"].map((value) => ({
          value,
          label: value,
        }))}
      />
      <FileTrashNotice files={source} />
      <FileWorkspaceStatus files={source} />
      {source.data && source.failure === "silent" && (
        <DirectoryTree {...source.listProps} search={search} filter={filter} />
      )}
      <FileTrashView files={source} />
      <FileWorkspaceDetail files={source} />
      <FileWorkspaceDialogs files={source} />
    </>
  );
}

const cleanupCopy =
  "The file operation failed, and cleanup also failed. Files or folders may remain. Check the collection before trying again.";
const nativeLeftover = {
  handle: { id: { id: "leftover" }, kind: "fileWorkspace" },
  kind: "directory",
  name: "Leftover",
  children: [],
  metadata: null,
  gameCount: null,
  lastModified: 1,
};
const nativeFile = {
  ...nativeLeftover,
  handle: entry.handle,
  kind: "file",
  name: entry.name,
  metadata: entry.metadata,
  gameCount: 2,
};
const nativeDestination = { ...nativeLeftover, handle: destination.handle, name: destination.name };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function realWorkspace() {
  await act(async () => root.unmount());
  root = createRoot(container);
  mocks.realSWR = true;
  const cache = new Map();
  let config!: WorkspaceListingCache;
  function Capture() {
    config = useSWRConfig();
    return <FilesPage />;
  }
  async function render(provider = cache) {
    await act(async () =>
      root.render(
        <SWRConfig
          key={provider === cache ? "original" : "replacement"}
          value={{
            provider: () => provider,
            shouldRetryOnError: false,
            revalidateOnFocus: false,
            dedupingInterval: 0,
          }}
        >
          <Capture />
        </SWRConfig>,
      ),
    );
  }
  await render();
  return { cache, config, render };
}

test.each(["file", "folder", "rename", "metadata", "move"] as const)(
  "cleanup %s reconciles real SWR and preserves failure state",
  async (action) => {
    mocks.listFileWorkspace
      .mockReset()
      .mockResolvedValueOnce({ entries: [nativeFile, nativeDestination], unread: [] })
      .mockResolvedValue({ entries: [nativeFile, nativeDestination, nativeLeftover], unread: [] });
    const command = {
      file: mocks.createWorkspaceFile,
      folder: mocks.createWorkspaceDirectory,
      rename: mocks.renameWorkspaceFile,
      metadata: mocks.writeWorkspaceFileMetadata,
      move: mocks.moveWorkspaceEntry,
    }[action];
    command.mockRejectedValueOnce(commandError("operation-and-cleanup", "private diagnostic"));
    await realWorkspace();
    if (action === "file" || action === "folder")
      click(action === "file" ? "Create file" : "In Files");
    else {
      click("Select sample file");
      click(action === "rename" ? "Rename" : action === "metadata" ? "Files.EditMetadata" : "Move");
    }
    if (action === "move") chooseDestination(destination.name);
    else await setDialogName(action === "metadata" ? entry.name : "Keep this name");
    if (action === "metadata") {
      const select = container.querySelector('[role="dialog"] select') as HTMLSelectElement;
      await act(async () => {
        select.value = "repertoire";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    await act(async () => dialogButton(action === "move" ? "Move" : "Confirm").click());
    expect(command).toHaveBeenCalledOnce();
    expect(mocks.listFileWorkspace).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-testid="entries"]')?.textContent).toContain("Leftover");
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(cleanupCopy);
    expect(container.textContent).not.toContain(
      "The file operation could not be completed. Please try again.",
    );
    expect(container.textContent).not.toContain("private diagnostic");
    expect(
      (
        container.querySelector(
          '[role="dialog"] input[aria-label="Name"]',
        ) as HTMLInputElement | null
      )?.value,
    ).toBe(action === "move" ? undefined : action === "metadata" ? entry.name : "Keep this name");
  },
);

test.each([false, true])(
  "move cleanup awaits delayed real SWR listing and blocks duplicate admission, relist failure=%s",
  async (fails) => {
    const listing = deferred<unknown[]>();
    mocks.listFileWorkspace
      .mockReset()
      .mockResolvedValueOnce({ entries: [nativeFile, nativeDestination], unread: [] })
      .mockReturnValueOnce(listing.promise.then((entries) => ({ entries, unread: [] })));
    mocks.moveWorkspaceEntry.mockRejectedValueOnce(
      commandError("operation-and-cleanup", "private diagnostic"),
    );
    await realWorkspace();
    let settled = false;
    let moving!: Promise<void>;
    let duplicate: Promise<void> | undefined;
    await act(async () => {
      moving = controller.listProps.onMove(entry as Entry, destination as Entry)!.then(() => {
        settled = true;
      });
    });
    try {
      expect(mocks.listFileWorkspace).toHaveBeenCalledTimes(2);
      await act(async () => {
        duplicate = controller.listProps.onMove(entry as Entry, destination as Entry);
      });
      expect(mocks.moveWorkspaceEntry).toHaveBeenCalledOnce();
      expect(settled).toBe(false);
      expect(container.textContent).not.toContain(cleanupCopy);
    } finally {
      await act(async () => {
        if (fails) listing.reject(new Error("relist unavailable"));
        else listing.resolve([nativeFile, nativeDestination, nativeLeftover]);
        await moving;
        await duplicate;
      });
    }
    expect(settled).toBe(true);
    expect(container.textContent).toContain(cleanupCopy);
    expect(mocks.moveWorkspaceEntry).toHaveBeenCalledOnce();
    expect(mocks.listFileWorkspace).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe(
      fails ? undefined : [entry.name, destination.name, nativeLeftover.name].join(","),
    );
    expect(container.textContent).not.toContain("relist unavailable");
  },
);

test("cleanup failed relist keeps its original visible warning and entered name", async () => {
  mocks.listFileWorkspace
    .mockReset()
    .mockResolvedValueOnce({ entries: [], unread: [] })
    .mockRejectedValue(new Error("relist unavailable"));
  mocks.createWorkspaceDirectory.mockRejectedValueOnce(
    commandError("operation-and-cleanup", "private diagnostic"),
  );
  await realWorkspace();
  click("In Files");
  await setDialogName("Keep this name");
  await act(async () => dialogButton("Confirm").click());
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(cleanupCopy);
  expect((container.querySelector('[role="dialog"] input') as HTMLInputElement).value).toBe(
    "Keep this name",
  );
  expect(mocks.listFileWorkspace).toHaveBeenCalledTimes(2);
  expect(mocks.createWorkspaceDirectory).toHaveBeenCalledOnce();
  expect(container.textContent).not.toContain("relist unavailable");
});

test("cleanup drains an old native listing and late resolution cannot overwrite the fresh leftover", async () => {
  const old = deferred<unknown[]>();
  mocks.listFileWorkspace
    .mockReset()
    .mockResolvedValueOnce({ entries: [], unread: [] })
    .mockReturnValueOnce(old.promise.then((entries) => ({ entries, unread: [] })))
    .mockResolvedValueOnce({ entries: [nativeLeftover], unread: [] });
  mocks.createWorkspaceDirectory.mockRejectedValueOnce(
    commandError("operation-and-cleanup", "private diagnostic"),
  );
  const { cache, config } = await realWorkspace();
  let prior!: Promise<unknown>;
  await act(async () => {
    prior = config.mutate(workspaceListingKey(workspace));
  });
  click("In Files");
  await setDialogName("Leftover");
  await act(async () => dialogButton("Confirm").click());
  expect(mocks.listFileWorkspace).toHaveBeenCalledTimes(3);
  expect(mocks.listFileWorkspace.mock.calls[1][1].signal.aborted).toBe(true);
  expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe("Leftover");
  await act(async () => {
    old.resolve([]);
    await prior;
  });
  expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe("Leftover");
  expect(cache.get(unstable_serialize(workspaceListingKey(workspace))).data[0].name).toBe(
    "Leftover",
  );
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(cleanupCopy);
});

test("cleanup reconciles captured A while switched B keeps its own listing and A reloads on return", async () => {
  const freshA = deferred<unknown[]>();
  const pendingMutation = deferred<void>();
  const other = { id: { id: "workspace-B" }, kind: "fileWorkspace" } as const;
  mocks.listFileWorkspace
    .mockReset()
    .mockResolvedValueOnce({ entries: [], unread: [] })
    .mockResolvedValueOnce({ entries: [{ ...nativeLeftover, name: "B only" }], unread: [] })
    .mockReturnValueOnce(freshA.promise.then((entries) => ({ entries, unread: [] })))
    .mockResolvedValue({ entries: [nativeLeftover], unread: [] });
  mocks.createWorkspaceDirectory.mockReturnValueOnce(pendingMutation.promise);
  const { cache, render } = await realWorkspace();
  click("In Files");
  await setDialogName("Leftover");
  await act(async () => dialogButton("Confirm").click());
  mocks.workspace = other;
  await render();
  expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe("B only");
  await act(async () =>
    pendingMutation.reject(commandError("operation-and-cleanup", "private diagnostic")),
  );
  expect(mocks.listFileWorkspace).toHaveBeenCalledTimes(3);
  await act(async () => freshA.resolve([nativeLeftover]));
  expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe("B only");
  expect(cache.get(unstable_serialize(workspaceListingKey(workspace)))?.data).toBeUndefined();
  expect(mocks.listFileWorkspace.mock.calls.map(([handle]) => handle)).toEqual([
    workspace,
    other,
    workspace,
  ]);
  mocks.workspace = workspace;
  await render();
  await vi.waitFor(() =>
    expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe("Leftover"),
  );
  expect(mocks.listFileWorkspace).toHaveBeenCalledTimes(4);
  expect(mocks.createWorkspaceDirectory).toHaveBeenCalledOnce();
});

test("cleanup rejection after switching pending mutation A to B reconciles only A", async () => {
  const pendingMutation = deferred<void>();
  const other = { id: { id: "pending-mutation-workspace-B" }, kind: "fileWorkspace" } as const;
  const bEntry = { ...nativeLeftover, name: "B listing" };
  mocks.listFileWorkspace
    .mockReset()
    .mockResolvedValueOnce({ entries: [], unread: [] })
    .mockResolvedValueOnce({ entries: [bEntry], unread: [] })
    .mockResolvedValueOnce({ entries: [nativeLeftover], unread: [] });
  mocks.createWorkspaceDirectory.mockReturnValueOnce(pendingMutation.promise);
  const { cache, render } = await realWorkspace();
  click("In Files");
  await setDialogName("A leftover");
  await act(async () => dialogButton("Confirm").click());
  expect(mocks.createWorkspaceDirectory).toHaveBeenCalledExactlyOnceWith(
    workspace,
    workspace,
    "A leftover",
  );

  mocks.workspace = other;
  await render();
  expect(mocks.listFileWorkspace.mock.calls.map(([handle]) => handle)).toEqual([workspace, other]);
  expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe("B listing");
  const bKey = unstable_serialize(workspaceListingKey(other));
  const bData = cache.get(bKey).data;
  expect(bData).toEqual([expect.objectContaining({ name: "B listing" })]);

  await act(async () =>
    pendingMutation.reject(commandError("operation-and-cleanup", "private A diagnostic")),
  );

  expect(mocks.listFileWorkspace.mock.calls.map(([handle]) => handle)).toEqual([
    workspace,
    other,
    workspace,
  ]);
  expect(mocks.createWorkspaceDirectory).toHaveBeenCalledOnce();
  expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe("B listing");
  expect(cache.get(bKey).data).toBe(bData);
  expect(cache.get(bKey).error).toBeUndefined();
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(container.textContent).not.toContain(cleanupCopy);
  expect(container.textContent).not.toContain("private A diagnostic");
});

function commandError(category: ErrorCategory, message: string) {
  return new TauriCommandError({
    tag: "backend-error",
    category,
    message,
  });
}

const mutationCommands = {
  file: mocks.createWorkspaceFile,
  folder: mocks.createWorkspaceDirectory,
  rename: mocks.renameWorkspaceFile,
  metadata: mocks.writeWorkspaceFileMetadata,
  move: mocks.moveWorkspaceEntry,
};
type MutationAction = keyof typeof mutationCommands;
const refusalCopy = englishCatalogue.translation;
const durabilityCopy = englishCatalogue.translation["Common.DurabilityUncertain"];

function expectDurabilityNotice() {
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({
    color: "warning",
    message: durabilityCopy,
  });
  expect(container.textContent).not.toContain(refusalCopy["Files.OperationFailed"]);
  expect(container.textContent).not.toContain("private diagnostic");
}

async function openMutation(action: MutationAction) {
  if (action === "file" || action === "folder")
    click(action === "file" ? "Create file" : "In Files");
  else {
    click("Select sample file");
    click(action === "rename" ? "Rename" : action === "metadata" ? "Files.EditMetadata" : "Move");
  }
  if (action !== "move") await setDialogName(action === "metadata" ? entry.name : "Retained draft");
  if (action === "metadata") setDialogType("repertoire");
  if (action === "move") chooseDestination(destination.name);
}

function destinationLabels() {
  return [...container.querySelectorAll('[role="dialog"] input[type="radio"]')].map(
    (input) => input.closest("label")!.textContent,
  );
}

function chooseDestination(label: string) {
  act(() =>
    [...container.querySelectorAll<HTMLInputElement>('[role="dialog"] input[type="radio"]')]
      .find((input) => input.closest("label")!.textContent === label)!
      .click(),
  );
}

describe.each(Object.keys(mutationCommands) as MutationAction[])("%s durability", (action) => {
  test.each([false, true])(
    "closes and notifies once after the relist finishes, listing failure=%s",
    async (fails) => {
      const listing = deferred<unknown[]>();
      mocks.listFileWorkspace
        .mockReset()
        .mockResolvedValueOnce({ entries: [nativeFile, nativeDestination], unread: [] })
        .mockReturnValueOnce(listing.promise.then((entries) => ({ entries, unread: [] })));
      mutationCommands[action].mockRejectedValueOnce(
        commandError("durability", "private diagnostic"),
      );
      await realWorkspace();
      await openMutation(action);
      await act(async () => dialogButton(action === "move" ? "Move" : "Confirm").click());
      expect(mocks.listFileWorkspace).toHaveBeenCalledTimes(2);
      expect(mocks.notify).not.toHaveBeenCalled();
      expect(container.querySelector('[role="dialog"]')).not.toBeNull();
      await act(async () => {
        if (fails) listing.reject(new Error("private listing diagnostic"));
        else listing.resolve([nativeFile, nativeDestination, nativeLeftover]);
      });
      expect(mutationCommands[action]).toHaveBeenCalledOnce();
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      expectDurabilityNotice();
      expect(container.textContent).not.toContain("private listing diagnostic");
    },
  );

  test("durable success closes without a notice", async () => {
    await openMutation(action);
    await act(async () => dialogButton(action === "move" ? "Move" : "Confirm").click());
    expect(mutationCommands[action]).toHaveBeenCalledOnce();
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});

test.each([false, true])(
  "late durability preserves a replacement dialog's draft, alert and open state, relist failure=%s",
  async (fails) => {
    const old = deferred<void>();
    mocks.createWorkspaceDirectory
      .mockReturnValueOnce(old.promise)
      .mockRejectedValueOnce(commandError("permission", "replacement diagnostic"));
    await openMutation("folder");
    await act(async () => dialogButton("Confirm").click());
    click("Close dialog");
    await openMutation("folder");
    await setDialogName("Replacement draft");
    await act(async () => dialogButton("Confirm").click());
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(
      refusalCopy["Files.Refusal.Permission"],
    );
    const before = dialog.outerHTML;
    if (fails) mocks.mutate.mockRejectedValueOnce(new Error("list unavailable"));
    await act(async () => old.reject(commandError("durability", "private diagnostic")));
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBe(dialog);
    expect(dialog.outerHTML).toBe(before);
    expect((dialog.querySelector("input") as HTMLInputElement).value).toBe("Replacement draft");
    expectDurabilityNotice();
  },
);

test.each(["workspace", "provider", "unmount"] as const)(
  "late durability still notifies after %s retires the page presentation",
  async (replacement) => {
    const pending = deferred<void>();
    mocks.listFileWorkspace.mockReset().mockResolvedValue({ entries: [], unread: [] });
    mocks.createWorkspaceDirectory.mockReturnValueOnce(pending.promise);
    const { cache, render } = await realWorkspace();
    await openMutation("folder");
    await act(async () => dialogButton("Confirm").click());
    if (replacement === "workspace")
      mocks.workspace = { id: { id: "durability-B" }, kind: "fileWorkspace" };
    if (replacement === "unmount") await act(async () => root.render(<div>Unmounted</div>));
    else await render(replacement === "provider" ? new Map() : cache);
    if (replacement !== "unmount") {
      await openMutation("folder");
      await setDialogName("Replacement draft");
    }
    const before = container.innerHTML;
    await act(async () => pending.reject(commandError("durability", "private diagnostic")));
    expect(container.innerHTML).toBe(before);
    expectDurabilityNotice();
  },
);

const refusalCases = [
  ["invalid-input", "Files.Refusal.Invalid", false],
  ["resource-limit", "Files.Refusal.Limit", false],
  ["permission", "Files.Refusal.Permission", false],
  ["conflict", "Files.Refusal.Changed", true],
  ["missing-resource", "Files.Refusal.Unavailable", true],
  ["network", "Files.OperationFailed", false],
  ["io", "Files.OperationFailed", false],
  ["cancellation", null, false],
] as const;

describe.each(Object.keys(mutationCommands) as MutationAction[])("%s typed refusal", (action) => {
  test.each(refusalCases)(
    "%s displays catalogue guidance and retains the action",
    async (category, key, relists) => {
      mocks.listFileWorkspace
        .mockReset()
        .mockResolvedValueOnce({ entries: [nativeFile, nativeDestination], unread: [] })
        .mockResolvedValue({
          entries: [nativeFile, nativeDestination, nativeLeftover],
          unread: [],
        });
      const command = mutationCommands[action];
      command.mockRejectedValueOnce(commandError(category, "private diagnostic"));
      await realWorkspace();
      await openMutation(action);
      await act(async () => dialogButton(action === "move" ? "Move" : "Confirm").click());
      const dialog = container.querySelector('[role="dialog"]')!;
      expect(dialog).not.toBeNull();
      expect(dialog.querySelector('[role="alert"]')?.textContent ?? "").toBe(
        key ? refusalCopy[key] : "",
      );
      expect(container.textContent).not.toContain("private diagnostic");
      expect(command).toHaveBeenCalledOnce();
      expect(mocks.listFileWorkspace).toHaveBeenCalledTimes(relists ? 2 : 1);
      expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe(
        [entry.name, destination.name, ...(relists ? ["Leftover"] : [])].join(","),
      );
      expect(
        (dialog.querySelector('input[aria-label="Name"]') as HTMLInputElement | null)?.value,
      ).toBe(action === "move" ? undefined : action === "metadata" ? entry.name : "Retained draft");
      expect((dialog.querySelector("select") as HTMLSelectElement | null)?.value).toBe(
        action === "metadata" ? "repertoire" : undefined,
      );
      const checkedDestination =
        action === "move"
          ? (dialog.querySelector('input[type="radio"]:checked') as HTMLInputElement).value
          : undefined;
      expect(checkedDestination).toBe(
        action === "move" ? fileWorkspaceKey(destination.handle) : undefined,
      );
      expect(dialogButton(action === "move" ? "Move" : "Confirm").disabled).toBe(false);
    },
  );

  test("name-taken stays correctable without relisting", async () => {
    mutationCommands[action].mockRejectedValueOnce(
      new TauriCommandError({
        tag: "backend-error",
        category: "conflict",
        nameTaken: true,
        message: "private diagnostic",
      }),
    );
    await openMutation(action);
    await act(async () => dialogButton(action === "move" ? "Move" : "Confirm").click());
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("Name already used");
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(mutationCommands[action]).toHaveBeenCalledOnce();
  });
});

test.each(["folder", "move"] as const)(
  "%s holds synchronous admission through delayed refusal reconciliation",
  async (action) => {
    const listing = deferred<unknown[]>();
    mocks.listFileWorkspace
      .mockReset()
      .mockResolvedValueOnce({ entries: [nativeFile, nativeDestination], unread: [] })
      .mockReturnValueOnce(listing.promise.then((entries) => ({ entries, unread: [] })));
    mutationCommands[action].mockRejectedValueOnce(commandError("conflict", "private diagnostic"));
    await realWorkspace();
    await openMutation(action);
    const confirm = dialogButton(action === "move" ? "Move" : "Confirm");
    act(() => {
      confirm.click();
      confirm.click();
    });
    await settle();
    expect(mutationCommands[action]).toHaveBeenCalledOnce();
    expect(confirm.disabled).toBe(true);
    expect(container.textContent).not.toContain(refusalCopy["Files.Refusal.Changed"]);
    await act(async () => listing.resolve([nativeFile, nativeDestination, nativeLeftover]));
    expect(confirm.disabled).toBe(false);
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      refusalCopy["Files.Refusal.Changed"],
    );
    expect(container.querySelector('[data-testid="entries"]')?.textContent).toContain("Leftover");
    expect(mutationCommands[action]).toHaveBeenCalledOnce();
  },
);

test.each(["conflict", "missing-resource"] as const)(
  "%s relist failure keeps original refusal and refuses retry against unavailable listing",
  async (category) => {
    const listing = deferred<never>();
    mocks.listFileWorkspace
      .mockReset()
      .mockResolvedValueOnce({ entries: [], unread: [] })
      .mockReturnValueOnce(listing.promise);
    mocks.createWorkspaceDirectory.mockRejectedValueOnce(
      commandError(category, "private diagnostic"),
    );
    await realWorkspace();
    await openMutation("folder");
    await act(async () => dialogButton("Confirm").click());
    expect(dialogButton("Confirm").disabled).toBe(true);
    await act(async () => listing.reject(commandError("permission", "private list diagnostic")));
    const key = category === "conflict" ? "Files.Refusal.Changed" : "Files.Refusal.Unavailable";
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(refusalCopy[key]);
    expect(container.textContent).toContain("Files could not be loaded. Please try again.");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.createWorkspaceDirectory).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(refusalCopy[key]);
    expect((container.querySelector('[role="dialog"] input') as HTMLInputElement).value).toBe(
      "Retained draft",
    );
    expect(container.textContent).not.toContain("private list diagnostic");
  },
);

test.each(["file", "folder", "rename", "metadata", "move"] as const)(
  "%s refuses retry when its bound source or creation parent disappears",
  async (action) => {
    mocks.listFileWorkspace
      .mockReset()
      .mockResolvedValueOnce({ entries: [nativeFile, nativeDestination], unread: [] })
      .mockResolvedValue({ entries: [nativeLeftover], unread: [] });
    mutationCommands[action].mockRejectedValueOnce(commandError("conflict", "private diagnostic"));
    await realWorkspace();
    if (action === "file" || action === "folder") click("Select destination folder");
    await openMutation(action);
    await act(async () => dialogButton(action === "move" ? "Move" : "Confirm").click());
    await act(async () => dialogButton(action === "move" ? "Move" : "Confirm").click());
    expect(mutationCommands[action]).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      refusalCopy["Files.Refusal.Changed"],
    );
    expect(
      (
        container.querySelector(
          '[role="dialog"] input[aria-label="Name"]',
        ) as HTMLInputElement | null
      )?.value,
    ).toBe(action === "move" ? undefined : action === "metadata" ? entry.name : "Retained draft");
    expect(mutationCommands[action].mock.calls[0].slice(0, 2)).toEqual([
      workspace,
      action === "file" || action === "folder" ? destination.handle : entry.handle,
    ]);
  },
);

test("move retains a removed destination and refuses a second write", async () => {
  mocks.listFileWorkspace
    .mockReset()
    .mockResolvedValueOnce({ entries: [nativeFile, nativeDestination], unread: [] })
    .mockResolvedValue({ entries: [nativeFile], unread: [] });
  mocks.moveWorkspaceEntry.mockRejectedValueOnce(
    commandError("missing-resource", "private diagnostic"),
  );
  await realWorkspace();
  await openMutation("move");
  const radio = [
    ...container.querySelectorAll<HTMLInputElement>('[role="dialog"] input[type="radio"]'),
  ].find((input) => input.closest("label")?.textContent === destination.name)!;
  expect(radio.value).toBe(fileWorkspaceKey(destination.handle));
  await act(async () => radio.click());
  await act(async () => radio.click());
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  expect(radio.checked).toBe(true);
  expect(mocks.moveWorkspaceEntry).not.toHaveBeenCalled();
  await act(async () => dialogButton("Move").click());
  await act(async () => dialogButton("Move").click());
  expect(mocks.moveWorkspaceEntry).toHaveBeenCalledExactlyOnceWith(
    workspace,
    entry.handle,
    destination.handle,
  );
  expect(radio.checked).toBe(true);
  expect(radio.closest("label")?.textContent).toBe(destination.name);
  expect(container.querySelectorAll('[role="dialog"] input[type="radio"]:checked')).toHaveLength(1);
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    refusalCopy["Files.Refusal.Unavailable"],
  );
});

test.each(["file", "folder", "rename", "metadata", "move"] as const)(
  "%s stays bound when selection changes before submission",
  async (action) => {
    await openMutation(action);
    act(() => controller.listProps.setSelectedFile(destination as Entry));
    await act(async () => dialogButton(action === "move" ? "Move" : "Confirm").click());
    expect(mutationCommands[action]).toHaveBeenCalledOnce();
    expect(mutationCommands[action].mock.calls[0].slice(0, 2)).toEqual([
      workspace,
      action === "file" || action === "folder" ? workspace : entry.handle,
    ]);
  },
);

test.each(["rename", "metadata"] as const)(
  "%s refuses an unreadable bound source before writing",
  async (action) => {
    await openMutation(action);
    mocks.data = [{ ...entry, readError: "permission" }, destination];
    await rerender();
    await act(async () => dialogButton("Confirm").click());
    expect(mutationCommands[action]).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      refusalCopy["Files.Refusal.Unavailable"],
    );
  },
);

test("a refusal drains a preceding listing and keeps the reconciled current files", async () => {
  const old = deferred<unknown[]>();
  mocks.listFileWorkspace
    .mockReset()
    .mockResolvedValueOnce({ entries: [], unread: [] })
    .mockReturnValueOnce(old.promise.then((entries) => ({ entries, unread: [] })))
    .mockResolvedValueOnce({ entries: [nativeLeftover], unread: [] });
  mocks.createWorkspaceDirectory.mockRejectedValueOnce(
    commandError("conflict", "private diagnostic"),
  );
  const { config } = await realWorkspace();
  let prior!: Promise<unknown>;
  await act(async () => {
    prior = config.mutate(workspaceListingKey(workspace));
  });
  await openMutation("folder");
  await act(async () => dialogButton("Confirm").click());
  expect(mocks.listFileWorkspace.mock.calls[1][1].signal.aborted).toBe(true);
  expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe("Leftover");
  await act(async () => {
    old.resolve([]);
    await prior;
  });
  expect(container.querySelector('[data-testid="entries"]')?.textContent).toBe("Leftover");
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    refusalCopy["Files.Refusal.Changed"],
  );
});

test.each(["reject", "resolve", "relist"] as const)(
  "old %s completion cannot change a reopened form or release its pending guard",
  async (outcome) => {
    const old = deferred<void>();
    const next = deferred<void>();
    const listing = deferred<unknown[]>();
    mocks.listFileWorkspace
      .mockReset()
      .mockResolvedValueOnce({ entries: [nativeFile, nativeDestination], unread: [] })
      .mockImplementation(() =>
        outcome === "relist"
          ? listing.promise.then((entries) => ({ entries, unread: [] }))
          : Promise.resolve({ entries: [nativeFile, nativeDestination], unread: [] }),
      );
    mocks.createWorkspaceDirectory
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(next.promise);
    await realWorkspace();
    await openMutation("folder");
    await act(async () => dialogButton("Confirm").click());
    if (outcome === "relist")
      await act(async () => old.reject(commandError("conflict", "old diagnostic")));
    click("Close dialog");
    await openMutation("folder");
    await setDialogName("New owner draft");
    if (outcome !== "relist") await act(async () => dialogButton("Confirm").click());
    await act(async () => {
      if (outcome === "reject") old.reject(commandError("permission", "old diagnostic"));
      else if (outcome === "resolve") old.resolve();
      else listing.resolve([nativeFile, nativeDestination]);
    });
    expect((container.querySelector('[role="dialog"] input') as HTMLInputElement).value).toBe(
      "New owner draft",
    );
    expect(dialogButton("Confirm").disabled).toBe(outcome !== "relist");
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);
    if (outcome === "relist") await act(async () => dialogButton("Confirm").click());
    await act(async () => next.reject(commandError("permission", "new diagnostic")));
    expect(dialogButton("Confirm").disabled).toBe(false);
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      refusalCopy["Files.Refusal.Permission"],
    );
  },
);

test.each(["workspace", "provider", "unmount"] as const)(
  "%s replacement retires presentation while the old cache reconciles",
  async (replacement) => {
    const pending = deferred<void>();
    const other = { id: { id: "owner-B" }, kind: "fileWorkspace" } as const;
    mocks.listFileWorkspace.mockReset().mockResolvedValue({ entries: [], unread: [] });
    mocks.createWorkspaceDirectory.mockReturnValueOnce(pending.promise);
    const { cache, render } = await realWorkspace();
    await openMutation("folder");
    await act(async () => dialogButton("Confirm").click());
    const foreign = new Map();
    if (replacement === "workspace") mocks.workspace = other;
    if (replacement === "unmount") await act(async () => root.render(<div>Unmounted</div>));
    else await render(replacement === "provider" ? foreign : cache);
    if (replacement !== "unmount") {
      await openMutation("folder");
      await setDialogName("New workspace draft");
    }
    const count = mocks.listFileWorkspace.mock.calls.length;
    await act(async () => pending.reject(commandError("conflict", "old diagnostic")));
    await vi.waitFor(() => expect(mocks.listFileWorkspace).toHaveBeenCalledTimes(count + 1));
    expect(mocks.listFileWorkspace.mock.calls.at(-1)?.[0]).toEqual(workspace);
    expect(cache.get(unstable_serialize(workspaceListingKey(workspace)))?.data).toBeUndefined();
    expect(
      (container.querySelector('[role="dialog"] input') as HTMLInputElement | null)?.value,
    ).toBe(replacement === "unmount" ? undefined : "New workspace draft");
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(
      [...container.querySelectorAll('[role="dialog"] button')]
        .find((button) => button.textContent === "Confirm")
        ?.hasAttribute("disabled"),
    ).toBe(replacement === "unmount" ? undefined : false);
    expect(mocks.createWorkspaceDirectory).toHaveBeenCalledOnce();
  },
);

test.each(["reject", "resolve", "relist"] as const)(
  "old move %s cannot publish into a newer move or release its pending guard",
  async (outcome) => {
    const old = deferred<void>();
    const next = deferred<void>();
    const listing = deferred<unknown[]>();
    mocks.listFileWorkspace
      .mockReset()
      .mockResolvedValueOnce({ entries: [nativeFile, nativeDestination], unread: [] })
      .mockImplementation(() =>
        outcome === "relist"
          ? listing.promise.then((entries) => ({ entries, unread: [] }))
          : Promise.resolve({ entries: [nativeFile, nativeDestination], unread: [] }),
      );
    mocks.moveWorkspaceEntry.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    await realWorkspace();
    await openMutation("move");
    await act(async () => dialogButton("Move").click());
    if (outcome === "relist")
      await act(async () => old.reject(commandError("conflict", "old diagnostic")));
    click("Close dialog");
    // Reopen from the original entry while reconciliation has temporarily cleared the listing.
    act(() => controller.listProps.onRequestMove(entry as Entry));
    if (outcome !== "relist") chooseDestination(destination.name);
    if (outcome !== "relist") await act(async () => dialogButton("Move").click());
    await act(async () => {
      if (outcome === "reject") old.reject(commandError("permission", "old diagnostic"));
      else if (outcome === "resolve") old.resolve();
      else listing.resolve([nativeFile, nativeDestination]);
    });
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    if (outcome === "relist") chooseDestination(destination.name);
    expect(dialogButton("Move").disabled).toBe(outcome !== "relist");
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0);
    if (outcome === "relist") await act(async () => dialogButton("Move").click());
    await act(async () => dialogButton("Move").click());
    expect(mocks.moveWorkspaceEntry).toHaveBeenCalledTimes(2);
    await act(async () => next.reject(commandError("permission", "new diagnostic")));
    expect(dialogButton("Move").disabled).toBe(false);
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      refusalCopy["Files.Refusal.Permission"],
    );
  },
);

test("a folder parent stays bound across an unrelated selection change", async () => {
  click("Select destination folder");
  await openMutation("folder");
  act(() => controller.listProps.setSelectedFile(entry as Entry));
  await act(async () => dialogButton("Confirm").click());
  expect(mocks.createWorkspaceDirectory).toHaveBeenCalledExactlyOnceWith(
    workspace,
    destination.handle,
    "Retained draft",
  );
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

let container: HTMLDivElement;
let root: Root;

function button(name: string) {
  return [...container.querySelectorAll("button")].find((element) => element.textContent === name)!;
}

function click(name: string) {
  act(() => button(name).click());
}

function dialogButton(name: string) {
  return [...container.querySelector('[role="dialog"]')!.querySelectorAll("button")].find(
    (element) => element.textContent === name,
  )!;
}

async function setDialogName(value: string) {
  const input = container.querySelector('[role="dialog"] input') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function completeTrash() {
  click("Select sample file");
  click("Common.Delete");
  await act(async () => dialogButton("Common.Delete").click());
  expect(mocks.trashWorkspaceEntry).toHaveBeenCalledWith(workspace, entry.handle);
  expect(container.textContent).toContain("Moved sample.pgn to trash.");
}

beforeEach(async () => {
  vi.resetAllMocks();
  mocks.language = "en-US";
  mocks.realSWR = false;
  mocks.workspace = undefined;
  mocks.tabs = [];
  mocks.recentFiles = [
    { name: entry.name, handle: entry.handle, type: "game", lastOpened: 10 },
    {
      name: "other.pgn",
      handle: { id: { id: "other-entry-token" }, kind: "fileWorkspace" },
      type: "game",
      lastOpened: 5,
    },
  ];
  mocks.data = [entry, destination];
  mocks.cardMounts = [];
  mocks.error = undefined;
  mocks.mutate.mockResolvedValue(undefined);
  mocks.mutateTrash.mockResolvedValue(undefined);
  mocks.trashData = { items: [], olderCount: 0, cursor: null };
  mocks.trashError = undefined;
  mocks.listWorkspaceTrash.mockResolvedValue({ items: [], olderCount: 0, cursor: null });
  mocks.emptyWorkspaceTrash.mockResolvedValue(undefined);
  mocks.trashWorkspaceEntry.mockResolvedValue("11111111-1111-4111-8111-111111111111");
  mocks.restoreWorkspaceTrashItem.mockResolvedValue(undefined);
  mocks.deleteWorkspaceTrashItem.mockResolvedValue(undefined);
  mocks.moveWorkspaceEntry.mockResolvedValue(undefined);
  mocks.createWorkspaceFile.mockResolvedValue(undefined);
  mocks.createWorkspaceDirectory.mockResolvedValue(undefined);
  mocks.renameWorkspaceFile.mockResolvedValue(undefined);
  mocks.writeWorkspaceFileMetadata.mockResolvedValue(undefined);
  mocks.sharedColor.mockResolvedValue("white");
  mocks.setGamesOrientation.mockResolvedValue(undefined);
  sessionStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<FilesPage />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("native trash view", () => {
  const item = "22222222-2222-4222-8222-222222222222";
  async function showTrash(category: ErrorCategory | null = null) {
    mocks.trashData.items = [
      {
        item,
        name: "older.pgn",
        kind: "file",
        originalFolder: "Archive",
        trashedSeconds: 1700000000,
        category,
      },
    ];
    await act(async () => root.render(<FilesPage />));
  }

  test("empty trash has no view or Empty trash action", () => {
    expect(container.querySelector('[data-section="trash"]')).toBeNull();
    expect(container.textContent).not.toContain("Empty trash");
  });

  test("non-empty trash is below the file listing", async () => {
    await showTrash();
    const tree = container.querySelector('[data-testid="tree"]')!;
    const trash = container.querySelector('[data-section="trash"]')!;
    expect(tree.compareDocumentPosition(trash) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(trash.textContent).toContain("older.pgn");
  });

  test("trash timestamp uses the interface language", async () => {
    mocks.language = "de-DE";
    const trashedAt = new Date("2024-06-22T12:00:00Z");
    mocks.trashData.items = [
      {
        item,
        name: "older.pgn",
        kind: "file",
        originalFolder: "Archive",
        trashedSeconds: trashedAt.getTime() / 1000,
        category: null,
      },
    ];
    await act(async () => root.render(<FilesPage />));
    const trash = container.querySelector('[data-section="trash"]')!;
    expect(trash.textContent).toContain(trashedAt.toLocaleString("de-DE"));
    expect(trash.textContent).not.toContain(trashedAt.toLocaleString("en-US"));
  });

  test("a failure renders the view even without trash rows", async () => {
    mocks.trashError = commandError("permission", "private diagnostic");
    await act(async () => root.render(<FilesPage />));
    expect(container.querySelector('[data-section="trash"] [role="alert"]')).not.toBeNull();
    expect(button("Common.Retry")).toBeDefined();
  });

  test("native paging appends older rows and mutation refresh resets to newest", async () => {
    const cursor = { seconds: 1700000000, item };
    const row = {
      item,
      name: "older.pgn",
      kind: "file",
      originalFolder: "Archive",
      trashedSeconds: 1700000000,
      category: null,
    };
    mocks.listFileWorkspace.mockResolvedValue({ entries: [], unread: [] });
    mocks.listWorkspaceTrash
      .mockResolvedValueOnce({ items: [row], olderCount: 1, cursor })
      .mockResolvedValueOnce({
        items: [{ ...row, item: "33333333-3333-4333-8333-333333333333", name: "oldest.pgn" }],
        olderCount: 0,
        cursor: null,
      })
      .mockResolvedValue({
        items: [{ ...row, name: "refreshed.pgn" }],
        olderCount: 0,
        cursor: null,
      });
    await realWorkspace();
    await settle();
    expect(container.textContent).toContain("older.pgn");
    act(() =>
      [...container.querySelectorAll("button")]
        .find((node) => node.textContent?.startsWith("Load older items"))!
        .click(),
    );
    await settle();
    expect(mocks.listWorkspaceTrash).toHaveBeenLastCalledWith(workspace, cursor, {
      signal: expect.any(AbortSignal),
    });
    expect(container.textContent).toContain("oldest.pgn");
    expect(container.textContent).toContain("older.pgn");
    const text = container.textContent!;
    expect(text.indexOf("older.pgn")).toBeLessThan(text.indexOf("oldest.pgn"));
    click("Empty trash");
    await act(async () => dialogButton("Common.Delete").click());
    await settle();
    expect(mocks.listWorkspaceTrash).toHaveBeenLastCalledWith(workspace, null, {
      signal: expect.any(AbortSignal),
    });
    expect(container.textContent).toContain("refreshed.pgn");
    expect(container.textContent).not.toContain("oldest.pgn");
    expect(container.textContent).not.toContain("older.pgn");
  });

  async function pendingOlderPage() {
    const cursor = { seconds: 1700000000, item };
    const row = {
      item,
      name: "newer.pgn",
      kind: "file",
      originalFolder: "Archive",
      trashedSeconds: 1700000000,
      category: null,
    };
    let resolveOlder!: (page: unknown) => void;
    let rejectOlder!: (cause: unknown) => void;
    const pending = new Promise((resolve, reject) => {
      resolveOlder = resolve;
      rejectOlder = reject;
    });
    mocks.listFileWorkspace.mockResolvedValue({ entries: [], unread: [] });
    mocks.listWorkspaceTrash
      .mockResolvedValueOnce({ items: [row], olderCount: 1, cursor })
      .mockReturnValueOnce(pending)
      .mockResolvedValue({ items: [row], olderCount: 0, cursor: null });
    await realWorkspace();
    await settle();
    const load = [...container.querySelectorAll("button")].find((node) =>
      node.textContent?.startsWith("Load older items"),
    )!;
    act(() => {
      load.click();
      load.click();
    });
    await settle();
    expect(mocks.listWorkspaceTrash).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("newer.pgn");
    return { cursor, row, resolveOlder, rejectOlder };
  }

  test("refresh cancels an older request and ignores its late result", async () => {
    const { row, resolveOlder } = await pendingOlderPage();
    const signal = mocks.listWorkspaceTrash.mock.calls[1][2].signal as AbortSignal;
    click("Empty trash");
    await act(async () => dialogButton("Common.Delete").click());
    expect(signal.aborted).toBe(true);
    await act(async () =>
      resolveOlder({ items: [{ ...row, name: "stale.pgn" }], olderCount: 0, cursor: null }),
    );
    expect(container.textContent).not.toContain("stale.pgn");
    expect(container.textContent).not.toContain("Load older items");
  });

  test("older request failure keeps newer rows and offers retry", async () => {
    const { cursor, rejectOlder } = await pendingOlderPage();
    await act(async () => rejectOlder(commandError("permission", "private diagnostic")));
    expect(container.textContent).toContain("newer.pgn");
    expect(container.querySelector('[data-section="trash"] [role="alert"]')).not.toBeNull();
    expect(container.textContent).not.toContain("private diagnostic");
    click("Common.Retry");
    await settle();
    expect(mocks.listWorkspaceTrash).toHaveBeenLastCalledWith(workspace, cursor, {
      signal: expect.any(AbortSignal),
    });
    expect(container.querySelector('[data-section="trash"] [role="alert"]')).toBeNull();
  });

  test.each(["restore", "delete"] as const)(
    "%s addresses an older row by item id and refreshes both listings",
    async (action) => {
      await showTrash();
      expect(container.textContent).toContain("Archive");
      click(action === "restore" ? "Restore" : "Delete permanently");
      await act(async () =>
        dialogButton(action === "restore" ? "Restore" : "Common.Delete").click(),
      );
      expect(
        action === "restore" ? mocks.restoreWorkspaceTrashItem : mocks.deleteWorkspaceTrashItem,
      ).toHaveBeenCalledWith(workspace, item);
      expect(mocks.mutate).toHaveBeenCalledOnce();
      expect(mocks.mutateTrash).toHaveBeenCalledOnce();
      expect(container.querySelector('[role="dialog"]')).toBeNull();
    },
  );

  test.each([
    ["Restore", false],
    ["Delete permanently", true],
    ["Empty trash", true],
  ] as const)("%s says it cannot be undone: %s", async (action, warns) => {
    await showTrash();
    click(action);
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.textContent?.includes("Common.CannotUndo")).toBe(warns);
  });

  test.each(["durability", "partial-removal", "permission"] as const)(
    "Empty trash preserves %s error and refresh policy",
    async (category) => {
      await showTrash();
      mocks.emptyWorkspaceTrash.mockRejectedValueOnce(commandError(category, "private diagnostic"));
      click("Empty trash");
      await act(async () => dialogButton("Common.Delete").click());
      expect(mocks.emptyWorkspaceTrash).toHaveBeenCalledWith(workspace);
      expect(container.querySelector('[role="dialog"] [role="alert"]')).not.toBeNull();
      expect(container.textContent).not.toContain("private diagnostic");
      expect(mocks.mutateTrash).toHaveBeenCalledTimes(category === "permission" ? 0 : 1);
      expect(mocks.mutate).toHaveBeenCalledTimes(category === "permission" ? 0 : 1);
    },
  );

  test("Empty trash confirms, closes and refreshes after success even when relisting fails", async () => {
    await showTrash();
    mocks.mutateTrash.mockRejectedValueOnce(new Error("private listing error"));
    click("Empty trash");
    expect(mocks.emptyWorkspaceTrash).not.toHaveBeenCalled();
    await act(async () => dialogButton("Common.Delete").click());
    expect(mocks.emptyWorkspaceTrash).toHaveBeenCalledOnce();
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(mocks.mutateTrash).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  test("unreadable rows show their category and disable row actions", async () => {
    await showTrash("permission");
    expect(container.textContent).toContain("Files.ChildUnreadable.Permission");
    expect(button("Restore").disabled).toBe(true);
    expect(button("Delete permanently").disabled).toBe(true);
  });

  test("listing error offers retry and older pages use the native cursor", async () => {
    mocks.trashError = commandError("permission", "private listing diagnostic");
    await showTrash();
    click("Common.Retry");
    await settle();
    expect(mocks.mutateTrash).toHaveBeenCalledOnce();
    mocks.trashError = undefined;
    mocks.trashData.cursor = { seconds: 1700000000, item };
    mocks.trashData.olderCount = 4;
    await act(async () => root.render(<FilesPage />));
    act(() =>
      [...container.querySelectorAll("button")]
        .find((node) => node.textContent?.startsWith("Load older items"))!
        .click(),
    );
    await settle();
    expect(container.textContent).not.toContain("private listing diagnostic");
  });
});

describe("trash confirmations", () => {
  test("moving to trash does not say it cannot be undone", () => {
    click("Select sample file");
    click("Common.Delete");
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Move sample.pgn to trash?");
    expect(dialog.textContent).not.toContain("Common.CannotUndo");
  });

  test("trashing another entry keeps the selection", async () => {
    click("Select sample file");
    act(() => controller.listProps.onRequestDelete(destination as Entry));
    await act(async () => dialogButton("Common.Delete").click());
    expect(mocks.trashWorkspaceEntry).toHaveBeenCalledWith(workspace, destination.handle);
    expect(container.querySelector("output")?.textContent).toBe(entry.name);
  });

  test.each(["itself", "its folder"])(
    "trashing the selected file by %s clears the selection when relisting fails",
    async (target) => {
      const folder = { ...destination, children: [entry] };
      mocks.data = [entry, folder];
      await rerender();
      click("Select sample file");
      mocks.mutate.mockRejectedValueOnce(new Error("relist unavailable"));
      act(() =>
        controller.listProps.onRequestDelete((target === "itself" ? entry : folder) as Entry),
      );
      await act(async () => dialogButton("Common.Delete").click());
      expect(container.querySelector("output")?.textContent).toBe("No selection");
    },
  );

  test("duplicate permanent-delete submits invoke native once", async () => {
    await completeTrash();
    mocks.mutate.mockClear();
    let resolve!: () => void;
    mocks.deleteWorkspaceTrashItem.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    click("Delete permanently");
    act(() => {
      dialogButton("Common.Delete").click();
      dialogButton("Common.Delete").click();
    });
    expect(mocks.deleteWorkspaceTrashItem).toHaveBeenCalledTimes(1);
    await act(async () => resolve());
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
  });

  test("partial permanent-delete rejection clears the banner, relists, and shows specific copy", async () => {
    await completeTrash();
    mocks.mutate.mockClear();
    // Fallback-path coverage: classify() still matches this owned Display literal.
    mocks.deleteWorkspaceTrashItem.mockRejectedValueOnce(
      new Error("Partially removed: 1 entries were deleted before failing: child not found"),
    );
    click("Delete permanently");
    await act(async () => dialogButton("Common.Delete").click());
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("Moved sample.pgn to trash.");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Part of the operation was completed, and what is shown may no longer match.",
    );
    expect(container.textContent).not.toContain(durabilityCopy);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  test("successful permanent-delete is not reported as failed when relisting fails", async () => {
    await completeTrash();
    mocks.mutate.mockClear();
    mocks.mutate.mockRejectedValueOnce(new Error("list unavailable"));
    click("Delete permanently");
    await act(async () => dialogButton("Common.Delete").click());
    expect(mocks.deleteWorkspaceTrashItem).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).not.toContain("The action could not be completed");
    expect(container.textContent).not.toContain("list unavailable");
  });

  test.each([
    ["durability", "Committed but durability uncertain: parent not found"] as const,
    [
      "partial-removal",
      "Partially removed: 2 entries were deleted before failing: I/O failure",
    ] as const,
  ])(
    "partial permanent-delete keeps its %s error when relisting fails",
    async (category, message) => {
      await completeTrash();
      mocks.mutate.mockClear();
      mocks.deleteWorkspaceTrashItem.mockRejectedValueOnce(commandError(category, message));
      mocks.mutate.mockRejectedValueOnce(new Error("list unavailable"));
      click("Delete permanently");
      await act(async () => dialogButton("Common.Delete").click());
      expect(mocks.mutate).toHaveBeenCalledTimes(1);
      expect(container.textContent).not.toContain("Moved sample.pgn to trash.");
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        category === "durability"
          ? durabilityCopy
          : "Part of the operation was completed, and what is shown may no longer match.",
      );
      expect(container.querySelector('[role="dialog"]')).not.toBeNull();
      expect(container.textContent?.includes(durabilityCopy)).toBe(category === "durability");
      expect(mocks.notify).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain("list unavailable");
    },
  );

  test.each([
    ["restore", "Undo", "Restore file", "Restore", "restoreWorkspaceTrashItem"],
    [
      "purge",
      "Delete permanently",
      "Delete permanently",
      "Common.Delete",
      "deleteWorkspaceTrashItem",
    ],
  ])(
    "%s rejection leaves the trashed item recoverable",
    async (_action, trigger, title, confirm, command) => {
      await completeTrash();
      mocks.mutate.mockClear();
      mocks[
        command as "restoreWorkspaceTrashItem" | "deleteWorkspaceTrashItem"
      ].mockRejectedValueOnce(new Error(`${_action} denied`));
      click(trigger);
      await act(async () => button(confirm).click());
      expect(mocks.mutate).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Moved sample.pgn to trash.");
      expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(title);
      expect(container.textContent).toContain(
        "The action could not be completed. Please try again.",
      );
    },
  );

  test("successful restore is not reported as failed when relisting fails", async () => {
    await completeTrash();
    mocks.mutate.mockClear();
    mocks.mutate.mockImplementationOnce(async () => {
      mocks.error = new Error("list unavailable");
      throw mocks.error;
    });
    click("Undo");
    await act(async () => button("Restore").click());

    expect(mocks.restoreWorkspaceTrashItem).toHaveBeenCalledWith(
      workspace,
      "11111111-1111-4111-8111-111111111111",
    );
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).not.toContain("The action could not be completed");
    expect(container.textContent).not.toContain("Moved sample.pgn to trash.");
    expect(container.textContent).toContain("Files could not be loaded. Please try again.");
  });

  test("applied restore keeps its warning when relisting fails", async () => {
    await completeTrash();
    mocks.mutate.mockClear();
    mocks.restoreWorkspaceTrashItem.mockRejectedValueOnce(
      commandError("durability", "Committed but durability uncertain: parent not found"),
    );
    mocks.mutate.mockImplementationOnce(async () => {
      mocks.error = new Error("list unavailable");
      throw mocks.error;
    });
    click("Undo");
    await act(async () => button("Restore").click());

    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("Moved sample.pgn to trash.");
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
      durabilityCopy,
    );
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Files could not be loaded. Please try again.");
    expect(container.textContent).not.toContain("The action could not be completed");
    expect(container.textContent).not.toContain("list unavailable");
  });

  test.each([
    ["restore", "Undo", "Restore file", "Restore", "restoreWorkspaceTrashItem"],
    [
      "purge",
      "Delete permanently",
      "Delete permanently",
      "Common.Delete",
      "deleteWorkspaceTrashItem",
    ],
  ])(
    "%s success closes and relists exactly once",
    async (_action, trigger, _title, confirm, command) => {
      await completeTrash();
      mocks.mutate.mockClear();
      click(trigger);
      await act(async () => button(confirm).click());
      expect(
        mocks[command as "restoreWorkspaceTrashItem" | "deleteWorkspaceTrashItem"],
      ).toHaveBeenCalledWith(workspace, "11111111-1111-4111-8111-111111111111");
      expect(mocks.mutate).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      expect(container.textContent).not.toContain("Moved sample.pgn to trash.");
    },
  );
});

test("collection selection keeps the native opaque handle and only display metadata", async () => {
  const nextWorkspace = { id: { id: "new-workspace-token" }, kind: "fileWorkspace" };
  mocks.issueFileWorkspace.mockResolvedValue({ handle: nextWorkspace, displayName: "Games" });

  await withoutFolder();
  click("Choose folder");
  await settle();

  expect(mocks.setWorkspace).toHaveBeenCalledWith(nextWorkspace);
  expect(mocks.setWorkspaceDisplayName).toHaveBeenCalledWith("Games");
});

test("cancelled collection selection stays silent", async () => {
  mocks.issueFileWorkspace.mockRejectedValueOnce(new Error("Cancellation"));

  await withoutFolder();
  click("Choose folder");
  await settle();

  expect(mocks.setWorkspace).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("durability create refreshes, closes and shows one orange notice", async () => {
  mocks.createWorkspaceFile.mockRejectedValueOnce(
    commandError("durability", "Committed but durability uncertain: registry replacement"),
  );
  click("Create file");
  await settle();
  await setDialogName("created");
  await act(async () => dialogButton("Confirm").click());

  expect(mocks.createWorkspaceFile).toHaveBeenCalledWith(
    workspace,
    workspace,
    "created",
    {
      type: "game",
      tags: [],
    },
    { kind: "text", pgn: "*" },
  );
  expect(mocks.mutate).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(container.textContent).not.toContain("registry replacement");
  expect(container.textContent).not.toContain(
    "The file operation could not be completed. Please try again.",
  );
  expectDurabilityNotice();
});

test.each([
  { nameTaken: true, message: "unrelated diagnostic", expected: "Name already used" },
  {
    message: "Conflict: source PGN changed",
    expected: refusalCopy["Files.Refusal.Changed"],
  },
])("create conflict $message keeps its name and shows $expected", async (failure) => {
  mocks.createWorkspaceFile.mockRejectedValueOnce(
    new TauriCommandError({
      tag: "backend-error",
      category: "conflict",
      message: failure.message,
      ...("nameTaken" in failure ? { nameTaken: failure.nameTaken } : {}),
    }),
  );
  click("Create file");
  await settle();
  await setDialogName("created");
  await act(async () => dialogButton("Confirm").click());

  const dialog = container.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  expect(dialog?.querySelector("input")?.value).toBe("created");
  expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe(failure.expected);
  expect(container.textContent).not.toContain(
    failure.nameTaken
      ? "The file operation could not be completed. Please try again."
      : "Name already used",
  );
  expect(mocks.createWorkspaceFile).toHaveBeenCalledOnce();
  expect(mocks.mutate).toHaveBeenCalledTimes(failure.nameTaken ? 0 : 2);
});

test("durability drag move refreshes, clears the move and shows one orange notice", async () => {
  mocks.moveWorkspaceEntry.mockRejectedValueOnce(
    commandError("durability", "Committed but durability uncertain: registry replacement"),
  );
  click("Drag to folder");
  await settle();

  expect(mocks.mutate).toHaveBeenCalledTimes(1);
  expect(mocks.moveWorkspaceEntry).toHaveBeenCalledOnce();
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expectDurabilityNotice();
  expect(container.textContent).not.toContain(
    "The file operation could not be completed. Please try again.",
  );
});

test("trash and restore durability relist and keep their confirmation with the shared sentence", async () => {
  mocks.trashWorkspaceEntry.mockRejectedValueOnce(
    commandError("durability", "Committed but durability uncertain: registry replacement"),
  );
  click("Select sample file");
  click("Common.Delete");
  await act(async () => dialogButton("Common.Delete").click());
  expect(mocks.mutate).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
    "Move to trash",
  );
  expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(
    durabilityCopy,
  );
  expect(mocks.mutateTrash).toHaveBeenCalledOnce();
  expect(container.querySelector("output")?.textContent).toBe("No selection");
  expect(container.textContent).toContain("Moved sample.pgn to trash.");
  expect(button("Undo")).toBeUndefined();
  expect(mocks.notify).not.toHaveBeenCalled();
  click("Common.Cancel");

  await completeTrash();
  mocks.mutate.mockClear();
  mocks.restoreWorkspaceTrashItem.mockRejectedValueOnce(
    commandError("durability", "Committed but durability uncertain: registry replacement"),
  );
  click("Undo");
  await act(async () => button("Restore").click());
  expect(mocks.mutate).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
    "Restore file",
  );
  expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(
    durabilityCopy,
  );
  expect(container.textContent).not.toContain("registry replacement");
  expect(mocks.notify).not.toHaveBeenCalled();
});

test.each([false, true])(
  "durable trash closes through confirmation, listing failure=%s",
  async (fails) => {
    if (fails) mocks.mutate.mockRejectedValueOnce(new Error("list unavailable"));
    await completeTrash();
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).not.toContain("The action could not be completed");
    expect(container.textContent).not.toContain("list unavailable");
    expect(mocks.notify).not.toHaveBeenCalled();
  },
);

test.each(["trash", "restore", "purge"] as const)(
  "%s durability keeps the confirm open and relists even when listing fails",
  async (action) => {
    if (action === "trash") {
      click("Select sample file");
      click("Common.Delete");
    } else {
      await completeTrash();
      click(action === "restore" ? "Undo" : "Delete permanently");
    }
    const command = {
      trash: mocks.trashWorkspaceEntry,
      restore: mocks.restoreWorkspaceTrashItem,
      purge: mocks.deleteWorkspaceTrashItem,
    }[action];
    command.mockRejectedValueOnce(commandError("durability", "private diagnostic"));
    mocks.mutate.mockClear();
    mocks.mutate.mockRejectedValueOnce(new Error("list unavailable"));
    await act(async () => dialogButton(action === "restore" ? "Restore" : "Common.Delete").click());
    expect(command).toHaveBeenCalledOnce();
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(
      durabilityCopy,
    );
    expect(container.textContent).not.toContain("private diagnostic");
    expect(container.textContent).not.toContain("list unavailable");
    expect(mocks.notify).not.toHaveBeenCalled();
  },
);

test("permanent delete durability keeps its confirmation after a successful relist", async () => {
  await completeTrash();
  mocks.mutate.mockClear();
  mocks.deleteWorkspaceTrashItem.mockRejectedValueOnce(
    commandError("durability", "private diagnostic"),
  );
  click("Delete permanently");
  await act(async () => dialogButton("Common.Delete").click());
  expect(mocks.mutate).toHaveBeenCalledOnce();
  expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(
    durabilityCopy,
  );
  expect(container.textContent).not.toContain("private diagnostic");
  expect(mocks.notify).not.toHaveBeenCalled();
});

test.each(["trash", "restore"] as const)(
  "operation_and_cleanup_relists_trash_and_restore %s",
  async (action) => {
    if (action === "restore") {
      await completeTrash();
      click("Undo");
    } else {
      click("Select sample file");
      click("Common.Delete");
    }
    const command =
      action === "trash" ? mocks.trashWorkspaceEntry : mocks.restoreWorkspaceTrashItem;
    mocks.mutate.mockClear();
    command.mockRejectedValueOnce(commandError("operation-and-cleanup", "private cleanup failure"));
    mocks.mutate.mockRejectedValueOnce(new Error("list unavailable"));
    await act(async () => dialogButton(action === "trash" ? "Common.Delete" : "Restore").click());
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    // The dialog says the cleanup did not finish, rather than inviting a blind retry.
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "The action failed and its cleanup could not finish. Check the Library before retrying.",
    );
    expect(container.textContent).not.toContain("list unavailable");

    // The handlers preserve the original rejection even when relisting fails.
    const deleteTarget = controller.deleteTarget;
    const restoreTarget = controller.restoreTarget;
    const confirm =
      action === "trash"
        ? deleteTarget && (() => controller.confirmTrash(deleteTarget))
        : restoreTarget && (() => controller.confirmRestore(restoreTarget));
    if (!confirm) throw new Error("Missing confirmation");
    for (const category of ["operation-and-cleanup", "durability"] as const) {
      const cause = commandError(category, "original mutation failure");
      command.mockRejectedValueOnce(cause);
      mocks.mutate.mockClear();
      mocks.mutate.mockRejectedValueOnce(new Error("list unavailable"));
      await act(async () => {
        await expect(confirm()).rejects.toBe(cause);
      });
      expect(mocks.mutate).toHaveBeenCalledTimes(1);
    }
  },
);

test("failed collection selection notifies without changing the workspace", async () => {
  mocks.issueFileWorkspace.mockRejectedValueOnce(new Error("permission denied"));

  await withoutFolder();
  click("Choose folder");
  await settle();

  expect(mocks.setWorkspace).not.toHaveBeenCalled();
  expect(mocks.notify).toHaveBeenCalledWith({
    color: "danger",
    title: "Common.Error",
    message: "permission denied",
  });
});

test("collection selection prevents duplicate pending requests and re-enables the button", async () => {
  let resolve!: (result: unknown) => void;
  mocks.issueFileWorkspace.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );

  await withoutFolder();
  click("Choose folder");
  expect(button("Choose folder").disabled).toBe(true);
  click("Choose folder");
  expect(mocks.issueFileWorkspace).toHaveBeenCalledOnce();

  resolve({ handle: workspace, displayName: "Games" });
  await settle();
  expect(button("Choose folder").disabled).toBe(false);
});

test("collection selection can be retried after a rejection", async () => {
  mocks.issueFileWorkspace
    .mockRejectedValueOnce(new Error("permission denied"))
    .mockResolvedValueOnce({ handle: workspace, displayName: "Games" });

  await withoutFolder();
  click("Choose folder");
  await settle();
  click("Choose folder");
  await settle();

  expect(mocks.issueFileWorkspace).toHaveBeenCalledTimes(2);
});

describe("move controller", () => {
  test.each(["Context Move", "Keyboard M"])(
    "%s moves the exact selected handle to the chosen folder",
    async (trigger) => {
      mocks.mutate.mockClear();
      click(trigger);
      expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
        "Move file",
      );
      expect(dialogButton("Move").disabled).toBe(true);
      chooseDestination(destination.name);
      await act(async () => dialogButton("Move").click());
      expect(mocks.moveWorkspaceEntry).toHaveBeenCalledTimes(1);
      expect(mocks.moveWorkspaceEntry).toHaveBeenCalledWith(
        workspace,
        entry.handle,
        destination.handle,
      );
      expect(mocks.mutate).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      expect(container.querySelector("output")?.textContent).toBe("sample.pgn");
    },
  );

  test("native move rejection keeps the dialog error and focused source", async () => {
    mocks.moveWorkspaceEntry.mockRejectedValueOnce(new Error("native move denied"));
    click("Context Move");
    chooseDestination(destination.name);
    const move = dialogButton("Move");
    act(() => {
      move.focus();
      move.click();
    });
    await act(async () => undefined);
    expect(mocks.moveWorkspaceEntry).toHaveBeenCalledWith(
      workspace,
      entry.handle,
      destination.handle,
    );
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      refusalCopy["Files.Refusal.Permission"],
    );
    expect(container.querySelector("output")?.textContent).toBe("sample.pgn");
    expect(document.activeElement).toBe(move);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  test("destinations are named by their path, without the current folder or anything inside the moved one", async () => {
    const folder = (id: string, name: string, children: unknown[] = []) => ({
      ...destination,
      handle: { id: { id }, kind: "fileWorkspace" as const },
      name,
      children,
    });
    const white = folder("white", "White", [
      folder("white-sidelines", "Sidelines", [entry, folder("deep", "Deep")]),
    ]);
    mocks.data = [white, folder("black", "Black", [folder("black-sidelines", "Sidelines")])];
    await rerender();

    act(() => controller.listProps.onRequestMove(entry as Entry));
    expect(destinationLabels()).toEqual([
      "Collection root",
      "Black",
      "Black / Sidelines",
      "White",
      "White / Sidelines / Deep",
    ]);
    expect(dialogButton("Move").disabled).toBe(true);

    click("Close dialog");
    act(() => controller.listProps.onRequestMove(white as Entry));
    expect(destinationLabels()).toEqual(["Black", "Black / Sidelines"]);
    chooseDestination("Black / Sidelines");
    await act(async () => dialogButton("Move").click());
    expect(mocks.moveWorkspaceEntry).toHaveBeenCalledExactlyOnceWith(workspace, white.handle, {
      id: { id: "black-sidelines" },
      kind: "fileWorkspace",
    });
  });

  test("drag move shares the guarded controller and relists once", async () => {
    mocks.mutate.mockClear();
    click("Drag to folder");
    await settle();
    expect(mocks.moveWorkspaceEntry).toHaveBeenCalledWith(
      workspace,
      entry.handle,
      destination.handle,
    );
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(container.querySelector("output")?.textContent).toBe("sample.pgn");
  });

  test("duplicate drag submits call native once and preserve focus on rejection", async () => {
    let reject!: (error: Error) => void;
    mocks.moveWorkspaceEntry.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    const drag = button("Drag twice");
    act(() => {
      drag.focus();
      drag.click();
    });
    expect(mocks.moveWorkspaceEntry).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error("native drag denied")));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      refusalCopy["Files.Refusal.Permission"],
    );
    expect(container.querySelector("output")?.textContent).toBe("sample.pgn");
    expect(document.activeElement).toBe(drag);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
});

describe("the folder own online games are downloaded into, in German", () => {
  const native = (id: string, name: string, children: unknown[] = []) => ({
    ...nativeLeftover,
    handle: { id: { id }, kind: "fileWorkspace" as const },
    name,
    children,
  });
  const topFolder = () => (mocks.data as Entry[]).find((item) => item.name === "Online games")!;
  beforeEach(async () => {
    mocks.language = "de-DE";
    mocks.data = workspaceListingToEntries(
      {
        entries: [
          native("own", "Online games", [native("own-nested", "Online games")]),
          native("opponents", "Opponents"),
          nativeFile,
        ],
        unread: [],
      } as never,
      workspace,
    );
    await rerender();
  });
  afterEach(() => {
    mocks.language = "en-US";
  });

  test("the Move dialog names it translated, and a nested or another folder by its name on disk", async () => {
    act(() => controller.listProps.onRequestMove(entry as Entry));
    expect(destinationLabels()).toEqual([
      "Online-Partien",
      "Online-Partien / Online games",
      "Opponents",
    ]);
    chooseDestination("Online-Partien");
    await act(async () => dialogButton("Move").click());
    expect(mocks.moveWorkspaceEntry).toHaveBeenCalledExactlyOnceWith(workspace, entry.handle, {
      id: { id: "own" },
      kind: "fileWorkspace",
    });
  });

  test("the trash question and the trash notice name it translated", async () => {
    act(() => controller.listProps.onRequestDelete(topFolder()));
    expect(container.querySelector('[role="dialog"]')!.textContent).toContain(
      "Move Online-Partien to trash?",
    );
    await act(async () => dialogButton("Common.Delete").click());
    expect(container.textContent).toContain("Moved Online-Partien to trash.");
  });

  test("the notice of a trash write that may not last names it translated", async () => {
    mocks.trashWorkspaceEntry.mockRejectedValueOnce(commandError("durability", "private"));
    act(() => controller.listProps.onRequestDelete(topFolder()));
    await act(async () => dialogButton("Common.Delete").click());
    expect(container.textContent).toContain("Moved Online-Partien to trash.");
  });

  test("the trash names it translated, as an item and as the folder an item came from", async () => {
    const row = (name: string, kind: string, originalFolder: string) => ({
      item: `${originalFolder}:${name}`,
      name,
      kind,
      originalFolder,
      trashedSeconds: 1700000000,
      category: null,
    });
    mocks.trashData.items = [
      row("Online games", "directory", ""),
      row("a.pgn", "file", "Online games/2025"),
      row("Online games", "directory", "Club"),
      row("Online games", "file", ""),
    ];
    await rerender();
    const texts = [...container.querySelectorAll('[data-section="trash"] p')].map(
      (text) => text.textContent,
    );
    expect(texts.filter((text) => /Online|Club/.test(text ?? ""))).toEqual([
      "Online-Partien",
      "Online-Partien/2025",
      "Online games",
      "Club",
      "Online games",
    ]);
    click("Restore");
    expect(container.querySelector('[role="dialog"]')!.textContent).toContain(
      "Restore Online-Partien?",
    );
    click("Close dialog");
    click("Delete permanently");
    expect(container.querySelector('[role="dialog"]')!.textContent).toContain(
      "Permanently delete Online-Partien?",
    );
  });
});

describe("listing failures", () => {
  test.each([
    ["changed", "Files.LoadFailed.Changed"],
    ["missing", "Files.LoadFailed.Missing"],
    ["unusable", "Files.LoadFailed.Unusable"],
    ["permission", "Files.LoadFailed.Permission"],
    ["too-large", "Files.LoadFailed.TooLarge"],
  ])("%s renders its message and offers another folder", async (rootFailure, messageKey) => {
    mocks.error = {
      tag: "backend-error",
      category: "io",
      message: "native diagnostic",
      rootFailure,
    };
    await rerender();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(messageKey);
    mocks.issueFileWorkspace.mockResolvedValueOnce({ handle: workspace, displayName: "Games" });
    click("Choose folder");
    await settle();
    expect(mocks.issueFileWorkspace).toHaveBeenCalledWith(workspace);
  });
  test.each(["conflict", "missing-resource", "permission", "resource-limit", "io", "plain"])(
    "%s without rootFailure retries",
    async (category) => {
      mocks.error =
        category === "plain"
          ? new Error("list unavailable")
          : { tag: "backend-error", category, message: "root changed" };
      await rerender();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "Files could not be loaded. Please try again.",
      );
    },
  );
  test.each([false, true])("cancellation stays silent with cached data=%s", async (cached) => {
    mocks.error = new DOMException("Cancellation", "AbortError");
    if (!cached) mocks.data = undefined;
    await rerender();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toContain("Files could not be loaded");
    expect(container.querySelector('[data-testid="tree"]') !== null).toBe(cached);
    expect(container.textContent?.includes("Loading PGN files…")).toBe(!cached);
  });
  test("changed picker refusal notifies the changed message and does not mutate", async () => {
    mocks.issueFileWorkspace.mockRejectedValueOnce({
      tag: "backend-error",
      category: "conflict",
      message: "diagnostic",
      rootFailure: "changed",
    });
    await withoutFolder();
    click("Choose folder");
    await settle();
    expect(mocks.notify).toHaveBeenCalledWith({
      color: "danger",
      title: "Common.Error",
      message: "Files.LoadFailed.Changed",
    });
    expect(mocks.setWorkspace).not.toHaveBeenCalled();
    expect(mocks.setWorkspaceDisplayName).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
  test("picker cancellation releases the guard for another activation", async () => {
    mocks.issueFileWorkspace
      .mockRejectedValueOnce(new Error("Cancellation"))
      .mockResolvedValueOnce({ handle: workspace, displayName: "Games" });
    await withoutFolder();
    click("Choose folder");
    await settle();
    click("Choose folder");
    await settle();
    expect(mocks.issueFileWorkspace).toHaveBeenCalledTimes(2);
  });
});

function tree() {
  return container.querySelector('[data-testid="tree"]')!;
}

function setDialogType(value: string) {
  const select = container.querySelector('[role="dialog"] select') as HTMLSelectElement;
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function colorButton(side: "white" | "black") {
  return container.querySelector<HTMLButtonElement>(
    `[role="dialog"] [data-testid="color-${side}"]`,
  );
}

describe("metadata and rename submissions", () => {
  test.each(["sample", " study", "study ", " "])(
    "untouched listed name %s writes orientation then metadata and preserves tags",
    async (name) => {
      const selected = { ...entry, name, metadata: { type: "game", tags: ["original", "tag"] } };
      mocks.data = [selected, destination];
      await rerender();
      click("Select sample file");
      click("Files.EditMetadata");
      expect((container.querySelector('[role="dialog"] input') as HTMLInputElement).value).toBe(
        name,
      );
      expect((container.querySelector('[role="dialog"] select') as HTMLSelectElement).value).toBe(
        "game",
      );
      setDialogType("repertoire");
      await act(async () => dialogButton("Confirm").click());
      expect(mocks.setGamesOrientation).toHaveBeenCalledExactlyOnceWith(
        entry.handle,
        [0, 1],
        "white",
      );
      expect(mocks.setGamesOrientation.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.writeWorkspaceFileMetadata.mock.invocationCallOrder[0],
      );
      expect(mocks.writeWorkspaceFileMetadata).toHaveBeenCalledOnce();
      expect(mocks.writeWorkspaceFileMetadata).toHaveBeenCalledWith(workspace, entry.handle, {
        type: "repertoire",
        tags: ["original", "tag"],
      });
      expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
      expect(mocks.mutate).toHaveBeenCalledOnce();
      expect(container.querySelector('[role="dialog"]')).toBeNull();
    },
  );

  test("repertoire colour control is hidden for game, visible when converting, and starts on white again on reopen", async () => {
    click("Select sample file");
    click("Files.EditMetadata");
    expect(colorButton("white")).toBeNull();
    expect(colorButton("black")).toBeNull();

    setDialogType("repertoire");
    expect(colorButton("white")?.getAttribute("aria-pressed")).toBe("true");
    expect(colorButton("black")?.getAttribute("aria-pressed")).toBe("false");

    await act(async () => colorButton("black")!.click());
    expect(colorButton("black")?.getAttribute("aria-pressed")).toBe("true");

    click("Close dialog");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    expect(colorButton("white")?.getAttribute("aria-pressed")).toBe("true");
    expect(colorButton("black")?.getAttribute("aria-pressed")).toBe("false");
  });

  test("picking Black when converting to repertoire writes black to every game in one write", async () => {
    mocks.data = [{ ...entry, numGames: 4 }, destination];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    await act(async () => colorButton("black")!.click());
    await act(async () => dialogButton("Confirm").click());

    expect(mocks.setGamesOrientation).toHaveBeenCalledExactlyOnceWith(
      entry.handle,
      [0, 1, 2, 3],
      "black",
    );
    expect(mocks.setGamesOrientation.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.writeWorkspaceFileMetadata.mock.invocationCallOrder[0],
    );
    expect(mocks.writeWorkspaceFileMetadata).toHaveBeenCalledWith(workspace, entry.handle, {
      type: "repertoire",
      tags: [],
    });
  });

  test("converting a 0-game file to repertoire skips orientation writes and writes metadata", async () => {
    mocks.data = [{ ...entry, numGames: 0 }, destination];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.setGamesOrientation).not.toHaveBeenCalled();
    expect(mocks.writeWorkspaceFileMetadata).toHaveBeenCalledWith(workspace, entry.handle, {
      type: "repertoire",
      tags: [],
    });
  });

  test("a Black repertoire shows Black, and choosing White writes White to every game", async () => {
    mocks.sharedColor.mockResolvedValue("black");
    mocks.data = [{ ...entry, metadata: { type: "repertoire", tags: ["keep"] } }, destination];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    await settle();
    expect(colorButton("black")?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => colorButton("white")!.click());
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.setGamesOrientation).toHaveBeenCalledExactlyOnceWith(
      entry.handle,
      [0, 1],
      "white",
    );
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  test.each([
    ["mixed or missing", () => Promise.resolve(null)],
    ["unreadable", () => Promise.reject(new Error("index unavailable"))],
  ])(
    "%s chapter colours select nothing and an untouched Confirm writes nothing",
    async (_, read) => {
      mocks.sharedColor.mockImplementation(read);
      mocks.data = [{ ...entry, metadata: { type: "repertoire", tags: ["keep"] } }, destination];
      await rerender();
      click("Select sample file");
      click("Files.EditMetadata");
      await settle();
      expect(colorButton("white")?.getAttribute("aria-pressed")).toBe("false");
      expect(colorButton("black")?.getAttribute("aria-pressed")).toBe("false");
      await act(async () => dialogButton("Confirm").click());
      expect(mocks.setGamesOrientation).not.toHaveBeenCalled();
      expect(container.querySelector('[role="dialog"]')).toBeNull();
    },
  );

  test("a late colour answer changes neither a choice nor a reopened dialog", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    mocks.sharedColor.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    mocks.data = [{ ...entry, metadata: { type: "repertoire", tags: ["keep"] } }, destination];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    click("Close dialog");
    click("Files.EditMetadata");
    await act(async () => first.resolve("black"));
    expect(colorButton("black")?.getAttribute("aria-pressed")).toBe("false");
    await act(async () => colorButton("white")!.click());
    await act(async () => second.resolve("black"));
    expect(colorButton("white")?.getAttribute("aria-pressed")).toBe("true");
  });

  test("already-repertoire file with unchanged name, type, and colour no-ops without IPC", async () => {
    mocks.sharedColor.mockResolvedValue("black");
    mocks.data = [{ ...entry, metadata: { type: "repertoire", tags: ["keep"] } }, destination];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    await settle();
    expect(colorButton("black")?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.setGamesOrientation).not.toHaveBeenCalled();
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  test("already-repertoire file with only Black selected writes orientation without metadata IPC", async () => {
    mocks.data = [{ ...entry, metadata: { type: "repertoire", tags: ["keep"] } }, destination];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    await act(async () => colorButton("black")!.click());
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.setGamesOrientation).toHaveBeenCalledExactlyOnceWith(
      entry.handle,
      [0, 1],
      "black",
    );
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  test("blocking unsaved open tab blocks conversion without IPC and shows UnsavedTab", async () => {
    const tabId = "unsaved-repertoire-conversion-tab";
    sessionStorage.setItem(tabId, "corrupt-uninspectable-entry");
    mocks.tabs = [
      {
        value: tabId,
        name: "Unsaved",
        type: "analysis",
        gameOrigin: {
          kind: "file",
          file: entry,
          gameNumber: 1,
        },
      },
    ];
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.setGamesOrientation).not.toHaveBeenCalled();
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe(
      "Files.LineSection.UnsavedTab",
    );
  });

  test("blocking unsaved open tab blocks changing repertoire colour to Black without IPC and shows UnsavedTab", async () => {
    mocks.data = [{ ...entry, metadata: { type: "repertoire", tags: ["keep"] } }, destination];
    const tabId = "unsaved-repertoire-color-tab";
    sessionStorage.setItem(tabId, "corrupt-uninspectable-entry");
    mocks.tabs = [
      {
        value: tabId,
        name: "Unsaved",
        type: "analysis",
        gameOrigin: {
          kind: "file",
          file: entry,
          gameNumber: 1,
        },
      },
    ];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    await act(async () => colorButton("black")!.click());
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.setGamesOrientation).not.toHaveBeenCalled();
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe(
      "Files.LineSection.UnsavedTab",
    );
  });

  test("picking Black on a repertoire file then switching type to game writes only game metadata", async () => {
    mocks.data = [{ ...entry, metadata: { type: "repertoire", tags: ["keep"] } }, destination];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    await act(async () => colorButton("black")!.click());
    setDialogType("game");
    expect(colorButton("white")).toBeNull();
    expect(colorButton("black")).toBeNull();
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.setGamesOrientation).not.toHaveBeenCalled();
    expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.writeWorkspaceFileMetadata).toHaveBeenCalledExactlyOnceWith(
      workspace,
      entry.handle,
      {
        type: "game",
        tags: ["keep"],
      },
    );
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  test("Rename on a repertoire file hides colour buttons and no-ops when unchanged", async () => {
    mocks.data = [{ ...entry, metadata: { type: "repertoire", tags: ["keep"] } }, destination];
    await rerender();
    click("Select sample file");
    click("Rename");
    expect(colorButton("white")).toBeNull();
    expect(colorButton("black")).toBeNull();
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.setGamesOrientation).not.toHaveBeenCalled();
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  test("converting to repertoire while renaming writes orientation then renames with original tags", async () => {
    mocks.data = [{ ...entry, metadata: { type: "game", tags: ["original", "tag"] } }, destination];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    await setDialogName("renamed-repertoire");
    setDialogType("repertoire");
    await act(async () => colorButton("black")!.click());
    await act(async () => dialogButton("Confirm").click());

    expect(mocks.setGamesOrientation).toHaveBeenCalledExactlyOnceWith(
      entry.handle,
      [0, 1],
      "black",
    );
    expect(mocks.setGamesOrientation.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.renameWorkspaceFile.mock.invocationCallOrder[0],
    );
    expect(mocks.renameWorkspaceFile).toHaveBeenCalledExactlyOnceWith(
      workspace,
      entry.handle,
      "renamed-repertoire",
      {
        type: "repertoire",
        tags: ["original", "tag"],
      },
    );
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  test("orientation write rejection skips metadata, keeps dialog open, and surfaces error", async () => {
    mocks.setGamesOrientation.mockRejectedValueOnce(commandError("io", "private diagnostic"));
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    await act(async () => colorButton("black")!.click());
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.setGamesOrientation).toHaveBeenCalledOnce();
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe(
      refusalCopy["Files.OperationFailed"],
    );
    expect(container.textContent).not.toContain("private diagnostic");
  });

  test("changed name and type rename with the chosen type and original tags", async () => {
    mocks.data = [{ ...entry, metadata: { type: "game", tags: ["keep"] } }, destination];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    await setDialogName("changed");
    setDialogType("puzzle");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.renameWorkspaceFile).toHaveBeenCalledWith(workspace, entry.handle, "changed", {
      type: "puzzle",
      tags: ["keep"],
    });
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.mutate).toHaveBeenCalledOnce();
  });

  test.each(["Rename", "Files.EditMetadata"])(
    "unchanged %s closes without IPC or relist",
    async (trigger) => {
      click("Select sample file");
      click(trigger);
      await act(async () => dialogButton("Confirm").click());
      expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
      expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
      expect(mocks.setGamesOrientation).not.toHaveBeenCalled();
      expect(mocks.mutate).not.toHaveBeenCalled();
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      expect(mocks.recentFiles[0]).toMatchObject({
        name: entry.name,
        type: "game",
        lastOpened: 10,
      });
    },
  );

  test("changed Rename stays name-only and sends the current metadata", async () => {
    click("Select sample file");
    click("Rename");
    expect(container.querySelector('[role="dialog"] select')).toBeNull();
    await setDialogName("changed");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.renameWorkspaceFile).toHaveBeenCalledWith(
      workspace,
      entry.handle,
      "changed",
      entry.metadata,
    );
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.mutate).toHaveBeenCalledOnce();
  });

  test.each(["", " "])("Rename changed to blank %j sends no IPC", async (name) => {
    click("Select sample file");
    click("Rename");
    await setDialogName(name);
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.createWorkspaceFile).not.toHaveBeenCalled();
    expect(mocks.createWorkspaceDirectory).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  });

  test("converting type updates open file and fileDraft tabs on that handle", async () => {
    const other = {
      ...entry,
      handle: { id: { id: "other-entry-token" }, kind: "fileWorkspace" as const },
      name: "other.pgn",
    };
    mocks.tabs = [
      {
        value: "open-game",
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: entry, gameNumber: 0 },
      },
      {
        value: "open-draft",
        name: "Draft",
        type: "analysis",
        gameOrigin: { kind: "fileDraft", file: entry },
      },
      {
        value: "other-file",
        name: "Other",
        type: "analysis",
        gameOrigin: { kind: "file", file: other, gameNumber: 0 },
      },
    ];
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.writeWorkspaceFileMetadata).toHaveBeenCalledOnce();
    expect(mocks.tabs).toEqual([
      {
        value: "open-game",
        name: "Game",
        type: "analysis",
        gameOrigin: {
          kind: "file",
          file: { ...entry, metadata: { type: "repertoire", tags: [] } },
          gameNumber: 0,
        },
      },
      {
        value: "open-draft",
        name: "Draft",
        type: "analysis",
        gameOrigin: {
          kind: "fileDraft",
          file: { ...entry, metadata: { type: "repertoire", tags: [] } },
        },
      },
      {
        value: "other-file",
        name: "Other",
        type: "analysis",
        gameOrigin: { kind: "file", file: other, gameNumber: 0 },
      },
    ]);
    expect(mocks.recentFiles).toEqual([
      { name: entry.name, handle: entry.handle, type: "repertoire", lastOpened: 10 },
      {
        name: "other.pgn",
        handle: { id: { id: "other-entry-token" }, kind: "fileWorkspace" },
        type: "game",
        lastOpened: 5,
      },
    ]);
  });

  test("renaming updates open tab file names and keeps type", async () => {
    mocks.tabs = [
      {
        value: "open-game",
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: entry, gameNumber: 1 },
      },
    ];
    click("Select sample file");
    click("Rename");
    await setDialogName("renamed.pgn");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.renameWorkspaceFile).toHaveBeenCalledOnce();
    expect(mocks.tabs[0]).toMatchObject({
      gameOrigin: {
        kind: "file",
        file: { name: "renamed.pgn", metadata: { type: "game", tags: [] }, lastModified: 1 },
      },
    });
    expect(mocks.recentFiles[0]).toMatchObject({
      name: "renamed.pgn",
      type: "game",
      lastOpened: 10,
    });
  });

  test("renaming with surrounding whitespace stores the trimmed name", async () => {
    mocks.tabs = [
      {
        value: "open-game",
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: entry, gameNumber: 1 },
      },
    ];
    click("Select sample file");
    click("Rename");
    await setDialogName("  renamed.pgn  ");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.renameWorkspaceFile).toHaveBeenCalledExactlyOnceWith(
      workspace,
      entry.handle,
      "renamed.pgn",
      { type: "game", tags: [] },
    );
    expect(mocks.tabs[0]).toMatchObject({
      gameOrigin: { file: { name: "renamed.pgn" } },
    });
    expect(mocks.recentFiles[0]).toMatchObject({
      name: "renamed.pgn",
      type: "game",
      lastOpened: 10,
    });
  });

  test("a refused metadata write leaves open tab type unchanged", async () => {
    mocks.writeWorkspaceFileMetadata.mockRejectedValueOnce(new Error("write denied"));
    mocks.tabs = [
      {
        value: "open-game",
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: entry, gameNumber: 0 },
      },
    ];
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.writeWorkspaceFileMetadata).toHaveBeenCalledOnce();
    expect(mocks.tabs[0]).toMatchObject({
      gameOrigin: { file: { metadata: { type: "game" } } },
    });
    expect(mocks.recentFiles[0]).toMatchObject({ type: "game", lastOpened: 10 });
  });

  test("durability-uncertain metadata still patches open tabs", async () => {
    mocks.writeWorkspaceFileMetadata.mockRejectedValueOnce(
      commandError(
        "durability",
        "Committed but durability uncertain: workspace sidecar replacement",
      ),
    );
    mocks.tabs = [
      {
        value: "open-game",
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: entry, gameNumber: 0 },
      },
    ];
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.tabs[0]).toMatchObject({
      gameOrigin: { file: { metadata: { type: "repertoire" } } },
    });
    expect(mocks.recentFiles[0]).toMatchObject({ type: "repertoire", lastOpened: 10 });
  });

  test("unmount before sidecar write resolves still patches open tabs", async () => {
    const write = deferred<undefined>();
    mocks.writeWorkspaceFileMetadata.mockReturnValueOnce(write.promise);
    mocks.tabs = [
      {
        value: "open-game",
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: entry, gameNumber: 0 },
      },
    ];
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.writeWorkspaceFileMetadata).toHaveBeenCalledOnce();
    await act(async () => root.render(<div>Unmounted</div>));
    await act(async () => write.resolve(undefined));
    expect(mocks.tabs[0]).toMatchObject({
      gameOrigin: { file: { metadata: { type: "repertoire" } } },
    });
    expect(mocks.recentFiles[0]).toMatchObject({ type: "repertoire", lastOpened: 10 });
  });

  test("listing refresh failure after metadata write still patches open tabs", async () => {
    mocks.mutate.mockRejectedValueOnce(new Error("list unavailable"));
    mocks.tabs = [
      {
        value: "open-game",
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: entry, gameNumber: 0 },
      },
    ];
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.writeWorkspaceFileMetadata).toHaveBeenCalledOnce();
    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(mocks.tabs[0]).toMatchObject({
      gameOrigin: { file: { metadata: { type: "repertoire" } } },
    });
    expect(mocks.recentFiles[0]).toMatchObject({ type: "repertoire", lastOpened: 10 });
  });

  test("converting repertoire to game updates open tab type", async () => {
    const repertoire = { ...entry, metadata: { type: "repertoire" as const, tags: ["keep"] } };
    mocks.data = [repertoire, destination];
    mocks.recentFiles[0] = { ...mocks.recentFiles[0]!, type: "repertoire" };
    mocks.tabs = [
      {
        value: "open-game",
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: repertoire, gameNumber: 0 },
      },
    ];
    await rerender();
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("game");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.writeWorkspaceFileMetadata).toHaveBeenCalledExactlyOnceWith(
      workspace,
      entry.handle,
      { type: "game", tags: ["keep"] },
    );
    expect(mocks.tabs[0]).toMatchObject({
      gameOrigin: { file: { metadata: { type: "game", tags: ["keep"] } } },
    });
    expect(mocks.recentFiles[0]).toMatchObject({ type: "game", lastOpened: 10 });
  });

  test("edit that changes name and type updates both on the open tab", async () => {
    mocks.tabs = [
      {
        value: "open-game",
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: entry, gameNumber: 0 },
      },
    ];
    click("Select sample file");
    click("Files.EditMetadata");
    setDialogType("repertoire");
    await setDialogName("renamed.pgn");
    await act(async () => dialogButton("Confirm").click());
    expect(mocks.renameWorkspaceFile).toHaveBeenCalledExactlyOnceWith(
      workspace,
      entry.handle,
      "renamed.pgn",
      { type: "repertoire", tags: [] },
    );
    expect(mocks.writeWorkspaceFileMetadata).not.toHaveBeenCalled();
    expect(mocks.tabs[0]).toMatchObject({
      gameOrigin: {
        file: { name: "renamed.pgn", metadata: { type: "repertoire", tags: [] } },
      },
    });
    expect(mocks.recentFiles[0]).toMatchObject({
      name: "renamed.pgn",
      type: "repertoire",
      lastOpened: 10,
    });
  });

  test.each([true, false])(
    "metadata rejection applied=%s retains the shared failure contract",
    async (applied) => {
      mocks.writeWorkspaceFileMetadata.mockRejectedValueOnce(
        applied
          ? commandError(
              "durability",
              "Committed but durability uncertain: workspace sidecar replacement",
            )
          : new Error("write denied"),
      );
      click("Select sample file");
      click("Files.EditMetadata");
      setDialogType("repertoire");
      await act(async () => dialogButton("Confirm").click());
      expect(mocks.mutate).toHaveBeenCalledTimes(applied ? 1 : 0);
      expect(container.querySelector('[role="dialog"]') === null).toBe(applied);
      expect(container.textContent?.includes(refusalCopy["Files.Refusal.Permission"])).toBe(
        !applied,
      );
    },
  );
});

function card() {
  return container.querySelector('[data-testid="file-card"]');
}

async function rerender() {
  await act(async () => root.render(<FilesPage />));
}

/** The folder button exists only without a folder or after a listing failure. */
async function withoutFolder() {
  mocks.workspace = null;
  await rerender();
}

test("the folder button and its sentence appear only without a listed folder", async () => {
  const status = () => container.querySelector('[role="region"][aria-label="Files.Title"]')!;
  expect(status().querySelector("button")).toBeNull();
  expect(status().textContent).not.toContain("Files.EmptyWorkspace");

  await withoutFolder();

  expect(status().querySelector("button")?.textContent).toBe("Choose folder");
  expect(status().textContent).toContain("Files.EmptyWorkspace");
});

describe("workspace controls", () => {
  test("search text reaches the tree", async () => {
    const input = container.querySelector('input[aria-label="Common.Search"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "sam");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(tree().getAttribute("data-search")).toBe("sam");
  });

  test("the type filter reaches the tree and clearing it returns to all types", () => {
    const select = container.querySelector(
      'select[aria-label="Files.FileType"]',
    ) as HTMLSelectElement;
    const choose = (value: string) =>
      act(() => {
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    expect(tree().getAttribute("data-filter")).toBe("");
    choose("puzzle");
    expect(tree().getAttribute("data-filter")).toBe("puzzle");
    choose("game");
    expect(tree().getAttribute("data-filter")).toBe("game");
    choose("");
    expect(tree().getAttribute("data-filter")).toBe("");
  });

  test("create file and create folder stay reachable", () => {
    click("In Files");
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
      "Create folder",
    );
  });
});

describe("selection column", () => {
  test("shows a placeholder without a selection", () => {
    expect(card()).toBeNull();
    expect(container.textContent).toContain("No file selected");
  });

  test("a selected file renders its card and actions, and nothing before the tree changes", () => {
    const before = container.innerHTML.slice(0, container.innerHTML.indexOf('data-testid="tree"'));
    click("Select sample file");
    const after = container.innerHTML.slice(0, container.innerHTML.indexOf('data-testid="tree"'));
    expect(after).toBe(before);
    expect(card()?.textContent).toBe("sample.pgn");
    for (const node of [button("Rename"), button("Move"), button("Common.Delete"), card()!]) {
      expect(tree().compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(container.textContent).not.toContain("No file selected");
  });

  test("a selected folder shows its name and what it holds", () => {
    click("Select destination folder");
    expect(card()).toBeNull();
    expect(button("Rename")).toBeUndefined();
    // An empty folder says so (this suite renders translation keys, and its Stack drops data-*).
    expect(container.textContent).toContain("Files.Folder.Empty");
  });

  test("a refreshed listing re-derives the selection by handle", async () => {
    click("Select sample file");
    mocks.data = [{ ...entry, name: "renamed.pgn", handle: { ...entry.handle } }, destination];
    await rerender();
    expect(card()?.textContent).toBe("renamed.pgn");
    expect(container.querySelector("output")?.textContent).toBe("renamed.pgn");
    // Same handle key: the card is not remounted.
    expect(mocks.cardMounts).toEqual(["sample.pgn"]);
  });

  test("a different file remounts the card", async () => {
    const other = { ...entry, handle: { id: { id: "other-token" }, kind: "fileWorkspace" } };
    click("Select sample file");
    mocks.data = [other, destination];
    await rerender();
    click("Select sample file");
    expect(mocks.cardMounts).toEqual(["sample.pgn", "sample.pgn"]);
  });

  test("a vanished entry clears the selection", async () => {
    click("Select sample file");
    mocks.data = [destination];
    await rerender();
    expect(card()).toBeNull();
    expect(container.textContent).toContain("No file selected");
  });

  test("a different entry kind with the same native key clears the file selection", async () => {
    click("Select sample file");
    mocks.data = [{ ...destination, handle: entry.handle }, destination];
    await rerender();
    expect(card()).toBeNull();
    expect(container.textContent).toContain("No file selected");
  });

  test("the selection stands while no listing is available", async () => {
    click("Select sample file");
    mocks.data = undefined;
    await rerender();
    expect(card()?.textContent).toBe("sample.pgn");
  });
});

describe("renaming a folder", () => {
  const confirm = () => act(async () => dialogButton("Confirm").click());
  const dialog = () => container.querySelector('[role="dialog"]');
  const open = async () => {
    mocks.data = [entry, destination];
    await rerender();
    await act(async () => controller.listProps.onRenameFolder(destination as Directory));
  };

  test("starts on its name and renames the folder with the trimmed new one", async () => {
    mocks.renameWorkspaceFolder.mockReset().mockResolvedValue(null);
    await open();
    expect(dialog()?.getAttribute("aria-label")).toBe("Rename folder");
    const input = dialog()!.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    expect(input.value).toBe(destination.name);
    await setDialogName("  Black ");
    await confirm();
    expect(mocks.renameWorkspaceFolder).toHaveBeenCalledExactlyOnceWith(
      workspace,
      destination.handle,
      "Black",
    );
    expect(mocks.renameWorkspaceFile).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  test("an empty name stays open and the same name closes, both without a rename", async () => {
    mocks.renameWorkspaceFolder.mockReset();
    await open();
    await setDialogName("  ");
    await confirm();
    expect(dialog()).not.toBeNull();
    await setDialogName(` ${destination.name} `);
    await confirm();
    expect(dialog()).toBeNull();
    expect(mocks.renameWorkspaceFolder).not.toHaveBeenCalled();
  });

  test("a refused name keeps the dialog and what was typed", async () => {
    mocks.renameWorkspaceFolder
      .mockReset()
      .mockRejectedValueOnce(commandError("conflict", "private diagnostic"));
    await open();
    await setDialogName("Taken");
    await confirm();
    expect(dialog()!.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.value).toBe(
      "Taken",
    );
    expect(controller.actionError).not.toBe("");
    expect(container.textContent).toContain(controller.actionError);
    expect(container.textContent).not.toContain("private diagnostic");
  });

  test("a folder that is gone meanwhile is not renamed", async () => {
    mocks.renameWorkspaceFolder.mockReset();
    await open();
    mocks.data = [entry];
    await rerender();
    await setDialogName("Black");
    await confirm();
    expect(mocks.renameWorkspaceFolder).not.toHaveBeenCalled();
    expect(controller.actionError).not.toBe("");
    expect(dialog()?.textContent).toContain(controller.actionError);
  });
});
