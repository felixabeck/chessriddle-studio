import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { tabsAtom } from "@/state/atoms";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { photoGameDialogAtom, openPhotoGameDialogAtom } from "@/state/photoGame";
import { tabStorage } from "@/state/store/tabStorage";
import { getScoresheetPhotoIds, withScoresheetPhotoIds } from "@/utils/scoresheet";
import { defaultTree, type TreeState } from "@/utils/treeReducer";
import PhotoGameDialog from "./PhotoGameDialog";

const fixtures = vi.hoisted(() => ({
  navigate: vi.fn(async (_target: unknown): Promise<void> => undefined),
  notifyUnlessCancelled: vi.fn(),
  paneMounts: 0,
  openResult: undefined as Promise<unknown> | undefined,
}));

vi.mock("@/state/coachAvailability", async () => {
  const { atom } = await import("jotai");
  return { coachEnabledAtom: atom(true) };
});
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fixtures.navigate }));
vi.mock("@/components/files/notifyError", () => ({
  notifyUnlessCancelled: fixtures.notifyUnlessCancelled,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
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
      <button type="button" data-testid="close-modal" onClick={onClose}>
        close
      </button>
      {children}
    </div>
  ),
}));
vi.mock("./ImportPhotoPane", async () => {
  const { useEffect } = await import("react");
  return {
    default: function MockPane({
      ownerId,
      openImportedGame,
      onReadingChange,
      onClose,
    }: {
      ownerId: string;
      openImportedGame: (ownerId: string, tab: object, tree: TreeState) => Promise<unknown>;
      onReadingChange: (reading: boolean) => void;
      onClose: () => void;
    }) {
      useEffect(() => {
        fixtures.paneMounts += 1;
      }, []);
      return (
        <div data-testid="photo-pane" data-owner={ownerId}>
          <button type="button" data-testid="start-reading" onClick={() => onReadingChange(true)}>
            read
          </button>
          <button
            type="button"
            data-testid="open-game"
            onClick={() => {
              fixtures.openResult = openImportedGame(
                ownerId,
                { name: "Read game", type: "analysis" },
                photoTree(),
              );
            }}
          >
            open
          </button>
          <button type="button" data-testid="pane-close" onClick={onClose}>
            done
          </button>
        </div>
      );
    },
  };
});

const PHOTO_ID = "a".repeat(64);
const DATABASE = { id: { id: "meine-partien" }, kind: "database" } as unknown as DatabaseHandle;

function photoTree(): TreeState {
  const tree = defaultTree();
  tree.headers = withScoresheetPhotoIds(tree.headers, [PHOTO_ID]);
  tree.scoresheetReview = { stopped: { ply: 0, tokens: ["e4"] } };
  tree.dirty = true;
  return tree;
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

beforeEach(() => {
  sessionStorage.clear();
  fixtures.navigate.mockReset();
  fixtures.navigate.mockResolvedValue(undefined);
  fixtures.notifyUnlessCancelled.mockReset();
  fixtures.paneMounts = 0;
  fixtures.openResult = undefined;
  store = createStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderDialog() {
  await act(async () => {
    root.render(
      <Provider store={store}>
        <PhotoGameDialog />
      </Provider>,
    );
  });
}

async function click(testId: string) {
  await act(async () => {
    host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
  });
}

async function waitForPane() {
  await vi.waitFor(() => expect(host.querySelector('[data-testid="photo-pane"]')).not.toBeNull());
}

async function openGame(): Promise<unknown> {
  await click("open-game");
  let result: unknown;
  await act(async () => {
    result = await fixtures.openResult;
  });
  return result;
}

test("stays closed until requested and mounts the reader without an owner tab", async () => {
  await renderDialog();
  expect(host.querySelector<HTMLElement>('[data-testid="modal"]')!.dataset.opened).toBe("false");
  expect(host.querySelector('[data-testid="photo-pane"]')).toBeNull();

  await act(async () => store.set(openPhotoGameDialogAtom, { origin: null }));
  await waitForPane();
  expect(host.querySelector<HTMLElement>('[data-testid="modal"]')!.dataset.opened).toBe("true");
  expect(host.querySelector('[data-testid="photo-pane"]')!.getAttribute("data-owner")).toBe("");
});

test("a database request opens one new tab saved to that database, with the photos and review state", async () => {
  await renderDialog();
  await act(async () =>
    store.set(openPhotoGameDialogAtom, { origin: { kind: "databaseDraft", database: DATABASE } }),
  );
  await waitForPane();

  const result = (await openGame()) as { kind: string; id: string };
  expect(result.kind).toBe("committed");

  const tabs = store.get(tabsAtom);
  const opened = tabs.find((tab) => tab.value === result.id);
  expect(opened?.gameOrigin).toEqual({ kind: "databaseDraft", database: DATABASE });
  expect(opened?.type).toBe("analysis");
  const admitted = tabStorage.read(result.id)?.state as TreeState;
  expect(getScoresheetPhotoIds(admitted.headers)).toEqual([PHOTO_ID]);
  expect(admitted.scoresheetReview).toEqual({ stopped: { ply: 0, tokens: ["e4"] } });
  expect(fixtures.navigate).toHaveBeenCalledWith({ to: "/" });
});

test("a menu request opens an unsaved game", async () => {
  await renderDialog();
  await act(async () => store.set(openPhotoGameDialogAtom, { origin: null }));
  await waitForPane();
  const result = (await openGame()) as { kind: string; id: string };
  expect(store.get(tabsAtom).find((tab) => tab.value === result.id)?.gameOrigin).toEqual({
    kind: "none",
  });
});

test("a second request while open neither retargets the save nor mounts a second reader", async () => {
  await renderDialog();
  await act(async () =>
    store.set(openPhotoGameDialogAtom, { origin: { kind: "databaseDraft", database: DATABASE } }),
  );
  await waitForPane();
  await act(async () => store.set(openPhotoGameDialogAtom, { origin: null }));
  expect(store.get(photoGameDialogAtom)).toEqual({
    origin: { kind: "databaseDraft", database: DATABASE },
  });
  expect(host.querySelectorAll('[data-testid="photo-pane"]')).toHaveLength(1);
  expect(fixtures.paneMounts).toBe(1);

  const result = (await openGame()) as { kind: string; id: string };
  expect(store.get(tabsAtom).find((tab) => tab.value === result.id)?.gameOrigin).toEqual({
    kind: "databaseDraft",
    database: DATABASE,
  });
});

test("a rejecting navigation after the commit leaves one tab, reports success and notifies", async () => {
  const failure = new Error("navigation refused");
  fixtures.navigate.mockRejectedValueOnce(failure);
  await renderDialog();
  await act(async () => store.set(openPhotoGameDialogAtom, { origin: null }));
  await waitForPane();
  const result = (await openGame()) as { kind: string; id: string };
  expect(result.kind).toBe("committed");
  expect(store.get(tabsAtom).filter((tab) => tab.name === "Read game")).toEqual([
    expect.objectContaining({ value: result.id }),
  ]);
  await vi.waitFor(() =>
    expect(fixtures.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", failure),
  );
});

test("the dialog cannot be closed while a reading runs, and closes once the pane is done", async () => {
  await renderDialog();
  await act(async () => store.set(openPhotoGameDialogAtom, { origin: null }));
  await waitForPane();

  await click("start-reading");
  expect(host.querySelector<HTMLElement>('[data-testid="modal"]')!.dataset.pending).toBe("true");
  await click("close-modal");
  expect(store.get(photoGameDialogAtom)).not.toBeNull();

  await click("pane-close");
  expect(store.get(photoGameDialogAtom)).toBeNull();
  expect(host.querySelector('[data-testid="photo-pane"]')).toBeNull();
});

test("switching AI features off ends an open dialog for good", async () => {
  await renderDialog();
  await act(async () => store.set(openPhotoGameDialogAtom, { origin: null }));
  await waitForPane();
  await act(async () => store.set(coachEnabledAtom as never, false as never));
  expect(store.get(photoGameDialogAtom)).toBeNull();
  await act(async () => store.set(coachEnabledAtom as never, true as never));
  expect(host.querySelector('[data-testid="photo-pane"]')).toBeNull();
});

test("with AI features switched off the dialog stays closed even when requested", async () => {
  store.set(coachEnabledAtom as never, false as never);
  await renderDialog();
  await act(async () => store.set(openPhotoGameDialogAtom, { origin: null }));
  expect(host.querySelector<HTMLElement>('[data-testid="modal"]')!.dataset.opened).toBe("false");
  expect(host.querySelector('[data-testid="photo-pane"]')).toBeNull();
  expect(store.get(photoGameDialogAtom)).toBeNull();
});
