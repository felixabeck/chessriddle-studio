import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import type CatalogDownloadCard from "../common/CatalogDownloadCard";
import type {
  CombinedDatabaseInfo,
  DatabaseCatalogEntry,
  DownloadableDatabaseInfo,
  ManagedDatabaseInfo,
} from "@/utils/db";
import {
  comparisonDbAtom,
  explorerDatabaseFiltersAtom,
  forgetExplorerDatabaseAtom,
  gameListSortsAtom,
  referenceDbAtom,
} from "@/state/atoms";
import { defaultExplorerFilters } from "@/state/explorerFilters";
import ReferenceDatabaseCard from "./ReferenceDatabaseCard";

type CardProps = ComponentProps<typeof CatalogDownloadCard> & {
  install: NonNullable<ComponentProps<typeof CatalogDownloadCard>["install"]>;
};

const mocks = vi.hoisted(() => ({
  card: null as CardProps | null,
  mergeDatabases: vi.fn(async () => null),
  download: vi.fn(),
  busy: new Set<string>(),
  publish: vi.fn(),
  conversionTarget: null as unknown,
  buildLeaf: null as string | null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en-US" },
    t: (key: string, options?: object) => (options ? `${key} ${JSON.stringify(options)}` : key),
  }),
}));
vi.mock("@mantine/core", () => ({
  Stack: ({ children }: any) => <div>{children}</div>,
  Checkbox: (props: any) => (
    <input
      type="checkbox"
      aria-label={props.label}
      checked={props.checked}
      onChange={props.onChange}
    />
  ),
}));
vi.mock("../common/CatalogDownloadCard", () => ({
  default: (props: CardProps) => {
    mocks.card = props;
    return <div>{props.extra}</div>;
  },
  downloadCatalogItem: async (
    progressId: string,
    item: DownloadableDatabaseInfo,
    _leaf: string,
    _destination: unknown,
    onInstalled: () => Promise<unknown>,
  ) => {
    mocks.download(progressId, item.title);
    await onInstalled();
  },
}));
vi.mock("./DatabaseCredit", () => ({ CombinedDatabaseCredit: () => null }));
vi.mock("@/hooks/downloadJobs", () => ({
  isDownloadJobRunning: (id: string) => mocks.busy.has(id),
}));
vi.mock("swr", () => ({ useSWRConfig: () => ({ mutate: vi.fn() }) }));
vi.mock("@/hooks/useDatabaseList", () => ({ publishDatabaseList: mocks.publish }));
vi.mock("@/components/files/notifyError", () => ({ notifyUnlessCancelled: vi.fn() }));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    mergeDatabases: mocks.mergeDatabases,
    getDatabaseWorkspace: vi.fn(async () => ({ root: { id: "root" } })),
    databaseDownloadDestination: vi.fn(async () => ({ id: "dest" })),
  },
}));
vi.mock("./newDatabase", () => ({
  useLibraryConversion:
    () =>
    (
      target: unknown,
      work: (operation: object, onSecondaryFailure: () => void) => Promise<unknown>,
    ) => {
      mocks.conversionTarget = target;
      return work({ id: "conversion:1", ticket: "ticket", setTarget: () => {} }, () => {});
    },
  buildIntoNewDatabase: async (
    leaf: string,
    _onCreated: unknown,
    build: (target: DatabaseHandle) => Promise<unknown>,
  ) => {
    mocks.buildLeaf = leaf;
    await build(handle("target"));
    return handle("target");
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const handle = (name: string) => ({ id: { id: name }, kind: "database" }) as DatabaseHandle;
const download = (title: string, release: string): DownloadableDatabaseInfo => ({
  title,
  description: "",
  player_count: 1,
  game_count: 10,
  storage_size: 1000,
  downloadLink: `https://example.org/${title}`,
  sha256: "a".repeat(64),
  signature: "sig",
  credit: {
    author: title,
    website: "https://example.org",
    license: { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
    release,
  },
});
const entry: CombinedDatabaseInfo = {
  kind: "combined",
  title: "Reference",
  description: "Both",
  formerTitles: ["Old Reference"],
  sources: ["Base", "Broadcasts"],
  optionalSources: ["Correspondence"],
};
const catalog: DatabaseCatalogEntry[] = [
  download("Base", "2026-12"),
  download("Broadcasts", "2026-11"),
  entry,
  download("Correspondence", "2024-08"),
];
function installed(title: string, extra: Partial<ManagedDatabaseInfo> = {}): ManagedDatabaseInfo {
  return {
    type: "success",
    file: handle(title),
    filename: `${title}.db3`,
    title,
    description: "",
    player_count: 1,
    event_count: 1,
    game_count: 1,
    storage_size: "1",
    indexed: true,
    ...extra,
  } as ManagedDatabaseInfo;
}
const current = { Base: "2026-12", Broadcasts: "2026-11", Correspondence: "2024-08" };

let root: Root;
let host: HTMLDivElement;
const deleteDatabase = vi.fn(async (_file: DatabaseHandle) => {});
let libraryAfterReload: ManagedDatabaseInfo[] = [];
const reloadDatabases = vi.fn(async () => ({ databases: libraryAfterReload }) as never);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.busy.clear();
  deleteDatabase.mockImplementation(async () => {});
  getDefaultStore().set(referenceDbAtom, null);
  getDefaultStore().set(comparisonDbAtom, null);
  getDefaultStore().set(explorerDatabaseFiltersAtom, []);
  getDefaultStore().set(gameListSortsAtom, []);
  mocks.publish.mockImplementation(async () => ({ databases: libraryAfterReload }));
  mocks.conversionTarget = null;
  mocks.buildLeaf = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(databases: ManagedDatabaseInfo[]) {
  await act(async () =>
    root.render(
      <ReferenceDatabaseCard
        entry={entry}
        catalog={catalog}
        databases={databases}
        workspaceFilenames={databases.map((database) => database.filename)}
        deleteDatabase={deleteDatabase}
        reloadDatabases={reloadDatabases}
      />,
    ),
  );
}

const removeSourcesBox = () =>
  host.querySelector<HTMLInputElement>('input[aria-label="Databases.Reference.RemoveSources"]')!;
const optionalBox = () =>
  host.querySelector<HTMLInputElement>('input[aria-label^="Databases.Reference.Optional"]')!;

test("the opt-in starts as the installed copy was built and offers Update when it changes", async () => {
  // The Library list arrives after the dialog opened.
  await render([]);
  expect(optionalBox().checked).toBe(false);
  await render([installed("Reference", { catalog_sources: current })]);
  expect(optionalBox().checked).toBe(true);
  expect(mocks.card!.install.updateNote).toBeUndefined();

  await act(async () => optionalBox().click());
  expect(optionalBox().checked).toBe(false);
  expect(mocks.card!.install.updateNote).toBe("Databases.Reference.Outdated");
});

test("a newer source release offers Update", async () => {
  await render([
    installed("Reference", { catalog_sources: { Base: "2026-11", Broadcasts: "2026-11" } }),
  ]);
  expect(mocks.card!.install.updateNote).toBe("Databases.Reference.Outdated");
});

test("a copy an older merge rule built from the current sources offers a rebuild", async () => {
  libraryAfterReload = [
    installed("Base", { catalog_release: "2026-12" }),
    installed("Broadcasts", { catalog_release: "2026-11" }),
  ];
  const sources = { Base: "2026-12", Broadcasts: "2026-11" };
  await render([
    ...libraryAfterReload,
    installed("Reference", { catalog_sources: sources, merge_outdated: false }),
  ]);
  expect(mocks.card!.install.updateNote).toBeUndefined();

  await render([
    ...libraryAfterReload,
    installed("Reference", { catalog_sources: sources, merge_outdated: true }),
  ]);
  expect(mocks.card!.install.updateNote).toBe("Databases.Reference.OlderBuild");

  // The sources are current, so the rebuild downloads nothing.
  await mocks.card!.install.run();
  expect(mocks.download).not.toHaveBeenCalled();
  expect(deleteDatabase.mock.calls.map(([file]) => file.id.id)).toEqual(["Reference"]);
  expect(mocks.mergeDatabases).toHaveBeenCalledOnce();

  await act(async () => optionalBox().click());
  expect(mocks.card!.install.updateNote).toBe("Databases.Reference.Outdated");
});

test("a former catalog leaf still counts as the installed copy", async () => {
  await render([
    installed("Old Reference", { catalog_sources: { Base: "2026-11", Broadcasts: "2026-11" } }),
  ]);
  expect(mocks.card!.initInstalled).toBe(true);
  expect(mocks.card!.install.updateNote).toBe("Databases.Reference.Outdated");
});

test("the confirmation names downloads, replacements, the rebuild and the space", async () => {
  await render([
    installed("Base", { catalog_release: "2026-10" }),
    installed("Reference", { catalog_sources: { Base: "2026-10", Broadcasts: "2026-11" } }),
  ]);
  const { title, message, irreversible } = await mocks.card!.install.prepare();
  expect(title).toContain("Databases.Reference.ConfirmTitle");
  expect(message).toContain('Databases.Reference.ConfirmDownloads {"titles":"Broadcasts"}');
  expect(message).toContain('Databases.Reference.ConfirmReplace {"titles":"Base"}');
  expect(message).toContain("Databases.Reference.ConfirmRebuild");
  expect(message).toContain("Databases.Reference.ConfirmSpace");
  expect(irreversible).toBe(true);
});

test("the confirmation is irreversible only when a database is replaced or deleted", async () => {
  const irreversible = async () => (await mocks.card!.install.prepare()).irreversible;

  await render([]);
  expect(await irreversible()).toBe(false);

  // Current sources are reused as they are.
  await render([
    installed("Base", { catalog_release: "2026-12" }),
    installed("Broadcasts", { catalog_release: "2026-11" }),
  ]);
  expect(await irreversible()).toBe(false);

  await render([installed("Base", { catalog_release: "2026-10" })]);
  expect(await irreversible()).toBe(true);

  await render([
    installed("Reference", { catalog_sources: { Base: "2026-12", Broadcasts: "2026-11" } }),
  ]);
  expect(await irreversible()).toBe(true);

  await render([]);
  await act(async () => removeSourcesBox().click());
  expect(await irreversible()).toBe(true);
});

const preparing = {
  type: "error",
  file: handle("Broadcasts"),
  filename: "Broadcasts.db3",
  indexed: false,
  transient: "upgrading",
  error: "upgrading",
} as ManagedDatabaseInfo;

test.each([
  ["folder", [installed("Base", { parent: { id: "folder" } } as never)], "BlockedFolder"],
  ["busy", [], "BlockedBusy"],
  ["preparing", [preparing], "BlockedPreparing"],
] as const)(
  "a %s source stops Update before the installed copy is deleted",
  async (_case, sources, key) => {
    if (key === "BlockedBusy") mocks.busy.add("db:https://example.org/Broadcasts");
    await render([installed("Reference", { catalog_sources: { Base: "2026-11" } }), ...sources]);
    await expect(mocks.card!.install.prepare()).rejects.toThrow(`Databases.Reference.${key}`);
    await expect(mocks.card!.install.run()).rejects.toThrow(`Databases.Reference.${key}`);
    expect(deleteDatabase).not.toHaveBeenCalled();
  },
);

test("Update deletes the installed copy, downloads, reloads after each download and builds", async () => {
  libraryAfterReload = [
    installed("Base", { catalog_release: "2026-12", game_count: 1200 }),
    installed("Broadcasts", { game_count: 34 }),
  ];
  await render([
    installed("Base", { catalog_release: "2026-12" }),
    installed("Reference", { catalog_sources: { Base: "2026-12" } }),
  ]);

  await mocks.card!.install.run();

  // The Library row is a build of the reference database, counting towards the games of the
  // sources as read after their downloads.
  expect(mocks.conversionTarget).toEqual({
    title: "Reference",
    sourceFileName: "Base",
    build: { expectedGames: 1234 },
  });

  expect(deleteDatabase.mock.calls.map(([file]) => file.id.id)).toEqual(["Reference"]);
  expect(mocks.buildLeaf).toBe("Reference.db3");
  expect(mocks.download).toHaveBeenCalledWith("db:https://example.org/Broadcasts", "Broadcasts");
  expect(reloadDatabases).not.toHaveBeenCalled();
  expect(mocks.publish).toHaveBeenCalledTimes(2);
  expect(mocks.mergeDatabases).toHaveBeenCalledWith(
    "conversion:1",
    handle("target"),
    {
      base: handle("Base"),
      sources: [handle("Broadcasts")],
      title: "Reference",
      description: "Both",
      catalog_sources: { Base: "2026-12", Broadcasts: "2026-11" },
    },
    "ticket",
  );
});

test("Update deletes a former catalog leaf before writing the current title", async () => {
  libraryAfterReload = [
    installed("Base", { catalog_release: "2026-12", game_count: 1200 }),
    installed("Broadcasts", { game_count: 34 }),
  ];
  await render([
    installed("Base", { catalog_release: "2026-12" }),
    installed("Old Reference", { catalog_sources: { Base: "2026-12" } }),
  ]);

  await mocks.card!.install.run();

  expect(deleteDatabase.mock.calls.map(([file]) => file.id.id)).toEqual(["Old Reference"]);
  expect(mocks.buildLeaf).toBe("Reference.db3");
  expect(mocks.conversionTarget).toEqual({
    title: "Reference",
    sourceFileName: "Base",
    build: { expectedGames: 1234 },
  });
  expect(mocks.download).toHaveBeenCalledWith("db:https://example.org/Broadcasts", "Broadcasts");
  // The download reloads the Library; the install reads it again to find the sources.
  expect(reloadDatabases).not.toHaveBeenCalled();
  expect(mocks.publish).toHaveBeenCalledTimes(2);
  expect(mocks.mergeDatabases).toHaveBeenCalledWith(
    "conversion:1",
    handle("target"),
    {
      base: handle("Base"),
      sources: [handle("Broadcasts")],
      title: "Reference",
      description: "Both",
      catalog_sources: { Base: "2026-12", Broadcasts: "2026-11" },
    },
    "ticket",
  );
});

/** Like the Library's delete: every stored choice naming the database goes with it. */
function forgettingDelete() {
  const store = getDefaultStore();
  deleteDatabase.mockImplementation(async (file) => {
    if (store.get(referenceDbAtom)?.id.id === file.id.id) store.set(referenceDbAtom, null);
    store.set(forgetExplorerDatabaseAtom, file);
  });
  return store;
}

test("Update gives the rebuilt database the star, filters, comparison and sort of the old one", async () => {
  const store = forgettingDelete();
  libraryAfterReload = [
    installed("Base", { catalog_release: "2026-12" }),
    installed("Broadcasts", { catalog_release: "2026-11" }),
  ];
  store.set(referenceDbAtom, handle("Reference"));
  store.set(comparisonDbAtom, handle("Reference"));
  store.set(explorerDatabaseFiltersAtom, [
    {
      database: "Reference",
      filters: { ...defaultExplorerFilters(), player: 4, elo: [2200, 2800] },
    },
  ]);
  store.set(gameListSortsAtom, [{ database: "Reference", sort: "date", direction: "desc" }]);
  await render([...libraryAfterReload, installed("Reference")]);
  const { run } = mocks.card!.install;
  // The dialog may be closed while the install runs.
  await act(async () => root.render(null));
  await run();

  expect(store.get(referenceDbAtom)).toEqual(handle("target"));
  expect(store.get(comparisonDbAtom)).toEqual(handle("target"));
  // Player ids are local to one database file.
  expect(store.get(explorerDatabaseFiltersAtom)).toEqual([
    { database: "target", filters: { ...defaultExplorerFilters(), elo: [2200, 2800] } },
  ]);
  expect(store.get(gameListSortsAtom)).toEqual([
    { database: "target", sort: "date", direction: "desc" },
  ]);
});

test("a starred source the install replaces keeps its star, even when the build then fails", async () => {
  const store = forgettingDelete();
  libraryAfterReload = [
    installed("Base", { file: handle("new Base"), catalog_release: "2026-12" }),
    installed("Broadcasts", { catalog_release: "2026-11" }),
  ];
  store.set(referenceDbAtom, handle("Base"));
  mocks.mergeDatabases.mockRejectedValueOnce(new Error("disk full"));
  await render([installed("Base", { catalog_release: "2026-10" }), libraryAfterReload[1]]);
  await expect(mocks.card!.install.run()).rejects.toThrow("disk full");
  expect(store.get(referenceDbAtom)).toEqual(handle("new Base"));
});

test("a failed rebuild leaves no star, and a star set meanwhile wins", async () => {
  const store = forgettingDelete();
  libraryAfterReload = [
    installed("Base", { catalog_release: "2026-12" }),
    installed("Broadcasts", { catalog_release: "2026-11" }),
  ];
  await render([...libraryAfterReload, installed("Reference")]);

  store.set(referenceDbAtom, handle("Reference"));
  mocks.mergeDatabases.mockRejectedValueOnce(new Error("disk full"));
  await expect(mocks.card!.install.run()).rejects.toThrow("disk full");
  expect(store.get(referenceDbAtom)).toBeNull();

  store.set(referenceDbAtom, handle("Reference"));
  mocks.mergeDatabases.mockImplementationOnce(async () => {
    store.set(referenceDbAtom, handle("Other"));
    return null;
  });
  await mocks.card!.install.run();
  expect(store.get(referenceDbAtom)).toEqual(handle("Other"));
});

test("a source missing after its download is reported in the reader's language", async () => {
  libraryAfterReload = [installed("Base", { catalog_release: "2026-12" })];
  await render([installed("Base", { catalog_release: "2026-12" })]);
  await expect(mocks.card!.install.run()).rejects.toThrow(
    'Databases.Reference.SourceMissing {"title":"Broadcasts"}',
  );
  expect(mocks.mergeDatabases).not.toHaveBeenCalled();
});
