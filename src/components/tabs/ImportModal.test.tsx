import { Result } from "@badrap/result";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LexPgnGamesOutcome, Token } from "@/bindings";
import { tabStorage } from "@/state/store/tabStorage";
import { defaultTree } from "@/utils/treeReducer";
import { hasFileOpenInFlight } from "@/state/fileStructureChange";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";

const fixtures = vi.hoisted(() => ({
  photoOpenResult: undefined as unknown,
  atoms: {
    addRecentFile: Symbol("add-recent-file"),
    coachEnabled: Symbol("coach-enabled"),
    effectiveOwnNames: Symbol("effective-own-names"),
    fontSize: Symbol("font-size"),
  },
  coachEnabled: false,
  ownNames: new Set<string>(),
  file: {
    type: "file",
    handle: { id: { id: "selected-pgn" }, kind: "fileWorkspace" as const },
    name: "selected.pgn",
    numGames: 2,
    metadata: { type: "game", tags: [] },
    lastModified: 1,
  },
  createFile: vi.fn(),
  ensureFileWorkspace: vi.fn(),
  fileRevision: vi.fn(),
  getChesscomGame: vi.fn(),
  getLichessGame: vi.fn(),
  lexPgn: vi.fn(),
  lexPgnGames: vi.fn(),
  countPgnGames: vi.fn(),
  readGames: vi.fn(),
  loadFileGame: vi.fn(),
  notificationsShow: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
  parsePGN: vi.fn(),
  pickPgnFile: vi.fn(),
  replaceNewTab: vi.fn(),
  store: {
    tag: "import-modal-store",
    activeTabId: "owner-tab",
    get: (atom: unknown) =>
      atom === fixtures.atoms.effectiveOwnNames ? fixtures.ownNames : undefined,
    set: (...args: unknown[]) => fixtures.storeSet(...args),
  },
  storeSet: vi.fn(),
  setTabs: vi.fn(),
  openFile: vi.fn(),
}));

vi.mock("@/state/atoms", () => ({
  addRecentFileAtom: fixtures.atoms.addRecentFile,
  effectiveOwnNamesAtom: fixtures.atoms.effectiveOwnNames,
  fontSizeAtom: fixtures.atoms.fontSize,
}));
vi.mock("@/state/coachAvailability", () => ({
  coachEnabledAtom: fixtures.atoms.coachEnabled,
}));
vi.mock("jotai", async (original) => ({
  ...(await original<typeof import("jotai")>()),
  useStore: () => fixtures.store,
  useAtomValue: (atom: unknown) =>
    atom === fixtures.atoms.coachEnabled
      ? fixtures.coachEnabled
      : atom === fixtures.atoms.fontSize
        ? 100
        : undefined,
}));
vi.mock("./ImportPhotoPane", () => ({
  default: ({
    ownerId,
    onReadingChange,
    openImportedGame,
  }: {
    ownerId?: string;
    onReadingChange?: (reading: boolean) => void;
    openImportedGame?: (ownerId: string, tab: object, tree: object) => unknown;
  }) => (
    <div data-testid="import-photo-pane" data-owner={ownerId}>
      <button
        type="button"
        data-testid="open-photo-game"
        onClick={() => {
          fixtures.photoOpenResult = openImportedGame?.(
            ownerId ?? "",
            { name: "Read game", type: "analysis" },
            { photoTree: true },
          );
        }}
      >
        Open
      </button>
      <button
        type="button"
        data-testid="toggle-photo-reading"
        onClick={() => onReadingChange?.(true)}
      >
        Reading
      </button>
    </div>
  ),
}));
vi.mock("@/utils/chess", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/chess")>();
  return {
    ...actual,
    parsePGN: fixtures.parsePGN,
  };
});
vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      lexPgn: fixtures.lexPgn,
      lexPgnGames: fixtures.lexPgnGames,
      fileRevision: fixtures.fileRevision,
      countPgnGames: fixtures.countPgnGames,
      readGames: fixtures.readGames,
    },
  };
});
vi.mock("@mantine/notifications", () => ({
  notifications: { show: fixtures.notificationsShow },
}));
vi.mock("@/utils/chess.com/api", () => ({ getChesscomGame: fixtures.getChesscomGame }));
vi.mock("@/utils/lichess/api", () => ({ getLichessGame: fixtures.getLichessGame }));
vi.mock("@/utils/tabs", () => ({ replaceNewTab: fixtures.replaceNewTab }));
vi.mock("@/utils/files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/files")>()),
  createFile: fixtures.createFile,
  ensureFileWorkspace: fixtures.ensureFileWorkspace,
  loadFileGame: fixtures.loadFileGame,
  pickPgnFile: fixtures.pickPgnFile,
}));
vi.mock("@/utils/openFile", () => ({ openFile: fixtures.openFile }));
vi.mock("@/components/files/notifyError", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/files/notifyError")>()),
  notifyUnlessCancelled: fixtures.notifyUnlessCancelled,
  runUnlessCancelled: async (_title: string, action: () => Promise<void>) => action(),
}));
vi.mock("react-i18next", async () => {
  const { default: catalogue } = await import("@/translation/en-US.json");
  return {
    useTranslation: () => ({
      t: (key: string, options?: { defaultValue?: string; count?: number; name?: string }) =>
        key === "Common.NameAlreadyUsed"
          ? catalogue.translation["Common.NameAlreadyUsed"]
          : key === "Import.StoredSeveralGames"
            ? `${key} ${options?.count} ${options?.name}`
            : (options?.defaultValue ?? key),
    }),
  };
});
vi.mock("../common/AppModal", () => ({
  default: ({
    children,
    opened,
    pending,
    onClose,
  }: {
    children: React.ReactNode;
    opened: boolean;
    pending?: boolean;
    onClose: () => void;
  }) => (
    <div data-testid="modal" data-opened={String(opened)} data-pending={String(Boolean(pending))}>
      <button type="button" data-testid="close-modal" onClick={onClose} />
      {children}
    </div>
  ),
}));
vi.mock("../common/GenericCard", () => ({
  default: ({
    id,
    Header,
    setSelected,
  }: {
    id: string;
    Header: React.ReactNode;
    setSelected?: (id: string) => void;
  }) => (
    <button type="button" data-testid={`mode-${id}`} onClick={() => setSelected?.(id)}>
      {Header}
    </button>
  ),
}));
vi.mock("@/components/common/FileInput", async () => ({
  default: (await import("@/tests/fileInput")).ChooseFileButton,
}));
vi.mock("@mantine/core", () => ({
  Button: ({
    children,
    loading,
    fullWidth: _fullWidth,
    mt: _mt,
    radius: _radius,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    loading?: boolean;
    fullWidth?: boolean;
    mt?: string;
    radius?: string;
  }) => (
    <button type="button" aria-busy={loading} {...props}>
      {children}
    </button>
  ),
  Checkbox: ({
    checked,
    onChange,
  }: {
    checked: boolean;
    onChange: React.ChangeEventHandler<HTMLInputElement>;
  }) => (
    <input type="checkbox" data-testid="save-to-collection" checked={checked} onChange={onChange} />
  ),
  Divider: () => <hr />,
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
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
  SimpleGrid: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Stack: ({ children, role }: { children: React.ReactNode; role?: string }) => (
    <div role={role}>{children}</div>
  ),
  Text: ({ children, role }: { children: React.ReactNode; role?: string }) => (
    <span role={role}>{children}</span>
  ),
  Textarea: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...props} />,
  TextInput: ({
    label,
    error,
    ...props
  }: React.InputHTMLAttributes<HTMLInputElement> & { label?: string; error?: React.ReactNode }) => (
    <label>
      {label}
      <input aria-label={label} {...props} />
      {error && <span data-testid={`error-${label}`}>{error}</span>}
    </label>
  ),
}));

import ImportModal, { importPhotoPaneLoader } from "./ImportModal";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installResizeObserverStub();

const link = "https://www.chess.com/game/live/123";
const linkPgn = '[Event "Online game"]\n\n1. e4 *';

let host: HTMLDivElement;
let root: Root;
let rootMounted: boolean;

function modalElement() {
  return host.querySelector<HTMLDivElement>('[data-testid="modal"]')!;
}

function submitButton() {
  return Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Home.Card.ImportGame.Button",
  )!;
}

function input(label: string) {
  return host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
}

async function renderModal(ownerId = "owner-tab", setOpenModal = vi.fn()) {
  await act(async () => {
    root.render(
      <ImportModal
        ownerId={ownerId}
        openModal
        setOpenModal={setOpenModal}
        setTabs={fixtures.setTabs}
      />,
    );
  });
  rootMounted = true;
  return setOpenModal;
}

async function chooseFile() {
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="choose-file"]')!.click();
  });
  await vi.waitFor(() => expect(fixtures.pickPgnFile).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(submitButton().disabled).toBe(false));
}

async function chooseType(type: "Link" | "FEN") {
  await act(async () => {
    host.querySelector<HTMLButtonElement>(`[data-testid="mode-${type}"]`)!.click();
  });
}

async function setInputValue(target: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pastePgn(pgn: string) {
  const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(textarea, pgn);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return textarea;
}

/** The backend counts two games in the next pasted text, whatever it says, so it is stored. */
function pastedTextHoldsSeveralGames() {
  fixtures.lexPgnGames.mockResolvedValueOnce({
    status: "tooManyGames",
    count: 2,
  } satisfies LexPgnGamesOutcome);
}

function pastedTextHoldsOneGame(tokens: Token[]) {
  fixtures.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [{ status: "ok", tokens }],
  } satisfies LexPgnGamesOutcome);
}

async function pressEnter(target: HTMLInputElement) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

async function clickSubmit() {
  await act(async () => submitButton().click());
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

beforeEach(() => {
  sessionStorage.clear();
  vi.resetAllMocks();
  fixtures.coachEnabled = false;
  fixtures.ownNames = new Set();
  fixtures.fileRevision.mockResolvedValue("r1");
  fixtures.store.activeTabId = "owner-tab";
  fixtures.replaceNewTab.mockReturnValue({ kind: "committed", id: "imported-tab" });
  fixtures.pickPgnFile.mockResolvedValue(fixtures.file);
  fixtures.loadFileGame.mockImplementation(async () => {
    const tree = defaultTree();
    tree.headers.event = "Fresh from disk";
    tree.sourceStamp = "f".repeat(64);
    return {
      pgn: '[Event "Fresh from disk"]\n\n1. d4 *',
      stamp: tree.sourceStamp,
      revision: "r-fresh",
      present: true,
      tree,
    };
  });
  fixtures.parsePGN.mockImplementation(async () => {
    const tree = defaultTree();
    tree.headers.event = "Online game";
    return tree;
  });
  fixtures.getChesscomGame.mockResolvedValue(linkPgn);
  fixtures.getLichessGame.mockResolvedValue(linkPgn);
  fixtures.storeSet.mockImplementation(() => undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  rootMounted = false;
});

afterEach(async () => {
  if (rootMounted) {
    await act(async () => root.unmount());
    rootMounted = false;
  }
  vi.restoreAllMocks();
  host.remove();
});

test("file import passes the fresh file tree and file origin to its owner", async () => {
  const seed = vi.spyOn(tabStorage, "seed");
  fixtures.replaceNewTab.mockReturnValue({ kind: "refused", stage: "workspace" });
  const ownerTreeBytes = "existing-owner-tree-bytes";
  sessionStorage.setItem("owner-tab", ownerTreeBytes);
  const setOpenModal = vi.fn();
  await renderModal("owner-tab", setOpenModal);
  await chooseFile();
  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

  const loaded = await fixtures.loadFileGame.mock.results[0].value;
  expect(fixtures.loadFileGame).toHaveBeenCalledWith(fixtures.file.handle, 0);
  expect(fixtures.loadFileGame).toHaveBeenCalledOnce();
  expect(fixtures.replaceNewTab).toHaveBeenCalledWith({
    store: fixtures.store,
    ownerId: "owner-tab",
    tab: {
      name: "Fresh from disk",
      gameOrigin: {
        kind: "file",
        file: expect.objectContaining({ handle: fixtures.file.handle }),
        gameNumber: 0,
      },
      type: "analysis",
    },
    tree: loaded.tree,
  });
  expect(loaded.tree).toMatchObject({
    sourceStamp: "f".repeat(64),
    headers: { event: "Fresh from disk" },
  });
  expect(seed).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("owner-tab")).toBe(ownerTreeBytes);
  expect(fixtures.storeSet).toHaveBeenCalledWith(
    fixtures.atoms.addRecentFile,
    expect.objectContaining({ handle: fixtures.file.handle }),
  );
  expect(setOpenModal).not.toHaveBeenCalled();
});

test("file import holds its open lease from the first read through tab admission", async () => {
  const tree = defaultTree();
  const loaded = {
    pgn: '[Event "Import"]\n\n*',
    stamp: "import-stamp",
    revision: "import-revision",
    present: true,
    tree,
  };
  const request = deferred<typeof loaded>();
  const key = fileWorkspaceKey(fixtures.file.handle);
  let heldAtRead = false;
  let heldAtAdmission = false;
  fixtures.loadFileGame.mockImplementationOnce(() => {
    heldAtRead = hasFileOpenInFlight(key);
    return request.promise;
  });
  fixtures.replaceNewTab.mockImplementationOnce(() => {
    heldAtAdmission = hasFileOpenInFlight(key);
    return { kind: "committed", id: "imported-tab" };
  });
  await renderModal();
  await chooseFile();
  await clickSubmit();
  try {
    expect(heldAtRead).toBe(true);
    expect(hasFileOpenInFlight(key)).toBe(true);
    expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
  } finally {
    await act(async () => request.resolve(loaded));
  }
  expect(fixtures.replaceNewTab).toHaveBeenCalledOnce();
  expect(heldAtAdmission).toBe(true);
  expect(hasFileOpenInFlight(key)).toBe(false);
});

test("saving an imported PGN copies its source before submitting the reloaded file tree", async () => {
  const workspace = { id: { id: "workspace" }, kind: "fileWorkspace" } as const;
  const savedFile = {
    ...fixtures.file,
    handle: { id: { id: "saved-pgn" }, kind: "fileWorkspace" as const },
  };
  const sourceTree = defaultTree();
  sourceTree.headers.event = "Source preflight";
  const savedTree = defaultTree();
  savedTree.headers.event = "Saved file";
  const sourceKey = fileWorkspaceKey(fixtures.file.handle);
  const savedKey = fileWorkspaceKey(savedFile.handle);
  const leasesAtReads: boolean[] = [];
  let leasesAtAdmission: boolean[] = [];
  fixtures.loadFileGame
    .mockImplementationOnce(async () => {
      leasesAtReads.push(hasFileOpenInFlight(sourceKey));
      return {
        pgn: '[Event "Source preflight"]\n\n1. e4 *',
        stamp: "source-stamp",
        revision: "source-revision",
        present: true,
        tree: sourceTree,
      };
    })
    .mockImplementationOnce(async () => {
      leasesAtReads.push(hasFileOpenInFlight(savedKey));
      return {
        pgn: '[Event "Saved file"]\n\n1. d4 *',
        stamp: "saved-stamp",
        revision: "saved-revision",
        present: true,
        tree: savedTree,
      };
    });
  fixtures.replaceNewTab.mockImplementationOnce(() => {
    leasesAtAdmission = [hasFileOpenInFlight(sourceKey), hasFileOpenInFlight(savedKey)];
    return { kind: "committed", id: "imported-tab" };
  });
  fixtures.ensureFileWorkspace.mockResolvedValue(workspace);
  fixtures.createFile.mockResolvedValue({ isErr: false, value: savedFile });
  await renderModal();
  await chooseFile();
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

  expect(fixtures.createFile).toHaveBeenCalledWith({
    filename: "selected.pgn",
    filetype: "game",
    content: {
      kind: "copy",
      source: fixtures.file.handle,
      revision: "source-revision",
    },
    workspace,
    parent: workspace,
    listingCache: expect.objectContaining({
      cache: expect.anything(),
      mutate: expect.any(Function),
    }),
  });
  expect(fixtures.loadFileGame).toHaveBeenCalledTimes(2);
  expect(fixtures.loadFileGame).toHaveBeenNthCalledWith(1, fixtures.file.handle, 0);
  expect(fixtures.loadFileGame).toHaveBeenNthCalledWith(2, savedFile.handle, 0);
  expect(fixtures.replaceNewTab).toHaveBeenCalledWith(
    expect.objectContaining({
      tab: expect.objectContaining({
        gameOrigin: { kind: "file", file: savedFile, gameNumber: 0 },
      }),
      tree: savedTree,
    }),
  );
  expect(leasesAtReads).toEqual([true, true]);
  expect(leasesAtAdmission).toEqual([true, true]);
  expect(hasFileOpenInFlight(sourceKey)).toBe(false);
  expect(hasFileOpenInFlight(savedKey)).toBe(false);
});

test("a PGN file saved as Repertoire writes Orientation without loading game 0 first and forwards ownerId/store", async () => {
  const workspace = { id: { id: "workspace" }, kind: "fileWorkspace" } as const;
  const savedFile = {
    ...fixtures.file,
    name: "selected",
    metadata: { type: "repertoire", tags: [] },
  };
  fixtures.countPgnGames.mockResolvedValueOnce(2);
  fixtures.readGames.mockResolvedValueOnce([
    { pgn: "malformed", stamp: "s0", revision: "r1", present: true, omission: "too-large" },
    { pgn: "1. e4 c5 *", stamp: "s1", revision: "r1", present: true },
  ]);
  fixtures.lexPgn.mockResolvedValueOnce([
    { type: "San", value: "e4" },
    { type: "San", value: "c5" },
  ]);
  fixtures.ensureFileWorkspace.mockResolvedValue(workspace);
  fixtures.createFile.mockResolvedValue({ isErr: false, value: savedFile });
  fixtures.openFile.mockResolvedValueOnce("tab-id");
  const setOpenModal = vi.fn();

  await renderModal("new-tab-owner", setOpenModal);
  await chooseFile();
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="color-black"]')!.click(),
  );
  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.openFile).toHaveBeenCalledOnce());

  expect(fixtures.loadFileGame).not.toHaveBeenCalled();
  expect(fixtures.createFile).toHaveBeenCalledWith(
    expect.objectContaining({
      filename: "selected.pgn",
      filetype: "repertoire",
      // Each game of the source is one game of the new repertoire, in the chosen colour.
      content: { kind: "games", pgns: [expect.stringContaining('[Orientation "black"]')] },
    }),
  );
  expect(fixtures.openFile).toHaveBeenCalledWith(savedFile, fixtures.setTabs, {
    tabName: "selected",
    ownerId: "new-tab-owner",
    store: fixtures.store,
    signal: expect.any(AbortSignal),
  });
  // The omitted first game is left out and named in the summary.
  expect(fixtures.notificationsShow).toHaveBeenCalledWith(
    expect.objectContaining({
      color: "warning",
      title: "Repertoire.Import.SuccessTitle",
      message: expect.stringContaining("Repertoire.Import.LeftOut"),
    }),
  );
  expect(setOpenModal).toHaveBeenCalledWith(false);
});

test("repertoire import refusal before createFile keeps ImportModal open with inline error", async () => {
  fixtures.lexPgnGames.mockResolvedValueOnce({ status: "games", games: [] });
  const setOpenModal = vi.fn();
  await renderModal("owner-tab", setOpenModal);
  await pastePgn("invalid");
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await setInputValue(input("Common.Name"), "Bad Rep");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
  );
  await clickSubmit();

  expect(fixtures.createFile).not.toHaveBeenCalled();
  expect(setOpenModal).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Repertoire.Import.Error.NoUsableGames");
});

test("a rejected game-0 preflight creates no copied file", async () => {
  fixtures.loadFileGame.mockRejectedValueOnce(new Error("game 0 is too large"));
  await renderModal();
  await chooseFile();
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await clickSubmit();

  expect(fixtures.loadFileGame).toHaveBeenCalledTimes(1);
  expect(fixtures.loadFileGame).toHaveBeenCalledWith(fixtures.file.handle, 0);
  expect(fixtures.ensureFileWorkspace).not.toHaveBeenCalled();
  expect(fixtures.createFile).not.toHaveBeenCalled();
  expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
  expect(hasFileOpenInFlight(fileWorkspaceKey(fixtures.file.handle))).toBe(false);
});

test.each([
  {
    saveState: "unsaved",
    nameInput: null,
    fieldError: null,
    submitError: expect.objectContaining({ textContent: "Name already used" }),
  },
  {
    saveState: "saved",
    nameInput: expect.objectContaining({ value: "Najdorf repertoire" }),
    fieldError: expect.objectContaining({ textContent: "Name already used" }),
    submitError: null,
  },
])(
  "$saveState pasted PGN conflict retains input and shows Name already used",
  async ({ saveState, nameInput, fieldError, submitError }) => {
    const { tauri, TauriCommandError } = await import("@/platform/tauri");
    const create = vi.spyOn(tauri, "createWorkspaceFile").mockRejectedValueOnce(
      new TauriCommandError({
        tag: "backend-error",
        category: "conflict",
        nameTaken: true,
        message: "unrelated diagnostic",
      }),
    );
    fixtures.ensureFileWorkspace.mockResolvedValue({
      id: { id: "workspace" },
      kind: "fileWorkspace",
    });
    fixtures.createFile.mockImplementation(
      (await vi.importActual<typeof import("@/utils/files")>("@/utils/files")).createFile,
    );
    const setOpen = await renderModal();
    if (saveState === "unsaved") pastedTextHoldsSeveralGames();
    const textarea = await pastePgn(linkPgn);
    if (saveState === "saved") {
      await act(async () =>
        host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
      );
      await setInputValue(input("Common.Name"), "Najdorf repertoire");
    }
    await clickSubmit();

    expect(host.textContent).toContain("Name already used");
    expect(host.querySelector('input[aria-label="Common.Name"]')).toEqual(nameInput);
    expect(host.querySelector('[data-testid="error-Common.Name"]')).toEqual(fieldError);
    expect(submitButton().nextElementSibling).toEqual(submitError);
    expect(textarea.value).toBe(linkPgn);
    expect(fixtures.loadFileGame).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("unrelated diagnostic");
    expect(modalElement().dataset.opened).toBe("true");
    expect(create).toHaveBeenCalledOnce();
    expect(fixtures.openFile).not.toHaveBeenCalled();
    expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
    expect(fixtures.storeSet).not.toHaveBeenCalled();
    expect(fixtures.setTabs).not.toHaveBeenCalled();
    expect(fixtures.notifyUnlessCancelled).not.toHaveBeenCalled();
    expect(setOpen).not.toHaveBeenCalled();
  },
);

test.each(["saved file", "pasted PGN"])(
  "cleanup importing %s retains values and blocks success continuations",
  async (branch) => {
    const { tauri, TauriCommandError } = await import("@/platform/tauri");
    const cause = new TauriCommandError({
      tag: "backend-error",
      category: "operation-and-cleanup",
      message: "private diagnostic",
    });
    const create = vi.spyOn(tauri, "createWorkspaceFile").mockRejectedValueOnce(cause);
    const list = vi
      .spyOn(tauri, "listFileWorkspace")
      .mockResolvedValueOnce({ entries: [], unread: [] });
    fixtures.ensureFileWorkspace.mockResolvedValue({
      id: { id: "workspace" },
      kind: "fileWorkspace",
    });
    fixtures.createFile.mockImplementation(
      (await vi.importActual<typeof import("@/utils/files")>("@/utils/files")).createFile,
    );
    const setOpen = await renderModal();
    if (branch === "saved file") {
      await chooseFile();
      await act(async () =>
        host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
      );
    } else {
      pastedTextHoldsSeveralGames();
      await pastePgn(linkPgn);
    }
    await clickSubmit();
    expect(host.textContent).toContain(
      "The file operation failed, and cleanup also failed. Files or folders may remain. Check the collection before trying again.",
    );
    expect(host.textContent).not.toContain("private diagnostic");
    const retainedValue =
      branch === "saved file" ? input("Common.Name").value : host.querySelector("textarea")?.value;
    expect(retainedValue).toBe(branch === "saved file" ? "selected.pgn" : linkPgn);
    expect(create).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledOnce();
    expect(fixtures.openFile).not.toHaveBeenCalled();
    expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
    expect(fixtures.storeSet).not.toHaveBeenCalled();
    expect(fixtures.notifyUnlessCancelled).not.toHaveBeenCalled();
    expect(setOpen).not.toHaveBeenCalled();
  },
);

test.each([
  {
    nameTaken: true,
    message: "unrelated diagnostic",
    expected: "Name already used",
    hidden: "unrelated diagnostic",
  },
  {
    message: "Conflict: source PGN changed",
    expected:
      "The operation could not use the current collection state. Review the current files and choose the item or destination again.",
    hidden: "Conflict: source PGN changed",
  },
])("saved file conflict $message retains input and shows $expected", async (failure) => {
  const { tauri, TauriCommandError } = await import("@/platform/tauri");
  const create = vi.spyOn(tauri, "createWorkspaceFile").mockRejectedValueOnce(
    new TauriCommandError({
      tag: "backend-error",
      category: "conflict",
      message: failure.message,
      ...("nameTaken" in failure ? { nameTaken: failure.nameTaken } : {}),
    }),
  );
  fixtures.ensureFileWorkspace.mockResolvedValue({
    id: { id: "workspace" },
    kind: "fileWorkspace",
  });
  fixtures.createFile.mockImplementation(
    (await vi.importActual<typeof import("@/utils/files")>("@/utils/files")).createFile,
  );
  const setOpen = await renderModal();
  await chooseFile();
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await setInputValue(input("Common.Name"), "Keep this name.pgn");
  await clickSubmit();

  expect(host.textContent).toContain(failure.expected);
  expect(host.querySelector('[data-testid="error-Common.Name"]')?.textContent).toBe(
    failure.expected,
  );
  expect(input("Common.Name").value).toBe("Keep this name.pgn");
  expect(fixtures.loadFileGame).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain(failure.hidden);
  expect(modalElement().dataset.opened).toBe("true");
  expect(create).toHaveBeenCalledOnce();
  expect(fixtures.openFile).not.toHaveBeenCalled();
  expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
  expect(fixtures.storeSet).not.toHaveBeenCalled();
  expect(fixtures.setTabs).not.toHaveBeenCalled();
  expect(fixtures.notifyUnlessCancelled).not.toHaveBeenCalled();
  expect(setOpen).not.toHaveBeenCalled();
});

test.each(["saved file", "pasted PGN"])(
  "cleanup importing %s after unmount uses the files notification",
  async (branch) => {
    const { tauri, TauriCommandError } = await import("@/platform/tauri");
    const cause = new TauriCommandError({
      tag: "backend-error",
      category: "operation-and-cleanup",
      message: "private diagnostic",
    });
    const held = deferred<void>();
    const create = vi.spyOn(tauri, "createWorkspaceFile").mockImplementationOnce(async () => {
      await held.promise;
      throw cause;
    });
    vi.spyOn(tauri, "listFileWorkspace").mockResolvedValueOnce({ entries: [], unread: [] });
    fixtures.ensureFileWorkspace.mockResolvedValue({
      id: { id: "workspace" },
      kind: "fileWorkspace",
    });
    fixtures.createFile.mockImplementation(
      (await vi.importActual<typeof import("@/utils/files")>("@/utils/files")).createFile,
    );
    await renderModal();
    if (branch === "saved file") {
      await chooseFile();
      await act(async () =>
        host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
      );
    } else {
      pastedTextHoldsSeveralGames();
      await pastePgn(linkPgn);
    }
    await clickSubmit();
    expect(create).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
    rootMounted = false;
    await act(async () => held.resolve());
    expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledExactlyOnceWith(
      "Common.Error",
      cause,
      "files",
      "The file operation failed, and cleanup also failed. Files or folders may remain. Check the collection before trying again.",
    );
    expect(fixtures.openFile).not.toHaveBeenCalled();
    expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
    expect(fixtures.storeSet).not.toHaveBeenCalled();
  },
);

test("Link import parses and submits its tree once with the owner and analysis fields", async () => {
  const seed = vi.spyOn(tabStorage, "seed");
  const tree = defaultTree();
  tree.headers.event = "Parsed online game";
  fixtures.parsePGN.mockResolvedValue(tree);
  await renderModal("link-owner");
  await chooseType("Link");
  await setInputValue(input("Import.GameURL"), link);
  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

  expect(fixtures.getChesscomGame).toHaveBeenCalledWith(link);
  expect(fixtures.parsePGN).toHaveBeenCalledWith(linkPgn);
  expect(fixtures.replaceNewTab).toHaveBeenCalledWith({
    store: fixtures.store,
    ownerId: "link-owner",
    tab: {
      name: "Parsed online game",
      gameOrigin: { kind: "none" },
      type: "analysis",
    },
    tree,
  });
  expect(seed).not.toHaveBeenCalled();
});

test("Link import opens a game the user played as Black from Black's side", async () => {
  fixtures.ownNames = new Set(["caruana"]);
  const tree = defaultTree();
  tree.headers.white = "Carlsen";
  tree.headers.black = "Caruana";
  fixtures.parsePGN.mockResolvedValue(tree);
  await renderModal();
  await chooseType("Link");
  await setInputValue(input("Import.GameURL"), link);
  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

  expect(fixtures.replaceNewTab.mock.calls[0][0].tree.headers.orientation).toBe("black");
});

test("FEN import submits a tree with the normalized FEN and owner fields", async () => {
  const seed = vi.spyOn(tabStorage, "seed");
  const normalizedFen = "8/8/8/8/8/8/8/K6k w - - 0 1";
  await renderModal("fen-owner");
  await chooseType("FEN");
  await setInputValue(input("FEN"), ` ${normalizedFen} `);
  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

  expect(fixtures.replaceNewTab).toHaveBeenCalledWith({
    store: fixtures.store,
    ownerId: "fen-owner",
    tab: {
      name: "Home.Card.AnalysisBoard.Title",
      gameOrigin: { kind: "none" },
      type: "analysis",
    },
    tree: expect.objectContaining({ headers: expect.objectContaining({ fen: normalizedFen }) }),
  });
  expect(seed).not.toHaveBeenCalled();
});

test("FEN import drops an en-passant square the engine would reject (f-20261115-25)", async () => {
  await renderModal("fen-ep-owner");
  await chooseType("FEN");
  await setInputValue(input("FEN"), "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e3 0 1");
  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

  const installed = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  expect(fixtures.replaceNewTab).toHaveBeenCalledWith(
    expect.objectContaining({
      tree: expect.objectContaining({
        root: expect.objectContaining({ fen: installed }),
        headers: expect.objectContaining({ fen: installed }),
      }),
    }),
  );
});

test("an invalid FEN shows its catalogue error and submits nothing", async () => {
  await renderModal("fen-invalid-owner");
  await chooseType("FEN");
  await setInputValue(input("FEN"), "8/8/8/8/8/8/8/K6k w - - x 1");
  await clickSubmit();

  expect(host.querySelector('[data-testid="error-FEN"]')?.textContent).toBe(
    "Errors.InvalidHalfmoves",
  );
  expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
});

test("a refused import keeps its inputs and modal open for a full retry", async () => {
  fixtures.replaceNewTab
    .mockReturnValueOnce({ kind: "refused", stage: "workspace" })
    .mockReturnValueOnce({ kind: "committed", id: "retried-import" });
  const setOpenModal = vi.fn();
  await renderModal("retry-owner", setOpenModal);
  await chooseType("Link");
  await setInputValue(input("Import.GameURL"), link);
  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

  expect(modalElement().dataset.opened).toBe("true");
  expect(input("Import.GameURL").value).toBe(link);
  expect(setOpenModal).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("transaction failed");

  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledTimes(2));
  expect(input("Import.GameURL").value).toBe(link);
  expect(setOpenModal).not.toHaveBeenCalled();
});

const fileRecentOutcomes = [
  { name: "committed", result: { kind: "committed", id: "imported" }, addRecent: true },
  { name: "superseded", result: { kind: "superseded" }, addRecent: true },
  {
    name: "workspace-refused",
    result: { kind: "refused", stage: "workspace" },
    addRecent: true,
  },
  { name: "tree-refused", result: { kind: "refused", stage: "tree" }, addRecent: false },
  { name: "thrown", result: undefined, addRecent: false },
] as const;

test.each(fileRecentOutcomes)(
  "keeps a recent file for the $name import result according to the existing rule",
  async (outcome) => {
    fixtures.replaceNewTab.mockImplementationOnce(() => {
      if (outcome.name === "thrown") throw new Error("transaction failed");
      return outcome.result;
    });
    await renderModal();
    await chooseFile();
    await clickSubmit();
    await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

    const recentFileCall = [
      fixtures.atoms.addRecentFile,
      expect.objectContaining({ handle: fixtures.file.handle }),
    ];
    expect(fixtures.storeSet.mock.calls).toEqual(outcome.addRecent ? [recentFileCall] : []);
    expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledTimes(outcome.name === "thrown" ? 1 : 0);
    expect(hasFileOpenInFlight(fileWorkspaceKey(fixtures.file.handle))).toBe(false);
  },
);

test("keeps AppModal pending until both overlapping submissions settle", async () => {
  const requests: Array<ReturnType<typeof deferred<string>>> = [];
  fixtures.getChesscomGame.mockImplementation(() => {
    const request = deferred<string>();
    requests.push(request);
    return request.promise;
  });
  fixtures.replaceNewTab.mockReturnValue({ kind: "superseded" });
  await renderModal();
  await chooseType("Link");
  const linkInput = input("Import.GameURL");
  await setInputValue(linkInput, link);
  await pressEnter(linkInput);
  await vi.waitFor(() => expect(fixtures.getChesscomGame).toHaveBeenCalledOnce());
  expect(modalElement().dataset.pending).toBe("true");

  await pressEnter(linkInput);
  await vi.waitFor(() => expect(fixtures.getChesscomGame).toHaveBeenCalledTimes(2));
  expect(modalElement().dataset.pending).toBe("true");

  await act(async () => requests[0].resolve(linkPgn));
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());
  expect(modalElement().dataset.pending).toBe("true");

  await act(async () => requests[1].resolve(linkPgn));
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledTimes(2));
  expect(modalElement().dataset.pending).toBe("false");
});

test("captures the original owner when the active tab changes during a deferred Link import", async () => {
  const request = deferred<string>();
  fixtures.getChesscomGame.mockReturnValue(request.promise);
  fixtures.replaceNewTab.mockReturnValue({ kind: "superseded" });
  await renderModal("original-owner");
  await chooseType("Link");
  const linkInput = input("Import.GameURL");
  await setInputValue(linkInput, link);
  await pressEnter(linkInput);
  await vi.waitFor(() => expect(fixtures.getChesscomGame).toHaveBeenCalledOnce());

  fixtures.store.activeTabId = "another-tab";
  await act(async () => {
    request.resolve(linkPgn);
    await request.promise;
  });
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

  expect(fixtures.replaceNewTab.mock.calls[0][0].ownerId).toBe("original-owner");
  expect(fixtures.replaceNewTab.mock.calls[0][0].store.activeTabId).toBe("another-tab");
  expect(host.textContent).not.toContain("transaction failed");
});

test("captures the original owner when it is replaced during a deferred Link import", async () => {
  const request = deferred<string>();
  fixtures.getChesscomGame.mockReturnValue(request.promise);
  fixtures.replaceNewTab.mockReturnValue({ kind: "superseded" });
  await renderModal("original-owner");
  await chooseType("Link");
  const linkInput = input("Import.GameURL");
  await setInputValue(linkInput, link);
  await pressEnter(linkInput);
  await vi.waitFor(() => expect(fixtures.getChesscomGame).toHaveBeenCalledOnce());

  await act(async () => {
    root.render(
      <ImportModal
        ownerId="replacement-owner"
        openModal
        setOpenModal={vi.fn()}
        setTabs={fixtures.setTabs}
      />,
    );
  });
  await act(async () => {
    request.resolve(linkPgn);
    await request.promise;
  });
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

  expect(fixtures.replaceNewTab.mock.calls[0][0].ownerId).toBe("original-owner");
  expect(host.textContent).not.toContain("transaction failed");
});

test("reports a thrown transaction once without rendering submitError while mounted", async () => {
  const error = new Error("transaction failed");
  fixtures.replaceNewTab.mockImplementationOnce(() => {
    throw error;
  });
  await renderModal();
  await chooseType("Link");
  await setInputValue(input("Import.GameURL"), link);
  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledOnce());

  expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", error);
  expect(host.textContent).not.toContain("transaction failed");
});

test("reports a thrown transaction after the modal unmounts", async () => {
  const request = deferred<string>();
  const error = new Error("transaction failed after unmount");
  fixtures.getChesscomGame.mockReturnValue(request.promise);
  fixtures.replaceNewTab.mockImplementationOnce(() => {
    throw error;
  });
  await renderModal();
  await chooseType("Link");
  const linkInput = input("Import.GameURL");
  await setInputValue(linkInput, link);
  await pressEnter(linkInput);
  await vi.waitFor(() => expect(fixtures.getChesscomGame).toHaveBeenCalledOnce());
  await act(async () => root.unmount());
  rootMounted = false;

  await act(async () => {
    request.resolve(linkPgn);
    await request.promise;
  });
  await vi.waitFor(() => expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledOnce());
  expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", error);
  expect(fixtures.replaceNewTab).toHaveBeenCalledOnce();
});

test.each([
  ["an unsupported host", "https://example.org/game/42"],
  ["a lichess URL without a game id", "https://lichess.org/"],
  ["a lichess study", "https://lichess.org/study/abcdefgh"],
  ["a lichess study chapter", "https://lichess.org/study/abcdefgh/ijklmnop"],
  ["a lichess broadcast", "https://lichess.org/broadcast/some-event/round-1/abcdefgh/ijklmnop"],
  ["a lichess puzzle", "https://lichess.org/training/abcde"],
  ["a lichess player", "https://lichess.org/@/abcdefgh"],
  ["a lichess id that is too short", "https://lichess.org/abcdefg"],
  ["a lichess id that is too long", "https://lichess.org/abcdefghi"],
  ["a lichess id longer than a player's link", "https://lichess.org/abcdefgh12345"],
  ["a lichess id with another character", "https://lichess.org/abc-defg"],
  ["a page below a lichess game", "https://lichess.org/abcdefgh/review"],
  ...[
    "analysis",
    "training",
    "practice",
    "insights",
    "features",
    "password",
    "streamer",
    "timeline",
    "security",
  ].map((page) => [`the lichess page ${page}`, `https://lichess.org/${page}`]),
  [
    "a host that only contains chess.com in its path",
    "https://evil.invalid/chess.com/game/live/123",
  ],
  ["a host that only contains lichess in its name", "https://lichess.evil.invalid/abcdefgh"],
  ["text that is not a URL", "chess.com game 123"],
])("Link import rejects %s without replacing its owner", async (_case, url) => {
  await renderModal();
  await chooseType("Link");
  await setInputValue(input("Import.GameURL"), url);
  await clickSubmit();

  await vi.waitFor(() => expect(host.textContent).toContain("Import.UnsupportedGameUrl"));
  expect(fixtures.getChesscomGame).not.toHaveBeenCalled();
  expect(fixtures.getLichessGame).not.toHaveBeenCalled();
  expect(fixtures.parsePGN).not.toHaveBeenCalled();
  expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
});

test.each([
  "https://lichess.org/abcdefgh",
  "https://lichess.org/abcdefgh/black",
  "https://lichess.org/abcdefgh1234",
  "https://lichess.org/game/abcdefgh/white",
  "https://lichess.org/game/export/abcdefgh",
  "https://lichess.org/embed/game/abcdefgh?theme=auto",
])("Link import fetches the lichess game %s names", async (url) => {
  await renderModal("lichess-owner");
  await chooseType("Link");
  await setInputValue(input("Import.GameURL"), url);
  await clickSubmit();
  await vi.waitFor(() => expect(fixtures.replaceNewTab).toHaveBeenCalledOnce());

  expect(fixtures.getLichessGame).toHaveBeenCalledWith("abcdefgh");
  expect(fixtures.getChesscomGame).not.toHaveBeenCalled();
  expect(fixtures.parsePGN).toHaveBeenCalledWith(linkPgn);
  expect(fixtures.replaceNewTab).toHaveBeenCalledWith(
    expect.objectContaining({ ownerId: "lichess-owner" }),
  );
});

test.each([
  [
    { remoteHttpRejection: { status: 404, authorizationSent: false } },
    "The remote resource is not available.",
  ],
  [{}, "Common.RemoteRequest.NoAnswer"],
])("Link import says why Lichess sent no game", async (detail, sentence) => {
  fixtures.getLichessGame.mockRejectedValue({
    tag: "backend-error",
    category: "network",
    message: "raw backend text",
    ...detail,
  });
  await renderModal("lichess-owner");
  await chooseType("Link");
  await setInputValue(input("Import.GameURL"), "https://lichess.org/abcdefgh");
  await clickSubmit();
  await vi.waitFor(() => expect(host.textContent).toContain(sentence));
  expect(host.textContent).not.toContain("raw backend text");
});

test("reports an import failure through a notification after the modal unmounts", async () => {
  const request = deferred<string>();
  const error = new Error("fetch failed after unmount");
  fixtures.getChesscomGame.mockReturnValue(request.promise);
  await renderModal();
  await chooseType("Link");
  const linkInput = input("Import.GameURL");
  await setInputValue(linkInput, link);
  await pressEnter(linkInput);
  await vi.waitFor(() => expect(fixtures.getChesscomGame).toHaveBeenCalledOnce());
  await act(async () => root.unmount());
  rootMounted = false;

  fixtures.parsePGN.mockRejectedValueOnce(error);
  await act(async () => {
    request.resolve(linkPgn);
    await request.promise;
  });
  await vi.waitFor(() => expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledOnce());
  // Not a file creation: the notification keeps the error's own presentation.
  expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledWith(
    "Common.Error",
    error,
    "files",
    undefined,
  );
  expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
});

test("shows an import failure inline while the modal is mounted", async () => {
  fixtures.parsePGN.mockRejectedValueOnce(new Error("unparseable game"));
  await renderModal();
  await chooseType("Link");
  await setInputValue(input("Import.GameURL"), link);
  await clickSubmit();

  await vi.waitFor(() => expect(host.textContent).toContain("unparseable game"));
  expect(fixtures.notifyUnlessCancelled).not.toHaveBeenCalled();
  expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
});

const pastedGame: Token[] = [
  { type: "Header", value: { tag: "White", value: "Ada" } },
  { type: "Header", value: { tag: "Black", value: "Bea" } },
  { type: "San", value: "e4" },
  { type: "Outcome", value: "*" },
];

function expectNothingStored() {
  expect(fixtures.ensureFileWorkspace).not.toHaveBeenCalled();
  expect(fixtures.createFile).not.toHaveBeenCalled();
  expect(fixtures.openFile).not.toHaveBeenCalled();
  expect(fixtures.storeSet).not.toHaveBeenCalled();
}

test.each(["never ticked", "ticked and unticked again"])(
  "one pasted game with Save %s replaces the New tab unsaved and stores nothing",
  async (save) => {
    fixtures.ownNames = new Set(["bea"]);
    pastedTextHoldsOneGame(pastedGame);
    await renderModal("owner-pasted");
    await pastePgn("1. e4 *");
    if (save !== "never ticked") {
      const box = () =>
        host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click();
      await act(async () => box());
      await setInputValue(input("Common.Name"), "Najdorf repertoire");
      await act(async () =>
        host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
      );
      await act(async () => box());
    }
    await clickSubmit();

    expect(fixtures.lexPgnGames).toHaveBeenCalledExactlyOnceWith("1. e4 *", 1);
    expect(fixtures.replaceNewTab).toHaveBeenCalledExactlyOnceWith({
      store: fixtures.store,
      ownerId: "owner-pasted",
      tab: { name: "Ada - Bea", gameOrigin: { kind: "none" }, type: "analysis" },
      tree: expect.objectContaining({
        headers: expect.objectContaining({ white: "Ada", orientation: "black" }),
        root: expect.objectContaining({ children: [expect.objectContaining({ san: "e4" })] }),
      }),
    });
    expectNothingStored();
    expect(fixtures.notificationsShow).not.toHaveBeenCalled();
  },
);

test("a pasted game without names is called Analysis Board", async () => {
  pastedTextHoldsOneGame([{ type: "San", value: "e4" }]);
  await renderModal();
  await pastePgn("1. e4");
  await clickSubmit();

  expect(fixtures.replaceNewTab.mock.calls[0][0].tab.name).toBe("Home.Card.AnalysisBoard.Title");
});

test.each([
  { result: { kind: "committed", id: "imported-tab" }, notices: 1 },
  { result: { kind: "superseded" }, notices: 0 },
])("a shortened variation is named when the game opened ($result.kind)", async (outcome) => {
  fixtures.replaceNewTab.mockReturnValue(outcome.result);
  pastedTextHoldsOneGame([
    { type: "San", value: "e4" },
    { type: "ParenOpen" },
    { type: "San", value: "Ke5" },
    { type: "ParenClose" },
  ]);
  await renderModal();
  await pastePgn("1. e4 (1. Ke5)");
  await clickSubmit();

  expect(fixtures.replaceNewTab).toHaveBeenCalledOnce();
  expect(fixtures.notificationsShow.mock.calls).toEqual(
    Array.from({ length: outcome.notices }, () => [{ message: "Board.Paste.VariationShortened" }]),
  );
});

test.each([
  { text: "no game", games: [], message: "Import.NoReadableGame" },
  {
    text: "a game that cannot be lexed",
    games: [{ status: "failed", message: "private diagnostic" }],
    message: "Import.NoReadableGame",
  },
  {
    text: "an illegal move",
    games: [{ status: "ok", tokens: [{ type: "San", value: "Ke5" }] }],
    message: "Board.Paste.IllegalMove",
  },
] satisfies {
  text: string;
  games: Extract<LexPgnGamesOutcome, { status: "games" }>["games"];
  message: string;
}[])("pasted text with $text shows why and stores nothing", async ({ games, message }) => {
  fixtures.lexPgnGames.mockResolvedValueOnce({ status: "games", games });
  const setOpen = await renderModal();
  const textarea = await pastePgn("hello world");
  await clickSubmit();

  expect(host.querySelector('[role="alert"]')?.textContent).toBe(message);
  expect(host.textContent).not.toContain("private diagnostic");
  expect(textarea.value).toBe("hello world");
  expectNothingStored();
  expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
  expect(setOpen).not.toHaveBeenCalled();
});

test.each(["mode-FEN", "close-modal"])(
  "the reason of a failed import goes when the player leaves it by %s",
  async (control) => {
    fixtures.lexPgnGames.mockResolvedValueOnce({ status: "games", games: [] });
    await renderModal();
    await pastePgn("hello world");
    await clickSubmit();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();

    await act(async () =>
      host.querySelector<HTMLButtonElement>(`[data-testid="${control}"]`)!.click(),
    );
    expect(host.querySelector('[role="alert"]')).toBeNull();
  },
);

test("a refusal of the whole pasted text names its own reason and stores nothing", async () => {
  const { TauriCommandError } = await import("@/platform/tauri");
  fixtures.lexPgnGames.mockRejectedValueOnce(
    new TauriCommandError({
      tag: "backend-error",
      category: "invalid-input",
      message: "PGN string too large",
    }),
  );
  const setOpen = await renderModal();
  const textarea = await pastePgn("1. e4 *");
  await clickSubmit();

  expect(host.textContent).toContain("PGN string too large");
  expect(host.textContent).not.toContain("Import.NoReadableGame");
  expect(textarea.value).toBe("1. e4 *");
  expectNothingStored();
  expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
  expect(setOpen).not.toHaveBeenCalled();
});

test.each([
  {
    games: "one game",
    outcome: { status: "games", games: [{ status: "ok", tokens: pastedGame }] },
    openedFrom: () => fixtures.replaceNewTab.mock.calls[0][0].ownerId,
  },
  {
    games: "several games",
    outcome: { status: "tooManyGames", count: 2 },
    openedFrom: () => fixtures.openFile.mock.calls[0][2].ownerId,
  },
] satisfies { games: string; outcome: LexPgnGamesOutcome; openedFrom: () => string }[])(
  "pasted text with $games goes to the tab it was submitted from",
  async ({ outcome, openedFrom }) => {
    const read = deferred<LexPgnGamesOutcome>();
    fixtures.lexPgnGames.mockReturnValueOnce(read.promise);
    fixtures.ensureFileWorkspace.mockResolvedValue({ id: { id: "ws" }, kind: "fileWorkspace" });
    fixtures.createFile.mockResolvedValue({ isErr: false, value: fixtures.file });
    await renderModal("submitted-from");
    await pastePgn("1. e4 *");
    await clickSubmit();
    await renderModal("another-tab");
    await act(async () => read.resolve(outcome));

    expect(openedFrom()).toBe("submitted-from");
  },
);

test.each([
  { save: false, filename: expect.stringMatching(/^import-\d+$/) },
  { save: true, filename: "My games" },
])(
  "pasted text to store (Save ticked: $save) opens its file in place of the New tab",
  async ({ save, filename }) => {
    const workspace = { id: { id: "workspace" }, kind: "fileWorkspace" } as const;
    fixtures.ensureFileWorkspace.mockResolvedValue(workspace);
    fixtures.createFile.mockResolvedValue({ isErr: false, value: fixtures.file });
    if (!save) pastedTextHoldsSeveralGames();
    await renderModal("owner-pasted");
    const pgn = '[Event "One"]\n\n1. e4 *\n\n[Event "Two"]\n\n1. d4 *';
    await pastePgn(pgn);
    const toggleSave = () =>
      act(async () =>
        host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
      );
    await toggleSave();
    await setInputValue(input("Common.Name"), "My games");
    if (!save) {
      // The name and type chosen before the tick was taken back count no longer.
      await act(async () =>
        host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
      );
      await toggleSave();
    }
    await clickSubmit();

    expect(fixtures.createFile).toHaveBeenCalledExactlyOnceWith({
      filename,
      listingCache: expect.objectContaining({
        cache: expect.anything(),
        mutate: expect.any(Function),
      }),
      filetype: "game",
      content: { kind: "text", pgn },
      workspace,
      parent: workspace,
    });
    expect(fixtures.openFile).toHaveBeenCalledExactlyOnceWith(fixtures.file, fixtures.setTabs, {
      ownerId: "owner-pasted",
      store: fixtures.store,
    });
    expect(fixtures.replaceNewTab).not.toHaveBeenCalled();
    // Only a file nobody asked for is announced.
    expect(fixtures.notificationsShow.mock.calls).toEqual(
      save ? [] : [[{ message: "Import.StoredSeveralGames 2 selected.pgn" }]],
    );
  },
);

test("saved pasted PGN as Repertoire routes through createRepertoireFromPgn with orientation", async () => {
  const workspace = { id: { id: "workspace" }, kind: "fileWorkspace" } as const;
  const savedFile = {
    ...fixtures.file,
    name: "Najdorf repertoire",
    metadata: { type: "repertoire", tags: [] },
  };
  fixtures.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [{ status: "ok", tokens: [{ type: "San", value: "e4" }] }],
  } satisfies LexPgnGamesOutcome);
  fixtures.ensureFileWorkspace.mockResolvedValue(workspace);
  fixtures.createFile.mockResolvedValue({ isErr: false, value: savedFile });
  fixtures.openFile.mockResolvedValueOnce("tab-id");

  await renderModal("owner-pasted");
  await pastePgn('[Event "Pasted"]\n\n1. e4 *');
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await setInputValue(input("Common.Name"), "Najdorf repertoire");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
  );
  await clickSubmit();

  expect(fixtures.createFile).toHaveBeenCalledWith(
    expect.objectContaining({
      filename: "Najdorf repertoire",
      filetype: "repertoire",
      content: { kind: "games", pgns: [expect.stringContaining('[Orientation "white"]')] },
    }),
  );
  expect(fixtures.openFile).toHaveBeenCalledWith(savedFile, fixtures.setTabs, {
    tabName: "Najdorf repertoire",
    ownerId: "owner-pasted",
    store: fixtures.store,
    signal: expect.any(AbortSignal),
  });
});

test("Photo card is shown only while the Coach switch is on and mounts ImportPhotoPane lazily", async () => {
  fixtures.coachEnabled = false;
  await renderModal();
  expect(host.querySelector('[data-testid="mode-Photo"]')).toBeNull();

  fixtures.coachEnabled = true;
  await renderModal();
  const photoCard = host.querySelector<HTMLButtonElement>('[data-testid="mode-Photo"]');
  expect(photoCard).not.toBeNull();

  await act(async () => {
    photoCard!.click();
  });
  await vi.waitFor(() =>
    expect(host.querySelector('[data-testid="import-photo-pane"]')).not.toBeNull(),
  );
  // Generic Import button is hidden in Photo mode; modal pending reflects photo reading.
  expect(submitButton()).toBeUndefined();
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="toggle-photo-reading"]')!.click();
  });
  expect(modalElement().dataset.pending).toBe("true");
});

test("the Photo pane's opener replaces the owner New Tab with an unsaved game", async () => {
  fixtures.coachEnabled = true;
  fixtures.replaceNewTab.mockReturnValueOnce({ kind: "committed", id: "photo-tab" });
  await renderModal();
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="mode-Photo"]')!.click();
  });
  await vi.waitFor(() =>
    expect(host.querySelector('[data-testid="open-photo-game"]')).not.toBeNull(),
  );
  const owner = host.querySelector<HTMLElement>('[data-testid="import-photo-pane"]')!.dataset.owner;
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="open-photo-game"]')!.click();
  });
  expect(fixtures.replaceNewTab).toHaveBeenCalledWith(
    expect.objectContaining({
      ownerId: owner,
      tab: { name: "Read game", type: "analysis", gameOrigin: { kind: "none" } },
      tree: { photoTree: true },
    }),
  );
  expect(fixtures.photoOpenResult).toEqual({ kind: "committed", id: "photo-tab" });
});

test("mode cards cannot switch away from Photo while a reading runs", async () => {
  fixtures.coachEnabled = true;
  await renderModal();
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="mode-Photo"]')!.click();
  });
  await vi.waitFor(() =>
    expect(host.querySelector('[data-testid="import-photo-pane"]')).not.toBeNull(),
  );
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="toggle-photo-reading"]')!.click();
  });

  const pgnCard = host.querySelector<HTMLButtonElement>('[data-testid="mode-PGN"]')!;
  expect(pgnCard.closest("fieldset")?.disabled).toBe(true);
  // Even a click that reaches the card (the fieldset is the first guard) keeps the pane mounted,
  // so the running reading is neither aborted nor its photos dropped.
  await act(async () => {
    pgnCard.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(host.querySelector('[data-testid="import-photo-pane"]')).not.toBeNull();
  expect(submitButton()).toBeUndefined();
});

test("turning the Coach switch off while Photo is selected falls back and unmounts ImportPhotoPane", async () => {
  fixtures.coachEnabled = true;
  await renderModal();
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="mode-Photo"]')!.click();
  });
  await vi.waitFor(() =>
    expect(host.querySelector('[data-testid="import-photo-pane"]')).not.toBeNull(),
  );
  expect(submitButton()).toBeUndefined();

  fixtures.coachEnabled = false;
  await renderModal();
  expect(host.querySelector('[data-testid="mode-Photo"]')).toBeNull();
  expect(host.querySelector('[data-testid="import-photo-pane"]')).toBeNull();
  expect(submitButton()).toBeDefined();
});

test("Photo pane lazy load failure is isolated by PanelErrorBoundary and recovers on retry", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const originalLoad = importPhotoPaneLoader.load;
  let attempts = 0;
  importPhotoPaneLoader.load = () => {
    attempts += 1;
    if (attempts === 1) {
      return Promise.reject(new Error("chunk failed"));
    }
    return originalLoad();
  };
  try {
    fixtures.coachEnabled = true;
    await renderModal();
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="mode-Photo"]')!.click();
    });
    await vi.waitFor(() =>
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Scoresheet.LoadFailed"),
    );

    const retryButton = Array.from(host.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Common.Retry",
    )!;
    await act(async () => {
      retryButton.click();
    });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="import-photo-pane"]')).not.toBeNull(),
    );
    expect(attempts).toBe(2);
  } finally {
    importPhotoPaneLoader.load = originalLoad;
    consoleError.mockRestore();
  }
});

test("repertoire import disables mode cards, file-type cards, and submit while pending and stays single-flight", async () => {
  fixtures.coachEnabled = true;
  let capturedSignal: AbortSignal | undefined;
  let resolveLex!: (value: unknown) => void;
  fixtures.lexPgnGames.mockImplementation(
    (_pgn: string, _max: number, options?: { signal?: AbortSignal }) => {
      capturedSignal = options?.signal;
      return new Promise((resolve) => {
        resolveLex = resolve;
      });
    },
  );

  await renderModal();
  await pastePgn("1. e4 e5 *");
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await setInputValue(input("Common.Name"), "Pending Rep");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
  );
  // Two synchronous clicks in one act fire before React re-renders the disabled state.
  await act(async () => {
    const button = submitButton();
    button.click();
    button.click();
  });
  expect(fixtures.lexPgnGames).toHaveBeenCalledOnce();

  expect(capturedSignal?.aborted).toBe(false);
  for (const selector of [
    '[data-testid="mode-PGN"]',
    '[data-testid="mode-Link"]',
    '[data-testid="mode-FEN"]',
    '[data-testid="mode-Photo"]',
    '[data-testid="mode-game"]',
    '[data-testid="mode-repertoire"]',
    '[data-testid="mode-other"]',
  ]) {
    const button = host.querySelector<HTMLButtonElement>(selector)!;
    expect(button.matches(":disabled")).toBe(true);
  }

  const pendingSubmit = Array.from(host.querySelectorAll("button")).find(
    (btn) => btn.textContent === "Import.Importing",
  )!;
  expect(pendingSubmit).toBeDefined();
  expect(pendingSubmit.disabled).toBe(true);
  expect(fixtures.lexPgnGames).toHaveBeenCalledOnce();

  // Cancel aborts without showing an error or closing.
  const cancelBtn = Array.from(host.querySelectorAll("button")).find(
    (btn) => btn.textContent === "Common.Cancel",
  )!;
  expect(cancelBtn).toBeDefined();
  await act(async () => cancelBtn.click());
  await act(async () => {
    resolveLex({
      status: "games",
      games: [{ status: "ok", tokens: [{ type: "San", value: "e4" }] }],
    } satisfies LexPgnGamesOutcome);
  });
  expect(capturedSignal?.aborted).toBe(true);
  expect(host.textContent).not.toContain("Repertoire.Import.Error");
  expect(fixtures.createFile).not.toHaveBeenCalled();
});

test("repertoire import aborts on close and on unmount", async () => {
  const { cancellationError } = await import("@/platform/tauri");
  const capturedSignals: AbortSignal[] = [];
  fixtures.lexPgnGames.mockImplementation(
    (_pgn: string, _max: number, options?: { signal?: AbortSignal }) => {
      if (options?.signal) capturedSignals.push(options.signal);
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(cancellationError()));
      });
    },
  );

  // Close (openModal -> false) aborts.
  const setOpenModal = await renderModal();
  await pastePgn("1. e4 e5 *");
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await setInputValue(input("Common.Name"), "Close Abort");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
  );
  await clickSubmit();
  expect(capturedSignals[0]?.aborted).toBe(false);

  await act(async () => {
    root.render(
      <ImportModal
        ownerId="owner-tab"
        openModal={false}
        setOpenModal={setOpenModal}
        setTabs={fixtures.setTabs}
      />,
    );
  });
  expect(capturedSignals[0]?.aborted).toBe(true);

  // Unmount aborts on a freshly mounted modal.
  await act(async () => root.unmount());
  root = createRoot(host);
  await renderModal();
  await pastePgn("1. d4 d5 *");
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await setInputValue(input("Common.Name"), "Unmount Abort");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
  );
  await clickSubmit();
  expect(capturedSignals[1]?.aborted).toBe(false);

  await act(async () => root.unmount());
  rootMounted = false;
  expect(capturedSignals[1]?.aborted).toBe(true);
});

test("whitespace-only pasted PGN keeps Import button disabled and empty repertoire name is refused on field", async () => {
  await renderModal();
  await pastePgn("   \t\n  ");
  expect(submitButton().disabled).toBe(true);

  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await setInputValue(input("Common.Name"), "Valid Name");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
  );
  expect(submitButton().disabled).toBe(true);

  await pastePgn("1. e4 *");
  await setInputValue(input("Common.Name"), "   ");
  await clickSubmit();
  expect(host.querySelector('[data-testid="error-Common.Name"]')?.textContent).toBe(
    "Common.RequireName",
  );
  expect(fixtures.lexPgnGames).not.toHaveBeenCalled();
  expect(fixtures.createFile).not.toHaveBeenCalled();
});

test.each(["pasted", "pasted and saved", "chosen file saved"] as const)(
  "a %s PGN whose PGN collection cannot be opened says so and creates nothing",
  async (source) => {
    const { TauriCommandError } = await import("@/platform/tauri");
    fixtures.ensureFileWorkspace.mockRejectedValueOnce(
      new TauriCommandError({ tag: "backend-error", category: "io", message: "I/O failure" }),
    );
    const setOpen = await renderModal();
    if (source === "pasted") pastedTextHoldsSeveralGames();
    if (source === "chosen file saved") await chooseFile();
    else await pastePgn("1. e4 *");
    if (source !== "pasted") {
      await act(async () =>
        host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
      );
      await setInputValue(input("Common.Name"), "Kept");
    }
    await clickSubmit();

    expect(host.textContent).toContain(
      "ChessRiddle Studio could not open the PGN collection folder.",
    );
    expect(host.textContent).not.toContain("I/O failure");
    expect(fixtures.createFile).not.toHaveBeenCalled();
    expect(fixtures.openFile).not.toHaveBeenCalled();
    expect(fixtures.notifyUnlessCancelled).not.toHaveBeenCalled();
    expect(setOpen).not.toHaveBeenCalled();
  },
);

test("a pasted PGN whose file cannot be created shows Files guidance instead of the backend label", async () => {
  const { TauriCommandError } = await import("@/platform/tauri");
  fixtures.ensureFileWorkspace.mockResolvedValueOnce({ id: { id: "ws" }, kind: "fileWorkspace" });
  fixtures.createFile.mockResolvedValueOnce(
    Result.err(
      new TauriCommandError({ tag: "backend-error", category: "io", message: "I/O failure" }),
    ),
  );
  pastedTextHoldsSeveralGames();
  await renderModal();
  await pastePgn("1. e4 *");
  await clickSubmit();

  expect(host.textContent).toContain("Files.OperationFailed");
  expect(host.textContent).not.toContain("I/O failure");
  expect(fixtures.openFile).not.toHaveBeenCalled();
});

test("repertoire create-stage refusal shows on the name field while mounted", async () => {
  fixtures.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [{ status: "ok", tokens: [{ type: "San", value: "e4" }] }],
  } satisfies LexPgnGamesOutcome);
  fixtures.ensureFileWorkspace.mockResolvedValueOnce({ id: { id: "ws" }, kind: "fileWorkspace" });
  fixtures.createFile.mockResolvedValueOnce(Result.err(new Error("name taken or disk failed")));

  await renderModal();
  await pastePgn("1. e4 *");
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  await setInputValue(input("Common.Name"), "Duplicate Name");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
  );
  await clickSubmit();

  expect(host.querySelector('[data-testid="error-Common.Name"]')?.textContent).toBe(
    "Files.OperationFailed",
  );
  expect(fixtures.notifyUnlessCancelled).not.toHaveBeenCalled();
});

test.each(["Err", "reject"] as const)(
  "unmounting after create-stage %s refusal notifies through notifyUnlessCancelled instead of dropping it",
  async (mode) => {
    const createError = new Error("create stage disk failure");
    const createDeferred = deferred<unknown>();
    fixtures.lexPgnGames.mockResolvedValueOnce({
      status: "games",
      games: [{ status: "ok", tokens: [{ type: "San", value: "e4" }] }],
    } satisfies LexPgnGamesOutcome);
    fixtures.ensureFileWorkspace.mockResolvedValueOnce({ id: { id: "ws" }, kind: "fileWorkspace" });
    fixtures.createFile.mockReturnValueOnce(createDeferred.promise);

    await renderModal();
    await pastePgn("1. e4 *");
    await act(async () =>
      host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
    );
    await setInputValue(input("Common.Name"), "Unmount Failure");
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-testid="mode-repertoire"]')!.click(),
    );
    await clickSubmit();
    await vi.waitFor(() => expect(fixtures.createFile).toHaveBeenCalledOnce());

    await act(async () => root.unmount());
    rootMounted = false;

    await act(async () => {
      if (mode === "Err") createDeferred.resolve(Result.err(createError));
      else {
        // reject via next tick after deferred doesn't have reject helper — wrap via rejected promise
        createDeferred.resolve(Promise.reject(createError));
      }
    });

    await vi.waitFor(() => expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledOnce());
    expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledWith(
      "Common.Error",
      createError,
      "files",
      "Files.OperationFailed",
    );
  },
);

test("pressing Enter in the PGN save filename input submits when enabled and ignores disabled or IME composition", async () => {
  const workspace = { id: { id: "ws" }, kind: "fileWorkspace" } as const;
  const savedFile = {
    ...fixtures.file,
    name: "My Import",
    metadata: { type: "game", tags: [] },
  };
  fixtures.ensureFileWorkspace.mockResolvedValue(workspace);
  fixtures.createFile.mockResolvedValue({ isErr: false, value: savedFile });
  fixtures.openFile.mockResolvedValueOnce("tab-id");

  await renderModal();
  await act(async () =>
    host.querySelector<HTMLInputElement>('[data-testid="save-to-collection"]')!.click(),
  );
  const nameInput = input("Common.Name");
  await setInputValue(nameInput, "My Import");

  // Disabled (no PGN text or file yet): Enter does nothing
  await act(async () => {
    nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(fixtures.createFile).not.toHaveBeenCalled();

  await pastePgn("1. e4 e5 *");

  // IME-composing Enter does nothing
  await act(async () => {
    nameInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
    );
  });
  expect(fixtures.createFile).not.toHaveBeenCalled();

  // Regular Enter submits the import
  await act(async () => {
    nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await vi.waitFor(() => expect(fixtures.createFile).toHaveBeenCalledOnce());
});
