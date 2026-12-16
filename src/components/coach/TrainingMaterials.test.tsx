// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CoachChangeRecord, TrainingMaterial, TrainingMaterialListResult } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  notebookListMaterials: vi.fn(),
  notebookCreateMaterial: vi.fn(),
  notebookUpdateMaterial: vi.fn(),
  notebookSetMaterialStatus: vi.fn(),
  notebookUndoCoachTurn: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));
vi.mock("@/platform/tauri", () => ({ tauri: mocks }));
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

    // Folding keeps the cards, and what the player folded stays so over a reload.
    const node = fifth;
    await click(minds);
    expect(cards()).toHaveLength(0);
    await render(view(1), store);
    expect(toggle("Minds").getAttribute("aria-expanded")).toBe("false");
    await click(toggle("Minds"));
    expect(cards()[5]).toBe(node);
  });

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
