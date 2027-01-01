import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NotebookEntry, NotebookEntryKind, PositionReading } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";

const CONNECTION = { handle: "conn-1", label: "Local vision" };
const OTHER_CONNECTION = { handle: "conn-2", label: "Other" };
const PICTURE = "data:image/jpeg;base64,AAAA";
const SECOND_PICTURE = "data:image/jpeg;base64,BBBB";
const STORED_ID = "c".repeat(64);

const mocks = vi.hoisted(() => ({
  coachAvailable: vi.fn(),
  coachConnectionHandles: vi.fn(),
  coachPastePicture: vi.fn(),
  coachChoosePicture: vi.fn(),
  coachReadPosition: vi.fn(),
  notebookCreateEntry: vi.fn(),
  notebookUpdateEntry: vi.fn(),
  scoresheetStorePhotos: vi.fn(),
  scoresheetReadPhotos: vi.fn(),
  showPageTab: vi.fn(),
  chosenConnection: { current: null as { handle: string; label: string } | null },
}));

// A refused stored value is reported to the native log, which does not exist in this test.
vi.mock("@/platform/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/native")>()),
  warn: vi.fn(async () => {}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

vi.mock("@/components/common/MiniBoard", () => ({
  MiniBoard: ({ fen, orientation }: { fen: string; orientation: string }) => (
    <div data-testid="mock-mini-board" data-fen={fen} data-orientation={orientation} />
  ),
}));

vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: mocks.showPageTab }),
}));

vi.mock("@/components/panels/coach/AiModelSelection", () => ({
  useAiModelSelection: () => ({
    chosen: {
      connection: mocks.chosenConnection.current,
      model: mocks.chosenConnection.current ? { id: "vision-1", name: "Vision" } : null,
      effort: null,
    },
    reconnect: undefined,
  }),
  aiSelectionHint: () => null,
  AiModelButton: () => <div data-testid="mock-model-button" />,
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    coachAvailable: mocks.coachAvailable,
    coachConnectionHandles: mocks.coachConnectionHandles,
    coachPastePicture: mocks.coachPastePicture,
    coachChoosePicture: mocks.coachChoosePicture,
    coachReadPosition: mocks.coachReadPosition,
    notebookCreateEntry: mocks.notebookCreateEntry,
    notebookUpdateEntry: mocks.notebookUpdateEntry,
    scoresheetStorePhotos: mocks.scoresheetStorePhotos,
    scoresheetReadPhotos: mocks.scoresheetReadPhotos,
  },
}));

// Chessground cannot run in jsdom: the editor's edits are tested in `freeBoardEdits.test.ts` and
// `FreeBoardEditor.test.tsx`; here a stub puts a chosen FEN into the editor.
vi.mock("@/components/boards/FreeBoardEditor", () => ({
  FreeBoardEditor: ({
    fen,
    onChange,
    belowBoard,
  }: {
    fen: string;
    onChange: (fen: string) => void;
    belowBoard?: React.ReactNode;
  }) => (
    <div data-testid="mock-free-board" data-fen={fen}>
      <input
        data-testid="mock-free-board-fen"
        value={fen}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {belowBoard}
    </div>
  ),
}));

const { NotebookEntryDialog } = await import("./NotebookEntryDialog");
const { pictureNoticeAcceptedAtom } = await import("@/state/coach");
const { clearAllScoresheetPhotosForTests } = await import("@/state/scoresheetPhotos");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

type Pending = {
  resolve: (reading: PositionReading) => void;
  reject: (cause: unknown) => void;
  signal: AbortSignal;
};
let pendingReads: Pending[];

function render(props: {
  opened?: boolean;
  initialKind?: NotebookEntryKind;
  positionFen?: string;
  lockKind?: boolean;
  entry?: NotebookEntry | null;
}) {
  const {
    opened = true,
    initialKind = "lesson",
    positionFen = "",
    lockKind = false,
    entry = null,
  } = props;
  root.render(
    <Provider store={store}>
      <MantineProvider env="test">
        <NotebookEntryDialog
          opened={opened}
          mode={entry ? "edit" : "create"}
          initialKind={initialKind}
          lockKind={lockKind}
          entry={entry}
          initialDraft={{ positionFen, orientation: "white", lineText: "", source: "" }}
          groups={[]}
          onClose={() => {}}
          onSaved={() => {}}
        />
      </MantineProvider>
    </Provider>,
  );
}

async function show(props: Parameters<typeof render>[0] = {}) {
  await act(async () => render(props));
  // The Coach switch and the connection handles answer asynchronously.
  await act(async () => {});
  await act(async () => {});
}

const query = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
const button = (testId: string) => query(testId) as HTMLButtonElement | null;
const positionField = () => query("notebook-dialog-position") as HTMLInputElement;
const sideToMove = () => query("notebook-dialog-side-to-move")!;
const sideRadio = (color: "white" | "black") =>
  sideToMove().querySelector(`input[value="${color}"]`) as HTMLInputElement;

async function click(element: Element | null) {
  expect(element).not.toBeNull();
  await act(async () => (element as HTMLElement).click());
  await act(async () => {});
}

async function typePosition(value: string) {
  const input = positionField();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressPaste(target: EventTarget = document.body) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true }));
  });
  await act(async () => {});
}

function withConnection() {
  mocks.coachAvailable.mockResolvedValue(true);
  mocks.coachConnectionHandles.mockResolvedValue([CONNECTION.handle]);
  mocks.chosenConnection.current = CONNECTION;
}

beforeEach(() => {
  localStorage.clear();
  store = createStore();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  pendingReads = [];
  mocks.coachAvailable.mockReset().mockResolvedValue(false);
  mocks.coachConnectionHandles.mockReset().mockResolvedValue([]);
  mocks.coachPastePicture.mockReset().mockResolvedValue({ dataUrl: PICTURE });
  mocks.coachChoosePicture.mockReset().mockResolvedValue({ dataUrl: SECOND_PICTURE });
  mocks.coachReadPosition.mockReset().mockImplementation(
    (_input: unknown, options: { signal: AbortSignal }) =>
      new Promise<PositionReading>((resolve, reject) => {
        pendingReads.push({ resolve, reject, signal: options.signal });
      }),
  );
  mocks.notebookCreateEntry.mockReset();
  mocks.notebookUpdateEntry.mockReset();
  mocks.scoresheetStorePhotos.mockReset().mockResolvedValue([STORED_ID]);
  mocks.scoresheetReadPhotos.mockReset().mockResolvedValue([{ status: "ok", dataUrl: PICTURE }]);
  clearAllScoresheetPhotosForTests();
  mocks.showPageTab.mockReset();
  mocks.chosenConnection.current = null;
});

afterEach(async () => {
  // Every read settles, as the native command always does, so none holds the next test's buttons.
  for (const read of pendingReads) read.reject(new CoachCommandError("cancelled"));
  await act(async () => {});
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("what the lesson dialog shows of the picture reading", () => {
  test("with the Coach off: no controls, no line and no Coach call, but Side to move", async () => {
    await show({ initialKind: "lesson" });
    expect(query("notebook-dialog-picture-paste")).toBeNull();
    expect(query("notebook-dialog-picture-choose")).toBeNull();
    expect(query("notebook-dialog-picture-needs-connection")).toBeNull();
    expect(mocks.coachConnectionHandles).not.toHaveBeenCalled();
    expect(mocks.coachPastePicture).not.toHaveBeenCalled();
    expect(query("notebook-dialog-side-to-move")).not.toBeNull();
    // No paste listener either.
    await pressPaste();
    expect(mocks.coachPastePicture).not.toHaveBeenCalled();
  });

  test("with the Coach on and no connection: Paste and Choose, and the line with the way to the AI settings", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.coachConnectionHandles.mockResolvedValue([]);
    await show();
    expect(query("notebook-dialog-picture-needs-connection")?.textContent).toContain(
      "Coach.Notebook.Picture.NeedsConnection",
    );
    expect(query("notebook-dialog-picture-paste")).not.toBeNull();
    expect(query("notebook-dialog-picture-choose")).not.toBeNull();
    expect(query("notebook-dialog-picture-read")).toBeNull();
    const open = Array.from(
      query("notebook-dialog-picture-needs-connection")!.querySelectorAll("button"),
    ).find((element) => element.textContent === "Scoresheet.Intake.OpenAiSettings");
    await click(open ?? null);
    expect(mocks.showPageTab).toHaveBeenCalledWith("settings");
  });

  test("while the connection check has not answered, neither the line nor the controls show", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.coachConnectionHandles.mockReturnValue(new Promise(() => {}));
    await show();
    expect(mocks.coachConnectionHandles).toHaveBeenCalled();
    expect(query("notebook-dialog-picture-needs-connection")).toBeNull();
    expect(query("notebook-dialog-picture-paste")).not.toBeNull();
    expect(query("notebook-dialog-picture-read")).toBeNull();
    expect(query("notebook-dialog-side-to-move")).not.toBeNull();
  });

  test("a paste still running when the picture is removed does not bring it back", async () => {
    withConnection();
    await show();
    await click(button("notebook-dialog-picture-paste"));
    let finishPaste: (photo: { dataUrl: string }) => void = () => {};
    mocks.coachPastePicture.mockReturnValueOnce(
      new Promise((resolve) => {
        finishPaste = resolve;
      }),
    );
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-remove"));
    await act(async () => finishPaste({ dataUrl: SECOND_PICTURE }));
    await act(async () => {});
    expect(query("notebook-dialog-picture-thumbnail")).toBeNull();
    expect(button("notebook-dialog-picture-paste")?.disabled).toBe(false);
  });

  test("the kinds Principle and Note have no picture part", async () => {
    withConnection();
    for (const kind of ["principle", "note"] as const) {
      await show({ initialKind: kind });
      expect(query("notebook-dialog-picture")).toBeNull();
      expect(query("notebook-dialog-side-to-move")).toBeNull();
    }
  });
});

describe("getting a picture", () => {
  test("paste and choose show a thumbnail; a failed paste keeps the earlier picture; a dismissed picker is silent", async () => {
    withConnection();
    await show();
    await click(button("notebook-dialog-picture-paste"));
    const thumbnail = () =>
      query("notebook-dialog-picture-thumbnail")?.querySelector("img")?.getAttribute("src");
    expect(thumbnail()).toBe(PICTURE);

    mocks.coachPastePicture.mockRejectedValueOnce(new CoachCommandError("clipboardEmpty"));
    await click(button("notebook-dialog-picture-paste"));
    expect(thumbnail()).toBe(PICTURE);
    expect(query("notebook-dialog-picture-intake-error")?.textContent).toBe(
      "Picture.Error.ClipboardEmpty",
    );

    mocks.coachChoosePicture.mockRejectedValueOnce(new CoachCommandError("cancelled"));
    await click(button("notebook-dialog-picture-choose"));
    expect(mocks.coachChoosePicture).toHaveBeenCalledExactlyOnceWith("FilePicker.Images");
    expect(thumbnail()).toBe(PICTURE);
    expect(query("notebook-dialog-picture-intake-error")).toBeNull();

    await click(button("notebook-dialog-picture-choose"));
    expect(thumbnail()).toBe(SECOND_PICTURE);

    mocks.coachChoosePicture.mockRejectedValueOnce(new CoachCommandError("photoUnreadable"));
    await click(button("notebook-dialog-picture-choose"));
    expect(query("notebook-dialog-picture-intake-error")?.textContent).toBe(
      "Picture.Error.PhotoUnreadable",
    );
  });

  test("Ctrl/Cmd+V pastes a picture outside a text field and leaves the position field's paste alone", async () => {
    withConnection();
    await show();
    await pressPaste(positionField());
    expect(mocks.coachPastePicture).not.toHaveBeenCalled();
    await pressPaste(document.body);
    expect(mocks.coachPastePicture).toHaveBeenCalledTimes(1);
    expect(query("notebook-dialog-picture-thumbnail")).not.toBeNull();
  });

  test("no paste listener while the dialog is closed or the notice is open", async () => {
    withConnection();
    await show({ opened: false });
    await pressPaste();
    expect(mocks.coachPastePicture).not.toHaveBeenCalled();

    await show();
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    expect(document.body.textContent).toContain("Coach.Notebook.Picture.Notice.Title");
    await pressPaste();
    expect(mocks.coachPastePicture).toHaveBeenCalledTimes(1);
  });

  test("no paste listener while the larger picture is open", async () => {
    withConnection();
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-thumbnail"));
    expect(query("notebook-dialog-picture-large")).not.toBeNull();
    await pressPaste();
    expect(mocks.coachPastePicture).toHaveBeenCalledTimes(1);
  });
});

describe("reading the position", () => {
  test("a picture is sent only after the notice was accepted for that connection, once", async () => {
    withConnection();
    await show();
    await click(button("notebook-dialog-picture-paste"));
    expect(button("notebook-dialog-picture-read")?.textContent).toBe(
      `Coach.Notebook.Picture.Read:${JSON.stringify({ connection: CONNECTION.label })}`,
    );
    await click(button("notebook-dialog-picture-read"));
    expect(mocks.coachReadPosition).not.toHaveBeenCalled();
    const accept = Array.from(document.querySelectorAll("button")).find(
      (element) => element.textContent === "Coach.Notebook.Picture.Notice.Accept",
    );
    await click(accept ?? null);
    expect(mocks.coachReadPosition).toHaveBeenCalledTimes(1);
    expect(mocks.coachReadPosition.mock.calls[0][0]).toEqual({
      connection: CONNECTION.handle,
      model: "vision-1",
      effort: undefined,
      picture: PICTURE,
      sideToMove: "white",
    });
    expect(store.get(pictureNoticeAcceptedAtom)).toEqual([CONNECTION.handle]);
    expect(JSON.parse(localStorage.getItem("picture-notice-accepted")!)).toEqual([
      CONNECTION.handle,
    ]);

    await act(async () => pendingReads[0].resolve({ status: "noBoard" }));
    await act(async () => {});
    await click(button("notebook-dialog-picture-read"));
    expect(mocks.coachReadPosition).toHaveBeenCalledTimes(2);

    // Another connection asks again, and its acceptance keeps the first one.
    await act(async () => pendingReads[1].resolve({ status: "noBoard" }));
    mocks.chosenConnection.current = OTHER_CONNECTION;
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    expect(mocks.coachReadPosition).toHaveBeenCalledTimes(2);
    const acceptOther = Array.from(document.querySelectorAll("button")).find(
      (element) => element.textContent === "Coach.Notebook.Picture.Notice.Accept",
    );
    await click(acceptOther ?? null);
    expect(store.get(pictureNoticeAcceptedAtom)).toEqual([
      CONNECTION.handle,
      OTHER_CONNECTION.handle,
    ]);
  });

  test("the stored acceptance list is kept across a reload and refused when damaged or too long", async () => {
    // A reload loads the module again; the list is read when the atom is created.
    const reloaded = async () => {
      vi.resetModules();
      const module = await import("@/state/coach");
      return createStore().get(module.pictureNoticeAcceptedAtom);
    };
    localStorage.setItem("picture-notice-accepted", JSON.stringify([CONNECTION.handle]));
    expect(await reloaded()).toEqual([CONNECTION.handle]);
    localStorage.setItem("picture-notice-accepted", "{damaged");
    expect(await reloaded()).toEqual([]);
    localStorage.setItem(
      "picture-notice-accepted",
      JSON.stringify(Array.from({ length: 1000 }, (_, index) => `handle-${index}`)),
    );
    expect(await reloaded()).toEqual([]);
  });

  test("a read fills the position field and orientation, and Undo restores both", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    const before = "4k3/8/8/8/8/8/8/4K3 w - - 0 1";
    await show({ positionFen: before });
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    expect(query("notebook-dialog-picture-reading")).not.toBeNull();
    const read = "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1";
    await act(async () =>
      pendingReads[0].resolve({ status: "position", fen: read, orientation: "black" }),
    );
    await act(async () => {});
    expect(positionField().value).toBe(read);
    expect(query("mock-mini-board")?.getAttribute("data-orientation")).toBe("black");
    const undo = query("notebook-dialog-picture-undo")?.querySelector("button");
    await click(undo ?? null);
    expect(positionField().value).toBe(before);
    expect(query("mock-mini-board")?.getAttribute("data-orientation")).toBe("white");
    expect(query("notebook-dialog-picture-undo")).toBeNull();
  });

  test("Undo is offered only until the next change of the field, and not over an empty field", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show({ positionFen: "" });
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    await act(async () =>
      pendingReads[0].resolve({
        status: "position",
        fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
        orientation: "white",
      }),
    );
    await act(async () => {});
    expect(query("notebook-dialog-picture-undo")).toBeNull();

    await click(button("notebook-dialog-picture-read"));
    await act(async () =>
      pendingReads[1].resolve({
        status: "position",
        fen: "4k3/8/8/8/8/8/3P4/4K3 w - - 0 1",
        orientation: "white",
      }),
    );
    await act(async () => {});
    expect(query("notebook-dialog-picture-undo")).not.toBeNull();
    await typePosition("4k3/8/8/8/8/8/3P4/3K4 w - - 0 1");
    expect(query("notebook-dialog-picture-undo")).toBeNull();
  });

  test("no board, the failure texts, and Try again", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    await act(async () => pendingReads[0].resolve({ status: "noBoard" }));
    await act(async () => {});
    expect(query("notebook-dialog-picture-no-board")?.textContent).toBe(
      "Coach.Notebook.Picture.NoBoard",
    );

    const expected: Record<string, string> = {
      positionUnreadable: "Picture.Error.PositionUnreadable",
      imagesUnsupported: "Picture.Error.ImagesUnsupported",
      invalidInput: "Picture.Error.InvalidInput",
      busy: "Picture.Error.Busy",
      limitExceeded: "Picture.Error.LimitExceeded",
      unavailable: "Picture.Error.Unavailable",
      network: "Coach.Error.Network",
    };
    let index = 1;
    for (const [code, text] of Object.entries(expected)) {
      await click(button("notebook-dialog-picture-read"));
      await act(async () => pendingReads[index].reject(new CoachCommandError(code)));
      await act(async () => {});
      index += 1;
      const failure = query("notebook-dialog-picture-read-error");
      expect(failure?.querySelector('[role="alert"]')?.textContent).toBe(text);
    }
    const tryAgain = query("notebook-dialog-picture-read-error")?.querySelector("button");
    await click(tryAgain ?? null);
    expect(mocks.coachReadPosition).toHaveBeenCalledTimes(index + 1);
    await act(async () => pendingReads[index].reject(new CoachCommandError("cancelled")));
    await act(async () => {});
    expect(query("notebook-dialog-picture-read-error")).toBeNull();
  });

  test("Stop holds the buttons until the command has settled, and the late answer changes nothing", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    await click(button("notebook-dialog-picture-stop"));
    expect(pendingReads[0].signal.aborted).toBe(true);
    expect(button("notebook-dialog-picture-paste")?.disabled).toBe(true);
    expect(button("notebook-dialog-picture-choose")?.disabled).toBe(true);
    expect(query("notebook-dialog-picture-read")).toBeNull();

    await act(async () =>
      pendingReads[0].resolve({
        status: "position",
        fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
        orientation: "black",
      }),
    );
    await act(async () => {});
    expect(positionField().value).toBe("");
    expect(button("notebook-dialog-picture-read")?.disabled).toBe(false);
    expect(button("notebook-dialog-picture-paste")?.disabled).toBe(false);
  });

  test("Remove picture, a kind switch, a close and a save end a running read and drop the picture", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    await click(button("notebook-dialog-picture-remove"));
    expect(pendingReads[0].signal.aborted).toBe(true);
    expect(query("notebook-dialog-picture-thumbnail")).toBeNull();

    // A kind switch.
    await act(async () => pendingReads[0].reject(new CoachCommandError("cancelled")));
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    const principle = document.querySelector('input[type="radio"][value="principle"]');
    await click(principle);
    expect(pendingReads[1].signal.aborted).toBe(true);
    const lesson = document.querySelector('input[type="radio"][value="lesson"]');
    await click(lesson);
    // The picture belongs to the dialog until it closes; only its reading ended.
    expect(query("notebook-dialog-picture-thumbnail")).not.toBeNull();
    await act(async () => pendingReads[1].reject(new CoachCommandError("cancelled")));
    await act(async () => {});

    // A close, then a reopened dialog shows no picture.
    await click(button("notebook-dialog-picture-remove"));
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    await show({ opened: false });
    expect(pendingReads[2].signal.aborted).toBe(true);
    await show({ opened: true });
    expect(query("notebook-dialog-picture-thumbnail")).toBeNull();
    await act(async () => pendingReads[2].reject(new CoachCommandError("cancelled")));
    await act(async () => {});

    // A save.
    mocks.notebookCreateEntry.mockReturnValue(new Promise(() => {}));
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    const title = query("notebook-dialog-title") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(title, "From a book");
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("notebook-dialog-save"));
    expect(mocks.notebookCreateEntry).toHaveBeenCalledTimes(1);
    expect(pendingReads[3].signal.aborted).toBe(true);
  });
});

describe("a read ended by an unmount", () => {
  test("a dialog opened again holds its buttons until the ended read's command has settled", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    await show({ opened: false });
    expect(pendingReads[0].signal.aborted).toBe(true);
    await show({ opened: true });
    expect(button("notebook-dialog-picture-paste")?.disabled).toBe(true);
    await act(async () => pendingReads[0].reject(new CoachCommandError("cancelled")));
    await act(async () => {});
    expect(button("notebook-dialog-picture-paste")?.disabled).toBe(false);
    await click(button("notebook-dialog-picture-paste"));
    expect(button("notebook-dialog-picture-read")?.disabled).toBe(false);
  });
});

describe("Side to move", () => {
  test("rewrites the side to move and clears the en-passant square", async () => {
    await show({ positionFen: "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1" });
    expect(sideRadio("white").checked).toBe(true);
    await click(sideRadio("black"));
    expect(positionField().value).toBe("4k3/8/8/3pP3/8/8/8/4K3 b - - 0 1");
    expect(query("mock-mini-board")).not.toBeNull();
  });

  test("is disabled on an empty field and on text that is no FEN", async () => {
    await show({ positionFen: "" });
    expect(sideRadio("black").disabled).toBe(true);
    await typePosition("not a position");
    expect(sideRadio("black").disabled).toBe(true);
    await click(sideRadio("black"));
    expect(positionField().value).toBe("not a position");
  });

  test("stays enabled when a change puts the other king in check, and can change back", async () => {
    // Black's king on e8 is attacked by the rook on h8: with White to move the position is refused.
    const blackToMove = "4k2R/8/8/8/8/8/8/4K3 b - - 0 1";
    await show({ positionFen: blackToMove });
    expect(query("mock-mini-board")).not.toBeNull();
    await click(sideRadio("white"));
    expect(positionField().value).toBe("4k2R/8/8/8/8/8/8/4K3 w - - 0 1");
    expect(query("mock-mini-board")).toBeNull();
    expect(sideRadio("black").disabled).toBe(false);
    await click(sideRadio("black"));
    expect(positionField().value).toBe(blackToMove);
    expect(query("mock-mini-board")).not.toBeNull();
  });
});

function makeLesson(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
  return {
    id: "l-1",
    kind: "lesson",
    writer: "user",
    title: "From a book",
    body: "",
    group: null,
    source: null,
    inFocus: false,
    archived: false,
    positionFen: null,
    orientation: null,
    lineSan: [],
    createdAt: 1000,
    updatedAt: 1000,
    pictureId: STORED_ID,
    whenToUse: null,
    coachChanged: false,
    sourceId: null,
    contentId: null,
    rowNumberHint: null,
    originLabel: null,
    originWhite: null,
    ...overrides,
  };
}

async function setTitle(value: string) {
  const title = query("notebook-dialog-title") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(title, value);
    title.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the picture is kept with the lesson", () => {
  test("editing a lesson that has an origin sends its existing five origin fields unchanged", async () => {
    const origin = {
      sourceId: "database:club.db3",
      contentId: "a".repeat(64),
      rowNumberHint: 7,
      originLabel: "Doe – Roe, Club 2026",
      originWhite: "Doe",
    };
    const entry = makeLesson({
      title: "From a game",
      positionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
      orientation: "black",
      ...origin,
    });
    mocks.notebookUpdateEntry.mockResolvedValue(entry);
    await show({ entry });
    await click(button("notebook-dialog-save"));
    expect(mocks.notebookUpdateEntry).toHaveBeenCalledWith(
      expect.objectContaining(origin),
      expect.anything(),
    );
  });

  test("without a connection: a pasted picture, the set-up line, and Save stores it before the lesson", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.coachConnectionHandles.mockResolvedValue([]);
    mocks.notebookCreateEntry.mockResolvedValue(makeLesson());
    await show();
    await click(button("notebook-dialog-picture-paste"));
    expect(query("notebook-dialog-picture-thumbnail")).not.toBeNull();
    expect(query("notebook-dialog-picture-guide")?.textContent).toBe(
      "Coach.Notebook.Picture.GuideSetUp",
    );
    await setTitle("From a book");
    await click(button("notebook-dialog-save"));
    expect(mocks.scoresheetStorePhotos).toHaveBeenCalledWith([PICTURE]);
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "lesson", pictureId: STORED_ID }),
    );
    expect(mocks.scoresheetStorePhotos.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.notebookCreateEntry.mock.invocationCallOrder[0],
    );
  });

  test("with a connection the line says to read the position, and it goes once the position is valid", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show();
    await click(button("notebook-dialog-picture-paste"));
    expect(query("notebook-dialog-picture-guide")?.textContent).toBe(
      "Coach.Notebook.Picture.GuideRead",
    );
    await typePosition("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
    expect(query("notebook-dialog-picture-guide")).toBeNull();
  });

  test("a failed store saves nothing and says so; a failed notebook write keeps the stored id", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await setTitle("From a book");

    mocks.scoresheetStorePhotos.mockRejectedValueOnce(new CoachCommandError("cancelled"));
    await click(button("notebook-dialog-save"));
    expect(query("notebook-dialog-picture-save-error")?.textContent).toBe(
      "Coach.Notebook.Picture.SaveFailed",
    );
    expect(mocks.notebookCreateEntry).not.toHaveBeenCalled();

    mocks.notebookCreateEntry.mockRejectedValueOnce(new Error("disk full"));
    await click(button("notebook-dialog-save"));
    expect(query("notebook-dialog-picture-save-error")).toBeNull();
    expect(mocks.scoresheetStorePhotos).toHaveBeenCalledTimes(2);
    expect(mocks.notebookCreateEntry).toHaveBeenCalledTimes(1);

    mocks.notebookCreateEntry.mockResolvedValueOnce(makeLesson());
    await click(button("notebook-dialog-save"));
    expect(mocks.scoresheetStorePhotos).toHaveBeenCalledTimes(2);
    expect(mocks.notebookCreateEntry).toHaveBeenLastCalledWith(
      expect.objectContaining({ pictureId: STORED_ID }),
    );
  });

  test("another kind saves no picture and stores nothing", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.notebookCreateEntry.mockResolvedValue(makeLesson({ kind: "note", pictureId: null }));
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await click(document.querySelector('input[type="radio"][value="note"]'));
    await setTitle("A note");
    await click(button("notebook-dialog-save"));
    expect(mocks.scoresheetStorePhotos).not.toHaveBeenCalled();
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "note", pictureId: null }),
    );
  });

  test("an edited lesson shows its stored picture, and Remove saves no picture", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.notebookUpdateEntry.mockResolvedValue(makeLesson({ pictureId: null }));
    await show({ entry: makeLesson() });
    expect(mocks.scoresheetReadPhotos).toHaveBeenCalledWith([STORED_ID], expect.anything());
    expect(
      query("notebook-dialog-picture-thumbnail")?.querySelector("img")?.getAttribute("src"),
    ).toBe(PICTURE);
    await click(button("notebook-dialog-picture-remove"));
    await click(button("notebook-dialog-save"));
    expect(mocks.notebookUpdateEntry).toHaveBeenCalledWith(
      expect.objectContaining({ id: "l-1", pictureId: null }),
      { kind: "loaded", updatedAt: 1000 },
    );
    expect(mocks.scoresheetStorePhotos).not.toHaveBeenCalled();
  });

  test("a save keeps the stored reference while the picture loads, is unreadable, failed or missing", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.notebookUpdateEntry.mockResolvedValue(makeLesson());
    const outcomes: Array<[string, () => void, string | null]> = [
      [
        "loading",
        () => mocks.scoresheetReadPhotos.mockReturnValueOnce(new Promise(() => {})),
        "notebook-dialog-picture-loading",
      ],
      [
        "unreadable",
        () => mocks.scoresheetReadPhotos.mockResolvedValueOnce([{ status: "unreadable" }]),
        "notebook-dialog-picture-load-failed",
      ],
      [
        "failed",
        () =>
          mocks.scoresheetReadPhotos.mockRejectedValueOnce(new CoachCommandError("photoStorage")),
        "notebook-dialog-picture-load-failed",
      ],
      [
        "missing",
        () => mocks.scoresheetReadPhotos.mockResolvedValueOnce([{ status: "missing" }]),
        "notebook-dialog-picture-missing",
      ],
    ];
    for (const [, arrange, shown] of outcomes) {
      clearAllScoresheetPhotosForTests();
      mocks.notebookUpdateEntry.mockClear();
      arrange();
      await show({ opened: false, entry: makeLesson() });
      await show({ entry: makeLesson() });
      expect(shown ? query(shown) : null).not.toBeNull();
      expect(query("notebook-dialog-picture-remove")).not.toBeNull();
      await click(button("notebook-dialog-save"));
      expect(mocks.notebookUpdateEntry).toHaveBeenCalledWith(
        expect.objectContaining({ pictureId: STORED_ID }),
        { kind: "loaded", updatedAt: 1000 },
      );
    }
    expect(mocks.scoresheetStorePhotos).not.toHaveBeenCalled();
  });

  test("Try again reads an unreadable picture once more", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.scoresheetReadPhotos.mockResolvedValueOnce([{ status: "unreadable" }]);
    await show({ entry: makeLesson() });
    const retry = query("notebook-dialog-picture-load-failed")?.querySelector("button");
    await click(retry ?? null);
    expect(mocks.scoresheetReadPhotos).toHaveBeenCalledTimes(2);
    expect(query("notebook-dialog-picture-thumbnail")).not.toBeNull();
  });

  test("with the Coach off a stored picture still shows and can be removed, but no new one is taken", async () => {
    mocks.notebookUpdateEntry.mockResolvedValue(makeLesson({ pictureId: null }));
    await show({ entry: makeLesson() });
    expect(query("notebook-dialog-picture-thumbnail")).not.toBeNull();
    expect(query("notebook-dialog-picture-paste")).toBeNull();
    expect(query("notebook-dialog-picture-choose")).toBeNull();
    await pressPaste();
    expect(mocks.coachPastePicture).not.toHaveBeenCalled();
    await click(button("notebook-dialog-picture-remove"));
    await click(button("notebook-dialog-save"));
    expect(mocks.notebookUpdateEntry).toHaveBeenCalledWith(
      expect.objectContaining({ pictureId: null }),
      { kind: "loaded", updatedAt: 1000 },
    );
  });
});

describe("the side to move before a reading", () => {
  test("is enabled with a picture on an empty field, and the reading sends the side shown", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show();
    expect(sideRadio("black").disabled).toBe(true);
    await click(button("notebook-dialog-picture-paste"));
    expect(sideRadio("black").disabled).toBe(false);
    await click(sideRadio("black"));
    expect(sideRadio("black").checked).toBe(true);
    expect(positionField().value).toBe("");
    await click(button("notebook-dialog-picture-read"));
    expect(mocks.coachReadPosition.mock.calls[0][0]).toEqual(
      expect.objectContaining({ sideToMove: "black" }),
    );
  });

  test("follows a FEN's side, keeps the last choice when the field is cleared, and sends the FEN's side", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show({ positionFen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1" });
    await click(button("notebook-dialog-picture-paste"));
    await click(sideRadio("black"));
    expect(positionField().value).toBe("4k3/8/8/8/8/8/4P3/4K3 b - - 0 1");
    await typePosition("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
    await click(button("notebook-dialog-picture-read"));
    expect(mocks.coachReadPosition.mock.calls[0][0]).toEqual(
      expect.objectContaining({ sideToMove: "white" }),
    );
    await act(async () => pendingReads[0].resolve({ status: "noBoard" }));
    await act(async () => {});
    await typePosition("");
    expect(sideRadio("black").checked).toBe(true);
    await click(button("notebook-dialog-picture-read"));
    expect(mocks.coachReadPosition.mock.calls[1][0]).toEqual(
      expect.objectContaining({ sideToMove: "black" }),
    );
  });
});

describe("the side to move chosen while a reading runs", () => {
  const WHITE_ANSWER = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
  const BLACK_ANSWER = "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1";

  async function startReading(positionFen = "") {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show({ positionFen });
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
  }

  async function answer(fen: string) {
    await act(async () =>
      pendingReads[0].resolve({ status: "position", fen, orientation: "white" }),
    );
    await act(async () => {});
  }

  test("goes onto the answer", async () => {
    await startReading();
    await click(sideRadio("black"));
    await answer(WHITE_ANSWER);
    expect(positionField().value).toBe(BLACK_ANSWER);
    expect(sideRadio("black").checked).toBe(true);
  });

  test("goes onto the answer over a position in the field, and Undo is still offered", async () => {
    await startReading("4k3/8/8/8/8/8/8/4K3 b - - 0 1");
    await click(sideRadio("white"));
    await answer(BLACK_ANSWER);
    expect(positionField().value).toBe(WHITE_ANSWER);
    await click(query("notebook-dialog-picture-undo")?.querySelector("button") ?? null);
    // The field as the choice made during the reading had left it.
    expect(positionField().value).toBe("4k3/8/8/8/8/8/8/4K3 w - - 0 1");
  });

  test("a side chosen before the reading is only sent: the answer's side counts", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await click(sideRadio("black"));
    await click(button("notebook-dialog-picture-read"));
    expect(mocks.coachReadPosition.mock.calls[0][0]).toHaveProperty("sideToMove", "black");
    await answer(WHITE_ANSWER);
    expect(positionField().value).toBe(WHITE_ANSWER);
  });

  test("a field cleared meanwhile is no choice: the answer keeps the side that was sent", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await typePosition("4k3/8/8/8/8/8/8/4K3 b - - 0 1");
    await click(button("notebook-dialog-picture-read"));
    expect(mocks.coachReadPosition.mock.calls[0][0]).toHaveProperty("sideToMove", "black");
    await typePosition("");
    // The control falls back to White, which the player never chose.
    expect(sideRadio("white").checked).toBe(true);
    await answer(BLACK_ANSWER);
    expect(positionField().value).toBe(BLACK_ANSWER);
  });
});

describe("Set up position", () => {
  const setUpFen = () => query("mock-free-board-fen") as HTMLInputElement;
  async function editBoard(value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(setUpFen(), value);
      setUpFen().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  test("starts from the starting position with the chosen side, keeps the side on Empty board, and applies a legal position", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    await show();
    await click(button("notebook-dialog-picture-paste"));
    await click(sideRadio("black"));
    await click(button("notebook-dialog-set-up"));
    expect(setUpFen().value).toBe("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1");
    expect(query("notebook-setup-picture")?.getAttribute("src")).toBe(PICTURE);
    await click(button("notebook-setup-empty"));
    expect(setUpFen().value).toBe("8/8/8/8/8/8/8/8 b - - 0 1");
    expect(button("notebook-setup-apply")?.disabled).toBe(true);
    expect(query("notebook-setup-error")).not.toBeNull();

    await editBoard("4k3/8/8/8/8/8/4P3/4K3 b - - 0 1");
    await click(button("notebook-setup-flip"));
    expect(button("notebook-setup-apply")?.disabled).toBe(false);
    await click(button("notebook-setup-apply"));
    expect(positionField().value).toBe("4k3/8/8/8/8/8/4P3/4K3 b - - 0 1");
    expect(query("mock-mini-board")?.getAttribute("data-orientation")).toBe("black");
    expect(query("notebook-setup")).toBeNull();
  });

  test("is there without a picture, a connection or the Coach, and starts from the field's position", async () => {
    await show({ positionFen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1" });
    await click(button("notebook-dialog-set-up"));
    expect(setUpFen().value).toBe("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
    expect(query("notebook-setup-picture")).toBeNull();
    await click(button("notebook-setup-start"));
    expect(setUpFen().value).toBe("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
  });
});

describe("a new picture and the reading of the one before", () => {
  test("a new picture clears the last reading's failure, its no-board line and its Undo line", async () => {
    withConnection();
    store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
    await show({ positionFen: "4k3/8/8/8/8/8/8/4K3 w - - 0 1" });
    await click(button("notebook-dialog-picture-paste"));
    await click(button("notebook-dialog-picture-read"));
    await act(async () => pendingReads[0].resolve({ status: "noBoard" }));
    await act(async () => {});
    expect(query("notebook-dialog-picture-no-board")).not.toBeNull();
    await click(button("notebook-dialog-picture-choose"));
    expect(query("notebook-dialog-picture-no-board")).toBeNull();
    pendingReads.shift();
    await click(button("notebook-dialog-picture-read"));
    await act(async () => pendingReads[0].reject(new CoachCommandError("positionUnreadable")));
    await act(async () => {});
    expect(query("notebook-dialog-picture-read-error")).not.toBeNull();
    // Another picture (the first one again; choosing the shown picture changes nothing).
    await click(button("notebook-dialog-picture-paste"));
    expect(query("notebook-dialog-picture-read-error")).toBeNull();

    await click(button("notebook-dialog-picture-read"));
    await act(async () =>
      pendingReads[1].resolve({
        status: "position",
        fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
        orientation: "white",
      }),
    );
    await act(async () => {});
    expect(query("notebook-dialog-picture-undo")).not.toBeNull();
    await click(button("notebook-dialog-picture-choose"));
    expect(query("notebook-dialog-picture-undo")).toBeNull();
  });

  test("Ctrl/Cmd+V pastes nothing while the dialog saves or Set up position is open", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    await show();
    await click(button("notebook-dialog-set-up"));
    await pressPaste();
    expect(mocks.coachPastePicture).not.toHaveBeenCalled();
    const cancel = Array.from(
      document.querySelectorAll('[data-testid="notebook-setup"] button'),
    ).find((element) => element.textContent === "Common.Cancel");
    await click(cancel ?? null);
    await pressPaste();
    expect(mocks.coachPastePicture).toHaveBeenCalledTimes(1);

    await setTitle("From a book");
    mocks.scoresheetStorePhotos.mockReturnValueOnce(new Promise(() => {}));
    await click(button("notebook-dialog-save"));
    await pressPaste();
    expect(mocks.coachPastePicture).toHaveBeenCalledTimes(1);
  });
});

test("a reading that ends while Set up position is open leaves the edits there alone", async () => {
  withConnection();
  store.set(pictureNoticeAcceptedAtom, [CONNECTION.handle]);
  await show();
  await click(button("notebook-dialog-picture-paste"));
  await click(button("notebook-dialog-picture-read"));
  await click(button("notebook-dialog-set-up"));
  const setUpFen = () => query("mock-free-board-fen") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(setUpFen(), "4k3/8/8/8/8/8/8/4K3 w - - 0 1");
    setUpFen().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    pendingReads[0].resolve({
      status: "position",
      fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
      orientation: "black",
    }),
  );
  await act(async () => {});
  expect(positionField().value).toBe("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
  expect(setUpFen().value).toBe("4k3/8/8/8/8/8/8/4K3 w - - 0 1");
});

test("typing an illegal token into Line shows the line error, and a legal line clears it", async () => {
  const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  await show({ initialKind: "lesson", positionFen: startFen });
  const line = query("notebook-dialog-line") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(line, "e4 e5 Qxe4");
    line.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {});
  expect(document.body.textContent).toContain("Coach.Notebook.Validation.LineIllegalMove");
  await act(async () => {
    setter.call(line, "1. e4 e5");
    line.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {});
  expect(document.body.textContent).not.toContain("Coach.Notebook.Validation.LineIllegalMove");
});
