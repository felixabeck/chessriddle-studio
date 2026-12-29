// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  ChosenMaterialFile,
  CoachChangeRecord,
  MaterialFileInfo,
  TrainingMaterial,
  TrainingMaterialListResult,
} from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  notebookListMaterials: vi.fn(),
  notebookCreateMaterial: vi.fn(),
  notebookUpdateMaterial: vi.fn(),
  notebookSetMaterialStatus: vi.fn(),
  notebookUndoCoachTurn: vi.fn(),
  coachChooseMaterialFile: vi.fn(),
  coachAttachMaterialFile: vi.fn(),
  coachReadMaterialFile: vi.fn(),
  coachSaveMaterialText: vi.fn(),
  coachRemoveMaterialFile: vi.fn(),
  coachAttachChosenMaterialFile: vi.fn(),
  coachDiscardChosenMaterialFile: vi.fn(),
  notificationsShow: vi.fn(),
  notebookListCalendar: vi.fn(),
  coachUsable: true,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));
vi.mock("@/platform/tauri", () => ({ tauri: mocks }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notificationsShow } }));
vi.mock("@/state/coachAvailability", async (original) => {
  const { atom } = await import("jotai");
  return {
    ...(await original<typeof import("@/state/coachAvailability")>()),
    assistantAvailableAtom: atom(() => mocks.coachUsable),
  };
});
vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: vi.fn() }),
}));
// The undo of game comments reads the open databases through the tab commands, unused here.
vi.mock("@/utils/coach/lookupDatabases", () => ({ loadTurnDatabases: vi.fn() }));

const { TrainingMaterialsView } = await import("./TrainingMaterialsView");
const { TrainingTaskDialog } = await import("./TrainingTaskDialog");
const { TrainingSessionNoteDialog } = await import("./TrainingSessionNoteDialog");
const { CoachChangeList, CoachUndoAll } = await import("./CoachChangeLine");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
Element.prototype.scrollIntoView = vi.fn();

function material(id: string, overrides: Partial<TrainingMaterial> = {}): TrainingMaterial {
  return {
    id,
    title: id,
    kind: null,
    areaId: null,
    location: null,
    note: "",
    source: null,
    series: null,
    status: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

/** Pages as the store answers them. */
function serve(materials: TrainingMaterial[], more: Partial<TrainingMaterialListResult> = {}) {
  mocks.notebookListMaterials.mockImplementation(
    async ({ limit, offset }: { limit: number; offset: number }) => ({
      materials: materials.slice(offset, offset + limit),
      total: materials.length,
      kinds: [],
      areas: [],
      files: [],
      filesUnavailable: false,
      ...more,
    }),
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.coachUsable = true;
  mocks.coachDiscardChosenMaterialFile.mockResolvedValue(undefined);
  // The session dialog offers the chosen day's tasks (#21); none here.
  mocks.notebookListCalendar.mockResolvedValue({
    events: [],
    occurrences: [],
    tasks: [],
    trained: [],
    truncated: false,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

async function render(node: ReactNode, store = createStore()) {
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <Provider store={store}>{node}</Provider>
      </MantineProvider>,
    );
  });
  return store;
}

function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const view = (reloadKey = 0) => (
  <TrainingMaterialsView reloadKey={reloadKey} onStoreFatal={vi.fn()} />
);
const all = (testId: string) => [
  ...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];
const visible = (elements: HTMLElement[]) => elements.filter((el) => !el.closest("[hidden]"));
const cards = () => visible(all("training-material-card"));
const toggle = (name: string) =>
  all("training-material-group-toggle").find((el) => el.textContent?.startsWith(name))!;
const click = (element: Element) => act(async () => (element as HTMLElement).click());
const filterInput = (value: string) =>
  container.querySelector<HTMLInputElement>(
    `[data-testid="training-materials-filter"] input[value="${value}"]`,
  )!;

const MINDS = Array.from({ length: 18 }, (_, i) =>
  material(`minds-${i}`, {
    title: `In Grandmasters' Mind ${i}`,
    source: "ChessMood",
    series: "Minds",
    status: i < 2 ? "active" : i === 2 ? "completed" : "library",
    location: `https://example.com/minds/${i}`,
    note: `Progress of course ${i}`,
  }),
);
const ENDGAMES = Array.from({ length: 16 }, (_, i) =>
  material(`endgame-${i}`, { source: "ChessMood", series: "Endgames", status: "library" }),
);

describe("TrainingMaterialsView", () => {
  test("eighteen courses of one series fold into one row and open to cards with their own note, link, file and actions", async () => {
    serve([...MINDS, ...ENDGAMES, material("notes-1"), material("notes-2")], {
      files: [
        {
          materialId: "minds-5",
          name: "five.pdf",
          kind: "pdf",
          parts: 3,
          textBytes: 1,
          cut: false,
          unreadablePages: 0,
          pictures: 0,
          picturesMissing: false,
          addedAt: 100,
        },
      ],
    });
    const store = await render(view());
    await click(filterInput("all"));

    const minds = toggle("Minds");
    expect(minds.textContent).toBe(
      "Minds (18)Coach.Training.MaterialStatus.Active (2) · Coach.Training.MaterialStatus.Completed (1)",
    );
    expect(minds.getAttribute("aria-expanded")).toBe("false");
    expect(visible(all("training-material-group-toggle")).map((el) => el.textContent)).toEqual([
      expect.stringMatching(/^ChessMood \(34\)/),
      "Endgames (16)",
      expect.stringMatching(/^Minds \(18\)/),
      "Coach.Training.Materials.NotSorted (2)",
    ]);
    expect(cards()).toHaveLength(0);

    await click(minds);
    expect(cards()).toHaveLength(18);
    const fifth = cards()[5];
    expect(fifth.textContent).toContain("In Grandmasters' Mind 5");
    expect(fifth.textContent).toContain("Progress of course 5");
    expect(fifth.textContent).toContain('"name":"five.pdf"');
    expect(fifth.querySelector("a")?.getAttribute("href")).toBe("https://example.com/minds/5");
    expect(fifth.querySelector('[data-testid="training-material-edit"]')).not.toBeNull();
    expect(fifth.querySelector('[data-testid="training-material-delete"]')).not.toBeNull();
    // The headings above name source and series; the card does not repeat them.
    expect(fifth.textContent).not.toContain("ChessMood");

    // What the player folded stays so over a reload.
    await click(minds);
    expect(cards()).toHaveLength(0);
    await render(view(1), store);
    expect(toggle("Minds").getAttribute("aria-expanded")).toBe("false");
    await click(toggle("Minds"));
    expect(cards()[5].textContent).toContain("In Grandmasters' Mind 5");
  }, 15_000);

  test("a material alone in its series is a plain row that names its source and series", async () => {
    serve([material("alone", { source: "Quality Chess", series: "Tactics" })]);
    await render(view());
    expect(all("training-material-group")).toHaveLength(0);
    expect(cards()[0].textContent).toContain("Quality Chess");
    expect(cards()[0].textContent).toContain("Tactics");
  });

  test("opens on the active materials when there are any, and keeps the filter the player picks", async () => {
    serve([material("now", { status: "active" }), material("shelf", { status: "library" })]);
    const store = await render(view());
    const labels = [
      ...container.querySelectorAll('[data-testid="training-materials-filter"] label'),
    ].map((el) => el.textContent);
    expect(labels).toEqual([
      "Common.All (2)",
      "Coach.Training.MaterialStatus.Active (1)",
      "Coach.Training.MaterialStatus.Library (1)",
      "Coach.Training.MaterialStatus.Completed (0)",
    ]);
    expect(filterInput("active").checked).toBe(true);
    expect(cards()).toHaveLength(1);

    // Nothing active any more: the view's own choice follows, a choice of the player's stays.
    serve([material("shelf", { status: "library" })]);
    await render(view(1), store);
    expect(filterInput("all").checked).toBe(true);
    await click(filterInput("active"));
    expect(cards()).toHaveLength(0);
    expect(all("training-materials-filter-empty")).toHaveLength(1);
    await render(view(2), store);
    expect(filterInput("active").checked).toBe(true);
  });

  test("the dialog puts a new material in the library and edits source, series and status", async () => {
    serve([material("book", { source: "Quality Chess", series: "Tactics", status: "active" })]);
    mocks.notebookCreateMaterial.mockResolvedValue(material("new"));
    mocks.notebookUpdateMaterial.mockResolvedValue(material("book"));
    await render(view());
    const type = (testId: string, text: string) =>
      act(async () => {
        const input = document.querySelector<HTMLInputElement>(`input[data-testid="${testId}"]`)!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          text,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const save = () => click(all("training-material-save-button")[0]);

    const chooseStatus = async (name: string) => {
      const select = document.querySelector<HTMLInputElement>(
        'input[data-testid="training-material-status-input"]',
      )!;
      await click(select);
      const listbox = document.getElementById(select.getAttribute("aria-controls")!)!;
      await click(
        [...listbox.querySelectorAll('[role="option"]')].find(
          (el) => el.textContent === `Coach.Training.MaterialStatus.${name}`,
        )!,
      );
    };

    await click(all("training-materials-add-button")[0]);
    await type("training-material-title-input", "New course");
    await type("training-material-source-input", " ChessMood ");
    await save();
    expect(mocks.notebookCreateMaterial).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "New course",
        source: "ChessMood",
        series: null,
        status: "library",
      }),
    );

    await click(cards()[0].querySelector('[data-testid="training-material-edit"]')!);
    await type("training-material-series-input", "s".repeat(101));
    await save();
    expect(mocks.notebookUpdateMaterial).not.toHaveBeenCalled();
    expect(all("training-material-dialog")[0].textContent).toContain(
      'Coach.Training.Validation.KindTooLong:{"max":100}',
    );
    await type("training-material-series-input", "Strategy");
    await chooseStatus("Completed");
    await save();
    expect(mocks.notebookUpdateMaterial).toHaveBeenCalledWith(
      expect.objectContaining({ source: "Quality Chess", series: "Strategy", status: "completed" }),
      expect.anything(),
    );
  });
});

describe("file readings and the open reader belong to the list, not to a card (f-20261229-21)", () => {
  const NOTES: MaterialFileInfo = {
    materialId: "a",
    name: "notes.txt",
    kind: "text",
    parts: 1,
    textBytes: 6,
    cut: false,
    unreadablePages: 0,
    pictures: 0,
    picturesMissing: false,
    addedAt: 100,
  };
  const reading = () => all("training-material-file-reading");
  const signalOf = (call: number) =>
    (mocks.coachAttachMaterialFile.mock.calls[call][1] as { signal: AbortSignal }).signal;
  const editor = () =>
    document.querySelector<HTMLTextAreaElement>(
      'textarea[data-testid="training-material-file-editor"]',
    );

  test("a reading outlives a reload that moves the filter, and a click on another filter", async () => {
    mocks.coachAttachMaterialFile.mockReturnValue(held<MaterialFileInfo>().promise);
    serve([material("a"), material("b")]);
    const store = await render(view());
    await click(all("training-material-file-attach")[0]);
    serve([material("a"), material("b", { status: "active" })]);
    await render(view(1), store);
    expect(cards()).toHaveLength(1);
    expect(reading()).toHaveLength(0);
    await click(filterInput("completed"));
    await click(filterInput("all"));
    expect(signalOf(0).aborted).toBe(false);
    expect(reading()).toHaveLength(1);

    // Each material has a reading of its own.
    await click(all("training-material-file-attach")[0]);
    expect(mocks.coachAttachMaterialFile.mock.calls.map(([id]) => id).sort()).toEqual(["a", "b"]);
    expect(reading()).toHaveLength(2);
    await render(null, store);
    expect([signalOf(0).aborted, signalOf(1).aborted]).toEqual([true, true]);
  });

  test("the open text editor keeps its draft while its material moves into a group", async () => {
    mocks.coachReadMaterialFile.mockResolvedValue({
      info: NOTES,
      part: { text: "stored", lineContinues: false },
    });
    serve([material("a", { source: "ChessMood" }), material("b")], { files: [NOTES] });
    const store = await render(view());
    await click(all("training-material-file-open")[0]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        editor(),
        "typed",
      );
      editor()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    serve([material("a", { source: "ChessMood" }), material("b", { source: "ChessMood" })], {
      files: [NOTES],
    });
    await render(view(1), store);
    expect(all("training-material-group")).toHaveLength(1);
    expect(editor()?.value).toBe("typed");
    expect(mocks.coachReadMaterialFile).toHaveBeenCalledOnce();
  });

  test("a material that is gone loses its reading and its reader", async () => {
    mocks.coachAttachMaterialFile.mockReturnValue(held<MaterialFileInfo>().promise);
    mocks.coachReadMaterialFile.mockResolvedValue({
      info: NOTES,
      part: { text: "stored", lineContinues: false },
    });
    serve([material("a"), material("b"), material("c")], { files: [NOTES] });
    const store = await render(view());
    await click(all("training-material-file-attach")[0]);
    await click(all("training-material-file-open")[0]);
    expect(editor()).not.toBeNull();
    serve([material("c")]);
    await render(view(1), store);
    expect(signalOf(0).aborted).toBe(true);
    expect(editor()).toBeNull();
  });

  test("a save that fails after its material is gone leaves the next opened file alone", async () => {
    mocks.coachReadMaterialFile.mockResolvedValue({
      info: NOTES,
      part: { text: "stored", lineContinues: false },
    });
    const saving = held<MaterialFileInfo>();
    mocks.coachSaveMaterialText.mockReturnValueOnce(saving.promise);
    const other = { ...NOTES, materialId: "b" };
    serve([material("a"), material("b")], { files: [NOTES, other] });
    const store = await render(view());
    await click(all("training-material-file-open")[0]);
    await click(all("training-material-file-save")[0]);
    serve([material("b")], { files: [other] });
    await render(view(1), store);
    await click(all("training-material-file-open")[0]);
    const next = held<MaterialFileInfo>();
    mocks.coachSaveMaterialText.mockReturnValueOnce(next.promise);
    await click(all("training-material-file-save")[0]);
    await act(async () => saving.reject(new CoachCommandError("conflict")));
    // Neither the older save's refusal nor its end reaches the file that is being saved now.
    expect(all("training-material-file-conflict")).toHaveLength(0);
    expect(editor()!.disabled).toBe(true);
    expect(mocks.coachSaveMaterialText).toHaveBeenLastCalledWith("b", "stored", {
      kind: "loaded",
      updatedAt: 100,
    });
  });

  test("a removal that ends after its material moved into a group still reloads the list", async () => {
    const removing = held<null>();
    mocks.coachRemoveMaterialFile.mockReturnValue(removing.promise);
    serve([material("a", { source: "ChessMood" }), material("b")], { files: [NOTES] });
    const store = await render(view());
    await click(all("training-material-file-remove")[0]);
    await click(all("training-material-file-confirm-remove")[0]);
    serve([material("a", { source: "ChessMood" }), material("b", { source: "ChessMood" })]);
    await render(view(1), store);
    const lists = mocks.notebookListMaterials.mock.calls.length;
    await act(async () => removing.resolve(null));
    expect(mocks.notebookListMaterials.mock.calls.length).toBeGreaterThan(lists);
  });
});

describe("a file chosen while adding a material", () => {
  const FILE: ChosenMaterialFile = {
    name: "Schach-Training.docx",
    kind: "word",
    parts: 7,
    pictures: 164,
  };
  const title = () =>
    document.querySelector<HTMLInputElement>('input[data-testid="training-material-title-input"]')!;
  const setTitle = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        title(),
        text,
      );
      title().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const one = (testId: string) => all(testId)[0] as HTMLButtonElement | undefined;
  const cancelDialog = () =>
    click(
      // While a file is read, its own Cancel stands above the dialog's.
      [...document.querySelectorAll("button")].findLast(
        (el) => el.textContent === "Common.Cancel",
      )!,
    );
  /** The identifier the dialog gave its `n`-th choice. */
  const choiceOf = (n: number) => mocks.coachChooseMaterialFile.mock.calls[n][0] as string;
  const dropped = () => mocks.coachDiscardChosenMaterialFile.mock.calls.map(([choice]) => choice);
  async function openDialog() {
    serve([material("shelf")]);
    mocks.notebookCreateMaterial.mockImplementation(async (input: { title: string }) =>
      material("new", { title: input.title }),
    );
    await render(view());
    await click(one("training-materials-add-button")!);
  }

  test("fills an empty title and is attached to the saved material", async () => {
    mocks.coachChooseMaterialFile.mockResolvedValue(FILE);
    mocks.coachAttachChosenMaterialFile.mockResolvedValue({});
    await openDialog();
    await click(one("training-material-file-choose")!);
    expect(title().value).toBe("Schach-Training");
    expect(one("training-material-file-chosen")!.textContent).toBe(
      'Coach.Training.Materials.File.Summary:{"name":"Schach-Training.docx","count":7} · Coach.Training.Materials.File.Pictures:{"count":164}',
    );
    const lists = mocks.notebookListMaterials.mock.calls.length;
    await click(one("training-material-save-button")!);
    expect(mocks.notebookCreateMaterial).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Schach-Training" }),
    );
    expect(mocks.coachAttachChosenMaterialFile).toHaveBeenCalledExactlyOnceWith("new", choiceOf(0));
    expect(mocks.notebookCreateMaterial.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.coachAttachChosenMaterialFile.mock.invocationCallOrder[0],
    );
    expect(mocks.notebookListMaterials.mock.calls.length).toBeGreaterThan(lists);
    expect(mocks.notificationsShow).not.toHaveBeenCalled();
  });

  test("keeps a title the player typed, and a failed second choice keeps the first file", async () => {
    mocks.coachChooseMaterialFile.mockResolvedValueOnce(FILE);
    mocks.coachAttachChosenMaterialFile.mockResolvedValue({});
    await openDialog();
    await setTitle("Lessons");
    await click(one("training-material-file-choose")!);
    expect(title().value).toBe("Lessons");
    mocks.coachChooseMaterialFile.mockRejectedValueOnce(new CoachCommandError("materialEmpty"));
    await click(one("training-material-file-choose")!);
    expect(one("training-material-dialog")!.textContent).toContain("Schach-Training.docx");
    expect(one("training-material-dialog")!.textContent).toContain("MaterialEmpty");
    // A dismissed picker says nothing and clears the earlier reason.
    mocks.coachChooseMaterialFile.mockRejectedValueOnce(new CoachCommandError("cancelled"));
    await click(one("training-material-file-choose")!);
    expect(one("training-material-dialog")!.textContent).not.toContain("MaterialEmpty");
    await click(one("training-material-save-button")!);
    expect(mocks.coachAttachChosenMaterialFile).toHaveBeenCalledWith("new", choiceOf(0));
    expect(choiceOf(1)).not.toBe(choiceOf(0));
  });

  test("holds Save while the file is read, and Cancel ends the reading", async () => {
    const reading = held<ChosenMaterialFile>();
    mocks.coachChooseMaterialFile.mockReturnValue(reading.promise);
    await openDialog();
    await setTitle("Lessons");
    await click(one("training-material-file-choose")!);
    expect(one("training-material-save-button")!.disabled).toBe(true);
    await click(one("training-material-file-cancel")!);
    const { signal } = mocks.coachChooseMaterialFile.mock.calls[0][1] as { signal: AbortSignal };
    expect(signal.aborted).toBe(true);
    await act(async () => reading.reject(new CoachCommandError("cancelled")));
    expect(one("training-material-save-button")!.disabled).toBe(false);
    await click(one("training-material-save-button")!);
    expect(mocks.notebookCreateMaterial).toHaveBeenCalled();
    expect(mocks.coachAttachChosenMaterialFile).not.toHaveBeenCalled();
  });

  test("says why when the saved material stays without its file", async () => {
    mocks.coachChooseMaterialFile.mockResolvedValue(FILE);
    mocks.coachAttachChosenMaterialFile.mockRejectedValue(
      new CoachCommandError("materialStoreFull"),
    );
    await openDialog();
    await click(one("training-material-file-choose")!);
    const lists = mocks.notebookListMaterials.mock.calls.length;
    await click(one("training-material-save-button")!);
    expect(one("training-material-dialog")).toBeUndefined();
    expect(mocks.notebookListMaterials.mock.calls.length).toBeGreaterThan(lists);
    expect(mocks.notificationsShow).toHaveBeenCalledExactlyOnceWith({
      color: "danger",
      message: expect.stringMatching(/File\.NotAttached:.*Schach-Training.*MaterialStoreFull/),
    });
    expect(mocks.notebookCreateMaterial).toHaveBeenCalledOnce();

    // A cancelled attach (Studio is closing) says nothing.
    mocks.notificationsShow.mockClear();
    mocks.coachAttachChosenMaterialFile.mockRejectedValue(new CoachCommandError("cancelled"));
    await click(one("training-materials-add-button")!);
    await click(one("training-material-file-choose")!);
    await click(one("training-material-save-button")!);
    expect(one("training-material-dialog")).toBeUndefined();
    expect(mocks.notificationsShow).not.toHaveBeenCalled();
  });

  test("a new file replaces the old one only once it was read", async () => {
    mocks.coachChooseMaterialFile.mockResolvedValueOnce(FILE);
    await openDialog();
    await click(one("training-material-file-choose")!);
    const second = held<ChosenMaterialFile>();
    mocks.coachChooseMaterialFile.mockReturnValueOnce(second.promise);
    await click(one("training-material-file-choose")!);
    expect(dropped()).toEqual([]);
    expect(one("training-material-file-chosen")!.textContent).toContain("Schach-Training.docx");
    await act(async () => second.resolve({ ...FILE, name: "Other.pdf", pictures: 0 }));
    expect(dropped()).toEqual([choiceOf(0)]);
    expect(one("training-material-file-chosen")!.textContent).toContain("Other.pdf");
  });

  test("a second file that arrives after its cancel is dropped and the first stays", async () => {
    mocks.coachChooseMaterialFile.mockResolvedValueOnce(FILE);
    mocks.coachAttachChosenMaterialFile.mockResolvedValue({});
    await openDialog();
    await click(one("training-material-file-choose")!);
    const second = held<ChosenMaterialFile>();
    mocks.coachChooseMaterialFile.mockReturnValueOnce(second.promise);
    await click(one("training-material-file-choose")!);
    await click(one("training-material-file-cancel")!);
    await act(async () => second.resolve({ ...FILE, name: "Other.pdf" }));
    expect(dropped()).toEqual([choiceOf(1)]);
    expect(one("training-material-file-chosen")!.textContent).toContain("Schach-Training.docx");
    await click(one("training-material-save-button")!);
    expect(mocks.coachAttachChosenMaterialFile).toHaveBeenCalledWith("new", choiceOf(0));
  });

  test("removing the file or closing the dialog drops it, and the next dialog starts empty", async () => {
    mocks.coachChooseMaterialFile.mockResolvedValueOnce(FILE).mockResolvedValueOnce(FILE);
    await openDialog();
    await click(one("training-material-file-choose")!);
    await click(one("training-material-file-choice-remove")!);
    expect(one("training-material-file-chosen")).toBeUndefined();
    expect(dropped()).toEqual([choiceOf(0)]);
    await click(one("training-material-file-choose")!);
    mocks.coachChooseMaterialFile.mockRejectedValueOnce(new CoachCommandError("materialEmpty"));
    await click(one("training-material-file-choose")!);
    await cancelDialog();
    await click(one("training-material-discard-confirm")!);
    expect(dropped()).toEqual([choiceOf(0), choiceOf(2), choiceOf(1)]);
    await click(one("training-materials-add-button")!);
    expect(one("training-material-file-chosen")).toBeUndefined();
    expect(one("training-material-dialog")!.textContent).not.toContain("MaterialEmpty");
  });

  test("a reading that ends after the dialog was closed never touches the next dialog's file", async () => {
    const late = held<ChosenMaterialFile>();
    mocks.coachChooseMaterialFile.mockReturnValueOnce(late.promise);
    await openDialog();
    await click(one("training-material-file-choose")!);
    await cancelDialog();
    const { signal } = mocks.coachChooseMaterialFile.mock.calls[0][1] as { signal: AbortSignal };
    expect(signal.aborted).toBe(true);

    // The view left and came back: a new dialog with a file of its own.
    await render(null);
    await render(view());
    await click(one("training-materials-add-button")!);
    mocks.coachChooseMaterialFile.mockResolvedValueOnce({ ...FILE, name: "Own.docx" });
    await click(one("training-material-file-choose")!);
    await act(async () => late.resolve(FILE));
    expect(dropped()).toEqual([choiceOf(0)]);
    expect(one("training-material-file-chosen")!.textContent).toContain("Own.docx");
    expect(title().value).toBe("Own");
  });

  test("is not offered without the Coach, without the files' store, or while editing", async () => {
    mocks.coachUsable = false;
    await openDialog();
    expect(one("training-material-file-choice")).toBeUndefined();
    await cancelDialog();

    mocks.coachUsable = true;
    serve([material("shelf")], { filesUnavailable: true });
    await render(view(1), createStore());
    await click(one("training-materials-add-button")!);
    expect(one("training-material-file-choice")).toBeUndefined();
    await cancelDialog();

    serve([material("shelf")]);
    await render(view(2), createStore());
    await click(cards()[0].querySelector('[data-testid="training-material-edit"]')!);
    expect(one("training-material-file-choice")).toBeUndefined();
  });
});

describe("the material pickers", () => {
  const materials = [
    material("loose"),
    material("done", { status: "completed" }),
    material("course", { source: "ChessMood", series: "Minds", status: "library" }),
    material("now", { status: "active" }),
  ];
  const GROUPS = [
    "Coach.Training.MaterialStatus.Active",
    "ChessMood › Minds",
    "Coach.Training.Materials.NotSorted",
  ];

  test.each([
    [
      "task",
      "training-task-material-select",
      <TrainingTaskDialog
        key="task"
        target={{ mode: "create", day: "2026-12-16", title: "" }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onStoreFatal={vi.fn()}
      />,
    ],
    [
      "session",
      "training-session-material-select",
      <TrainingSessionNoteDialog
        key="session"
        opened
        mode="create"
        note={null}
        today="2026-12-16"
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    ],
  ])(
    "the %s dialog groups the materials, active first, and finds one by typing",
    async (_name, testId, dialog) => {
      serve(materials);
      await render(dialog);
      const input = document.querySelector<HTMLInputElement>(`input[data-testid="${testId}"]`)!;
      await click(input);
      const listbox = document.getElementById(input.getAttribute("aria-controls")!)!;
      const options = () =>
        [...listbox.querySelectorAll('[role="option"]')].map((el) => el.textContent);
      expect(options()).toEqual(["now", "course", "loose"]);
      expect(
        [...listbox.querySelectorAll('[role="group"]')].map((el) => el.firstChild?.textContent),
      ).toEqual(GROUPS);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          "cour",
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(options()).toEqual(["course"]);
    },
  );
});

describe("CoachChangeList", () => {
  const changes = (count: number): CoachChangeRecord[] =>
    Array.from({ length: count }, (_, i) => ({
      id: `c-${i}`,
      changedAt: 1,
      turnId: "turn",
      action: "changed",
      entryId: `m-${i}`,
      entryKind: "material",
      entryTitle: `Course ${i}`,
      entryDate: null,
      undone: false,
      canUndo: true,
    }));
  const answer = (count: number) => (
    <>
      <CoachChangeList changes={changes(count)} onOpen={vi.fn()} onUndone={vi.fn()} />
      <CoachUndoAll turnId="turn" changes={changes(count)} onUndone={vi.fn()} />
    </>
  );
  const lines = () => document.querySelectorAll('[data-testid^="coach-change-line-"]');

  test("shows up to eight changes and folds more behind their number, with Undo all in view", async () => {
    await render(answer(8));
    expect(lines()).toHaveLength(8);
    expect(all("coach-changes-toggle")).toHaveLength(0);

    await render(answer(99));
    expect(lines()).toHaveLength(0);
    expect(all("coach-changes-toggle")[0].textContent).toBe(
      'PersonalCoach.Changes.Show:{"number":99}',
    );
    expect(all("coach-changes-undo-all-button")).toHaveLength(1);
    await click(all("coach-changes-toggle")[0]);
    expect(lines()).toHaveLength(99);
  });
});
