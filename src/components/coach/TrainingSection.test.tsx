import { MantineProvider } from "@mantine/core";
import { createStore, Provider, useAtom } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  TrainingMaterial,
  TrainingMaterialListResult,
  TrainingPlan,
  TrainingPlanState,
} from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import type { CoachTrainingView } from "@/routes/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import {
  TRAINING_MAX_AREA_NAME_CHARS,
  TRAINING_MAX_MATERIAL_KIND_CHARS,
  TRAINING_MAX_MATERIAL_LOCATION_CHARS,
  TRAINING_MAX_MATERIAL_NOTE_BYTES,
  TRAINING_MAX_MATERIAL_TITLE_CHARS,
  TRAINING_MAX_MATERIALS,
  TRAINING_MAX_PLAN_GOAL_BYTES,
  TRAINING_MAX_PLAN_NOTE_BYTES,
  TRAINING_MAX_REVIEW_QUESTION_CHARS,
  TRAINING_MAX_WEEKLY_TARGET_MINUTES,
} from "@/utils/coach/training";
import { coachTrainingShowFinishedMaterialsAtom, coachTrainingViewAtom } from "./coachPageState";

const mocks = vi.hoisted(() => ({
  notificationsShow: vi.fn(),
  openExternalUrl: vi.fn(),
  notebookGetTrainingPlan: vi.fn(),
  notebookDismissTrainingSetup: vi.fn(),
  notebookSaveTrainingPlan: vi.fn(),
  notebookListMaterials: vi.fn(),
  notebookCreateMaterial: vi.fn(),
  notebookUpdateMaterial: vi.fn(),
  notebookSetMaterialFinished: vi.fn(),
  notebookDeleteMaterial: vi.fn(),
  notebookDamagedStatus: vi.fn(),
  notebookRestoreBackup: vi.fn(),
  notebookStartEmpty: vi.fn(),
}));

vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    openExternalUrl: mocks.openExternalUrl,
    notebookGetTrainingPlan: mocks.notebookGetTrainingPlan,
    notebookDismissTrainingSetup: mocks.notebookDismissTrainingSetup,
    notebookSaveTrainingPlan: mocks.notebookSaveTrainingPlan,
    notebookListMaterials: mocks.notebookListMaterials,
    notebookCreateMaterial: mocks.notebookCreateMaterial,
    notebookUpdateMaterial: mocks.notebookUpdateMaterial,
    notebookSetMaterialFinished: mocks.notebookSetMaterialFinished,
    notebookDeleteMaterial: mocks.notebookDeleteMaterial,
    notebookDamagedStatus: mocks.notebookDamagedStatus,
    notebookRestoreBackup: mocks.notebookRestoreBackup,
    notebookStartEmpty: mocks.notebookStartEmpty,
  },
}));

const { TrainingSection } = await import("./TrainingSection");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function makePlan(overrides: Partial<TrainingPlan> = {}): TrainingPlan {
  return {
    goal: "Reach 1800",
    note: "Rest on Sundays",
    firstWeekday: 1,
    areas: [
      { id: "area-1", name: "Tactics", weeklyTargetMinutes: 90, sortOrder: 0 },
      { id: "area-2", name: "Endgames", weeklyTargetMinutes: null, sortOrder: 1 },
    ],
    weeklyQuestions: [{ id: "wq-1", text: "What went well?", sortOrder: 0 }],
    monthlyQuestions: [{ id: "mq-1", text: "What improved?", sortOrder: 0 }],
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeMaterial(overrides: Partial<TrainingMaterial> = {}): TrainingMaterial {
  return {
    id: "mat-1",
    title: "Woodpecker Method",
    kind: "Book",
    areaId: "area-1",
    location: "https://example.com/woodpecker",
    note: "Cycle 1",
    finished: false,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeMaterialsResult(
  overrides: Partial<TrainingMaterialListResult> = {},
): TrainingMaterialListResult {
  return {
    materials: [],
    total: 0,
    kinds: [],
    areas: [],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function TrainingHarness() {
  const [view, setView] = useAtom(coachTrainingViewAtom);
  return <TrainingSection activeView={view} onViewChange={setView} />;
}

describe("TrainingSection", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    installMatchMediaStub();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    vi.clearAllMocks();
    mocks.notebookGetTrainingPlan.mockResolvedValue({
      plan: null,
      setupDismissed: false,
    } satisfies TrainingPlanState);
    mocks.notebookDismissTrainingSetup.mockResolvedValue(null);
    mocks.notebookSaveTrainingPlan.mockResolvedValue(makePlan());
    mocks.notebookListMaterials.mockResolvedValue(makeMaterialsResult());
    mocks.notebookCreateMaterial.mockResolvedValue(makeMaterial());
    mocks.notebookUpdateMaterial.mockResolvedValue(makeMaterial());
    mocks.notebookSetMaterialFinished.mockResolvedValue(makeMaterial({ finished: true }));
    mocks.notebookDeleteMaterial.mockResolvedValue(null);
    mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
    mocks.notebookRestoreBackup.mockResolvedValue(null);
    mocks.notebookStartEmpty.mockResolvedValue(null);
    mocks.openExternalUrl.mockResolvedValue(null);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    document.body.innerHTML = "";
  });

  let mountKey = 0;
  async function renderTraining(initialView: CoachTrainingView = "plan") {
    const store = createStore();
    store.set(coachTrainingViewAtom, initialView);
    store.set(coachTrainingShowFinishedMaterialsAtom, false);
    const key = ++mountKey;
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <TrainingHarness key={key} />
          </Provider>
        </MantineProvider>,
      );
    });
    return store;
  }

  test("setup offers three answers; Not now dismisses and Start a plan reopens setup; failed Not now keeps question", async () => {
    mocks.notebookDismissTrainingSetup.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await renderTraining();

    expect(container.querySelector('[data-testid="training-setup-card"]')).not.toBeNull();
    const notNow = container.querySelector(
      '[data-testid="training-setup-not-now"]',
    ) as HTMLButtonElement;
    expect(notNow).not.toBeNull();

    // Failed "Not now" keeps the setup question and shows a notice.
    await act(async () => {
      notNow.click();
    });
    expect(container.querySelector('[data-testid="training-setup-card"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="training-setup-dismiss-error"]')).not.toBeNull();

    // Succeeding "Not now" moves to the views with quiet "Start a plan".
    mocks.notebookDismissTrainingSetup.mockResolvedValueOnce(null);
    await act(async () => {
      notNow.click();
    });
    expect(container.querySelector('[data-testid="training-plan-empty"]')).not.toBeNull();
    const startBtn = container.querySelector(
      '[data-testid="training-plan-start-button"]',
    ) as HTMLButtonElement;
    expect(startBtn).not.toBeNull();

    // Clicking "Start a plan" reopens the setup question.
    await act(async () => {
      startBtn.click();
    });
    expect(container.querySelector('[data-testid="training-setup-card"]')).not.toBeNull();
  });

  test("suggestion is editable, marked as a suggestion, and not stored before saving", async () => {
    await renderTraining();

    const suggestBtn = container.querySelector(
      '[data-testid="training-setup-suggest"]',
    ) as HTMLButtonElement;
    await act(async () => {
      suggestBtn.click();
    });

    const hoursInput = container.querySelector(
      '[data-testid="training-setup-hours-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(hoursInput, "5");
    });

    const buildBtn = container.querySelector(
      '[data-testid="training-setup-build-suggestion"]',
    ) as HTMLButtonElement;
    await act(async () => {
      buildBtn.click();
    });

    // Suggestion dialog opened with banner, 4 areas, 3+3 questions; nothing saved yet!
    expect(
      document.querySelector('[data-testid="training-plan-suggestion-banner"]'),
    ).not.toBeNull();
    expect(mocks.notebookSaveTrainingPlan).not.toHaveBeenCalled();

    const areaNames = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-name"]',
    );
    expect(areaNames).toHaveLength(4);

    // Edit first area before saving.
    await act(async () => {
      setInputValue(areaNames[0], "Classical games");
    });

    const saveBtn = document.querySelector(
      '[data-testid="training-plan-save-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });

    expect(mocks.notebookSaveTrainingPlan).toHaveBeenCalledTimes(1);
    const sent = mocks.notebookSaveTrainingPlan.mock.calls[0][0];
    expect(sent.areas[0].name).toBe("Classical games");
    expect(sent.areas.map((a: { weeklyTargetMinutes: number }) => a.weeklyTargetMinutes)).toEqual([
      90, 90, 60, 60,
    ]);
    expect(sent.weeklyQuestions).toHaveLength(3);
    expect(sent.monthlyQuestions).toHaveLength(3);
  });

  test("plan editor validates duplicate area names, edits two empty questions apart, and shows native invalidInput at top keeping text", async () => {
    await renderTraining();

    const ownBtn = container.querySelector(
      '[data-testid="training-setup-own"]',
    ) as HTMLButtonElement;
    await act(async () => {
      ownBtn.click();
    });

    // Add two empty weekly question rows and edit them independently (keyed apart from text).
    const addWeeklyQ = document.querySelector(
      '[data-testid="training-plan-add-weekly-question"]',
    ) as HTMLButtonElement;
    await act(async () => {
      addWeeklyQ.click();
      addWeeklyQ.click();
    });
    const wqInputs = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-weekly-question-input"]',
    );
    expect(wqInputs).toHaveLength(2);
    await act(async () => {
      setInputValue(wqInputs[0], "First question");
      setInputValue(wqInputs[1], "Second question");
    });
    expect(wqInputs[0].value).toBe("First question");
    expect(wqInputs[1].value).toBe("Second question");

    // Add two areas with duplicate names (case-insensitive) -> client refusal beside field.
    const addArea = document.querySelector(
      '[data-testid="training-plan-add-area"]',
    ) as HTMLButtonElement;
    await act(async () => {
      addArea.click();
      addArea.click();
    });
    const areaNames = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-name"]',
    );
    await act(async () => {
      setInputValue(areaNames[0], "Tactics");
      setInputValue(areaNames[1], "tactics");
    });

    const saveBtn = document.querySelector(
      '[data-testid="training-plan-save-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookSaveTrainingPlan).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Coach.Training.Validation.AreaNameDuplicate");

    // Fix duplicate, then reject save with native invalidInput -> top-of-dialog error, text kept.
    await act(async () => {
      setInputValue(areaNames[1], "Endgames");
    });
    mocks.notebookSaveTrainingPlan.mockRejectedValueOnce(new NotebookCommandError("invalidInput"));
    await act(async () => {
      saveBtn.click();
    });

    const topErr = document.querySelector('[data-testid="training-plan-dialog-error"]');
    expect(topErr).not.toBeNull();
    expect(topErr?.textContent).toContain("Coach.Training.Error.InvalidInput");
    expect(
      document.querySelectorAll('[data-testid="training-plan-dialog"] [data-error="true"]'),
    ).toHaveLength(0);
    expect(areaNames[0].value).toBe("Tactics");
    expect(areaNames[1].value).toBe("Endgames");
  });

  test("editing an existing plan hydrates fields and preserves area ids across rename, swap, add, and remove", async () => {
    const existing = makePlan({
      goal: "Reach 1900",
      note: "Rest on Friday",
      firstWeekday: 7,
      areas: [
        { id: "area-1", name: "Tactics", weeklyTargetMinutes: 90, sortOrder: 0 },
        { id: "area-2", name: "Endgames", weeklyTargetMinutes: 60, sortOrder: 1 },
        { id: "area-3", name: "Openings", weeklyTargetMinutes: null, sortOrder: 2 },
      ],
      weeklyQuestions: [{ id: "wq-1", text: "What went well?", sortOrder: 0 }],
      monthlyQuestions: [{ id: "mq-1", text: "What improved?", sortOrder: 0 }],
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: existing, setupDismissed: false });

    await renderTraining("plan");

    const editBtn = container.querySelector(
      '[data-testid="training-plan-edit-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      editBtn.click();
    });

    const goalInput = document.querySelector(
      '[data-testid="training-plan-goal-input"]',
    ) as HTMLTextAreaElement;
    const noteInput = document.querySelector(
      '[data-testid="training-plan-note-input"]',
    ) as HTMLTextAreaElement;
    expect(goalInput.value).toBe("Reach 1900");
    expect(noteInput.value).toBe("Rest on Friday");

    const areaRows = () =>
      document.querySelectorAll<HTMLDivElement>('[data-testid="training-plan-area-row"]');
    expect(areaRows()).toHaveLength(3);

    // Rename area-1 ("Tactics") to area-2's former name ("Endgames"), rename area-2 to "Tactics",
    // swap their order (move area-2 up), remove area-3, and add a new area.
    const initialNames = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-name"]',
    );
    await act(async () => {
      setInputValue(initialNames[0], "Endgames");
      setInputValue(initialNames[1], "Tactics");
    });

    // Move row 1 (area-2, now "Tactics") up to index 0.
    const moveUpRow1 = areaRows()[1].querySelector(
      'button[aria-label="Coach.Training.Action.MoveUp"]',
    ) as HTMLButtonElement;
    await act(async () => {
      moveUpRow1.click();
    });

    // Remove row 2 (area-3, "Openings").
    const removeRow2 = areaRows()[2].querySelector(
      'button[aria-label="Coach.Training.Action.RemoveArea"]',
    ) as HTMLButtonElement;
    await act(async () => {
      removeRow2.click();
    });

    // Add a new area row.
    const addArea = document.querySelector(
      '[data-testid="training-plan-add-area"]',
    ) as HTMLButtonElement;
    await act(async () => {
      addArea.click();
    });
    const updatedNames = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-name"]',
    );
    expect(updatedNames).toHaveLength(3);
    await act(async () => {
      setInputValue(updatedNames[2], "Strategy");
    });

    const saveBtn = document.querySelector(
      '[data-testid="training-plan-save-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });

    expect(mocks.notebookSaveTrainingPlan).toHaveBeenCalledTimes(1);
    const payload = mocks.notebookSaveTrainingPlan.mock.calls[0][0];
    expect(payload.firstWeekday).toBe(7);
    expect(payload.areas).toEqual([
      { id: "area-2", name: "Tactics", weeklyTargetMinutes: 60 },
      { id: "area-1", name: "Endgames", weeklyTargetMinutes: 90 },
      { id: null, name: "Strategy", weeklyTargetMinutes: null },
    ]);
  });

  test("plan editor shows every renderer field refusal beside its field without sending", async () => {
    await renderTraining();
    await act(async () => {
      (container.querySelector('[data-testid="training-setup-own"]') as HTMLButtonElement).click();
    });

    const goalInput = document.querySelector(
      '[data-testid="training-plan-goal-input"]',
    ) as HTMLTextAreaElement;
    const noteInput = document.querySelector(
      '[data-testid="training-plan-note-input"]',
    ) as HTMLTextAreaElement;
    const addArea = document.querySelector(
      '[data-testid="training-plan-add-area"]',
    ) as HTMLButtonElement;
    const addWq = document.querySelector(
      '[data-testid="training-plan-add-weekly-question"]',
    ) as HTMLButtonElement;
    const saveBtn = document.querySelector(
      '[data-testid="training-plan-save-button"]',
    ) as HTMLButtonElement;

    await act(async () => {
      addArea.click();
      addArea.click();
      addWq.click();
      addWq.click();
    });

    const areaNames = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-name"]',
    );
    const areaTargets = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-area-target"]',
    );
    const wqInputs = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="training-plan-weekly-question-input"]',
    );

    await act(async () => {
      setInputValue(goalInput, "g".repeat(TRAINING_MAX_PLAN_GOAL_BYTES + 1));
      setInputValue(noteInput, "n".repeat(TRAINING_MAX_PLAN_NOTE_BYTES + 1));
      setInputValue(areaNames[0], "   ");
      setInputValue(areaTargets[0], "abc");
      setInputValue(areaNames[1], "x".repeat(TRAINING_MAX_AREA_NAME_CHARS + 1));
      setInputValue(areaTargets[1], String(TRAINING_MAX_WEEKLY_TARGET_MINUTES + 1));
      setInputValue(wqInputs[0], "   ");
      setInputValue(wqInputs[1], "q".repeat(TRAINING_MAX_REVIEW_QUESTION_CHARS + 1));
    });

    await act(async () => {
      saveBtn.click();
    });

    expect(mocks.notebookSaveTrainingPlan).not.toHaveBeenCalled();
    const dialogText = document.querySelector('[data-testid="training-plan-dialog"]')?.textContent;
    expect(dialogText).toContain("Coach.Training.Validation.GoalTooLarge");
    expect(dialogText).toContain("Coach.Training.Validation.NoteTooLarge");
    expect(dialogText).toContain("Coach.Training.Validation.AreaNameRequired");
    expect(dialogText).toContain("Coach.Training.Validation.AreaNameTooLong");
    expect(dialogText).toContain("Coach.Training.Validation.TargetInvalid");
    expect(dialogText).toContain("Coach.Training.Validation.TargetOutOfRange");
    expect(dialogText).toContain("Coach.Training.Validation.QuestionRequired");
    expect(dialogText).toContain("Coach.Training.Validation.QuestionTooLong");
  });

  test("materials view renders valid http(s) location as link and plain/userinfo location as text, supports finish switch and delete confirmation", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({
      plan: makePlan(),
      setupDismissed: false,
    });
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({
        materials: [
          makeMaterial({
            id: "m-link",
            title: "Online Course",
            location: "https://example.com/course",
          }),
          makeMaterial({
            id: "m-plain",
            title: "Paper Book",
            location: "Shelf 3",
          }),
          makeMaterial({
            id: "m-userinfo",
            title: "Userinfo URL",
            location: "https://user:pass@example.com/private",
          }),
        ],
        total: 3,
        kinds: ["Book"],
        areas: makePlan().areas,
      }),
    );

    await renderTraining("materials");

    const links = container.querySelectorAll('[data-testid="training-material-link"]');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("https://example.com/course");

    const plainLocations = container.querySelectorAll(
      '[data-testid="training-material-location-text"]',
    );
    expect(plainLocations).toHaveLength(2);
    expect(plainLocations[0].textContent).toBe("Shelf 3");
    expect(plainLocations[1].textContent).toBe("https://user:pass@example.com/private");

    // Toggle "Show finished" switch triggers reload with includeFinished: true.
    const showFinished = container.querySelector(
      '[data-testid="training-materials-show-finished"]',
    ) as HTMLInputElement;
    await act(async () => {
      showFinished.click();
    });
    expect(mocks.notebookListMaterials).toHaveBeenLastCalledWith({
      includeFinished: true,
      limit: 100,
      offset: 0,
    });

    // Delete asks once via confirmation modal.
    const deleteBtn = container.querySelector(
      '[data-testid="training-material-delete"]',
    ) as HTMLButtonElement;
    await act(async () => {
      deleteBtn.click();
    });
    expect(mocks.notebookDeleteMaterial).not.toHaveBeenCalled();
    expect(
      document.querySelector('[data-testid="training-material-delete-dialog"]'),
    ).not.toBeNull();

    const confirmDelete = document.querySelector(
      '[data-testid="training-material-confirm-delete"]',
    ) as HTMLButtonElement;
    await act(async () => {
      confirmDelete.click();
    });
    expect(mocks.notebookDeleteMaterial).toHaveBeenCalledWith("m-link");
  });

  test("material dialog shows native invalidInput, full (500 limit), and notFound at top keeping text", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({
      plan: makePlan(),
      setupDismissed: false,
    });
    mocks.notebookListMaterials.mockResolvedValue(makeMaterialsResult());

    await renderTraining("materials");

    const addBtn = container.querySelector(
      '[data-testid="training-materials-add-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      addBtn.click();
    });

    const titleInput = document.querySelector(
      '[data-testid="training-material-title-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(titleInput, "Dvoretsky Endgame Manual");
    });
    const saveBtn = document.querySelector(
      '[data-testid="training-material-save-button"]',
    ) as HTMLButtonElement;

    for (const [code, expectedText] of [
      ["invalidInput", "Coach.Training.Error.InvalidInput"],
      [
        "full",
        `Coach.Training.Error.MaterialsFull:${JSON.stringify({ max: TRAINING_MAX_MATERIALS })}`,
      ],
      ["notFound", "Coach.Training.Error.NotFound"],
    ] as const) {
      mocks.notebookCreateMaterial.mockRejectedValueOnce(new NotebookCommandError(code));
      await act(async () => {
        saveBtn.click();
      });
      const topErr = document.querySelector('[data-testid="training-material-dialog-error"]');
      expect(topErr?.textContent).toContain(expectedText);
      expect(titleInput.value).toBe("Dvoretsky Endgame Manual");
    }
  });

  test("failed loads show retry in Plan and Materials views, and older list answers are ignored", async () => {
    // Plan view failed load + retry
    mocks.notebookGetTrainingPlan.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await renderTraining("plan");
    expect(container.querySelector('[data-testid="training-plan-error"]')).not.toBeNull();

    mocks.notebookGetTrainingPlan.mockResolvedValueOnce({
      plan: makePlan(),
      setupDismissed: false,
    });
    const retryPlan = container.querySelector(
      '[data-testid="training-plan-retry"]',
    ) as HTMLButtonElement;
    await act(async () => {
      retryPlan.click();
    });
    expect(container.querySelector('[data-testid="training-plan-card"]')).not.toBeNull();

    // Materials view: failed load + retry, then stale response ignored.
    const firstReq = deferred<TrainingMaterialListResult>();
    const secondReq = deferred<TrainingMaterialListResult>();
    mocks.notebookListMaterials.mockRejectedValueOnce(new NotebookCommandError("storage"));

    const materialsTab = container.querySelector(
      '[data-testid="training-tab-materials"]',
    ) as HTMLButtonElement;
    await act(async () => {
      materialsTab.click();
    });
    expect(container.querySelector('[data-testid="training-materials-error"]')).not.toBeNull();

    mocks.notebookListMaterials
      .mockReturnValueOnce(firstReq.promise)
      .mockReturnValueOnce(secondReq.promise);
    const retryMat = container.querySelector(
      '[data-testid="training-materials-retry"]',
    ) as HTMLButtonElement;
    await act(async () => {
      retryMat.click();
    });
    // Trigger a newer request by toggling Show finished before firstReq settles.
    const showFinished = container.querySelector(
      '[data-testid="training-materials-show-finished"]',
    ) as HTMLInputElement;
    await act(async () => {
      showFinished.click();
    });

    await act(async () => {
      secondReq.resolve(
        makeMaterialsResult({
          materials: [makeMaterial({ id: "newer", title: "Newer Answer" })],
          total: 1,
        }),
      );
      await secondReq.promise;
    });
    await act(async () => {
      firstReq.resolve(
        makeMaterialsResult({
          materials: [makeMaterial({ id: "stale", title: "Stale Answer" })],
          total: 1,
        }),
      );
      await firstReq.promise;
    });

    expect(container.textContent).toContain("Newer Answer");
    expect(container.textContent).not.toContain("Stale Answer");
  });

  test.each([
    ["unavailable", "notebook-store-unavailable"],
    ["damaged", "notebook-store-damaged"],
    ["tooNew", "notebook-store-too-new"],
  ] as const)("renders fatal store state %s", async (code, testId) => {
    mocks.notebookGetTrainingPlan.mockRejectedValueOnce(new NotebookCommandError(code));
    await renderTraining("plan");
    expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
  });

  test("material edit mode hydrates fields, updates via notebookUpdateMaterial, and keeps text with no field error on native invalidInput", async () => {
    const existing = makeMaterial({
      id: "mat-edit-1",
      title: "Original Book",
      kind: "Book",
      areaId: "area-1",
      location: "Shelf 1",
      note: "Chapter 1",
    });
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListMaterials.mockResolvedValue(
      makeMaterialsResult({
        materials: [existing],
        total: 1,
        kinds: ["Book"],
        areas: makePlan().areas,
      }),
    );

    await renderTraining("materials");

    await act(async () => {
      (
        container.querySelector('[data-testid="training-material-edit"]') as HTMLButtonElement
      ).click();
    });

    const titleInput = document.querySelector(
      '[data-testid="training-material-title-input"]',
    ) as HTMLInputElement;
    const kindInput = document.querySelector(
      '[data-testid="training-material-kind-input"]',
    ) as HTMLInputElement;
    const locationInput = document.querySelector(
      '[data-testid="training-material-location-input"]',
    ) as HTMLInputElement;
    const noteInput = document.querySelector(
      '[data-testid="training-material-note-input"]',
    ) as HTMLTextAreaElement;
    expect(titleInput.value).toBe("Original Book");
    expect(kindInput.value).toBe("Book");
    expect(locationInput.value).toBe("Shelf 1");
    expect(noteInput.value).toBe("Chapter 1");

    await act(async () => {
      setInputValue(titleInput, "Revised Book");
    });

    // Native invalidInput on update shows top-of-dialog message, no field error, keeps text.
    mocks.notebookUpdateMaterial.mockRejectedValueOnce(new NotebookCommandError("invalidInput"));
    const saveBtn = document.querySelector(
      '[data-testid="training-material-save-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });

    expect(mocks.notebookCreateMaterial).not.toHaveBeenCalled();
    expect(mocks.notebookUpdateMaterial).toHaveBeenCalledTimes(1);
    const topErr = document.querySelector('[data-testid="training-material-dialog-error"]');
    expect(topErr?.textContent).toContain("Coach.Training.Error.InvalidInput");
    expect(
      document.querySelectorAll('[data-testid="training-material-dialog"] [data-error="true"]'),
    ).toHaveLength(0);
    expect(titleInput.value).toBe("Revised Book");

    // Subsequent save succeeds via notebookUpdateMaterial.
    mocks.notebookUpdateMaterial.mockResolvedValueOnce(
      makeMaterial({ ...existing, title: "Revised Book" }),
    );
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookUpdateMaterial).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "mat-edit-1", title: "Revised Book" }),
    );
  });

  test("material dialog shows every renderer field refusal beside its field without sending", async () => {
    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListMaterials.mockResolvedValue(makeMaterialsResult());
    await renderTraining("materials");

    await act(async () => {
      (
        container.querySelector(
          '[data-testid="training-materials-add-button"]',
        ) as HTMLButtonElement
      ).click();
    });

    const titleInput = document.querySelector(
      '[data-testid="training-material-title-input"]',
    ) as HTMLInputElement;
    const kindInput = document.querySelector(
      '[data-testid="training-material-kind-input"]',
    ) as HTMLInputElement;
    const locationInput = document.querySelector(
      '[data-testid="training-material-location-input"]',
    ) as HTMLInputElement;
    const noteInput = document.querySelector(
      '[data-testid="training-material-note-input"]',
    ) as HTMLTextAreaElement;
    const saveBtn = document.querySelector(
      '[data-testid="training-material-save-button"]',
    ) as HTMLButtonElement;

    await act(async () => {
      setInputValue(titleInput, "   ");
      setInputValue(kindInput, "k".repeat(TRAINING_MAX_MATERIAL_KIND_CHARS + 1));
      setInputValue(locationInput, "l".repeat(TRAINING_MAX_MATERIAL_LOCATION_CHARS + 1));
      setInputValue(noteInput, "n".repeat(TRAINING_MAX_MATERIAL_NOTE_BYTES + 1));
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookCreateMaterial).not.toHaveBeenCalled();
    let dialogText = document.querySelector(
      '[data-testid="training-material-dialog"]',
    )?.textContent;
    expect(dialogText).toContain("Coach.Notebook.Validation.TitleRequired");
    expect(dialogText).toContain("Coach.Training.Validation.KindTooLong");
    expect(dialogText).toContain("Coach.Training.Validation.LocationTooLong");
    expect(dialogText).toContain("Coach.Training.Validation.MaterialNoteTooLarge");

    await act(async () => {
      setInputValue(titleInput, "t".repeat(TRAINING_MAX_MATERIAL_TITLE_CHARS + 1));
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookCreateMaterial).not.toHaveBeenCalled();
    dialogText = document.querySelector('[data-testid="training-material-dialog"]')?.textContent;
    expect(dialogText).toContain("Coach.Notebook.Validation.TitleTooLong");
  });

  test("materials finish/reopen toggle reloads and failed finish or delete shows notification", async () => {
    const activeMat = makeMaterial({ id: "m-1", title: "Active Book", finished: false });
    const finishedMat = makeMaterial({ id: "m-2", title: "Done Book", finished: true });
    const nowFinishedMat = makeMaterial({ ...activeMat, finished: true });
    const reopenedMat = makeMaterial({ ...finishedMat, finished: false });

    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });
    mocks.notebookListMaterials
      .mockResolvedValueOnce(makeMaterialsResult({ materials: [activeMat, finishedMat], total: 2 }))
      .mockResolvedValueOnce(
        makeMaterialsResult({ materials: [nowFinishedMat, finishedMat], total: 2 }),
      )
      .mockResolvedValueOnce(
        makeMaterialsResult({ materials: [nowFinishedMat, reopenedMat], total: 2 }),
      );
    await renderTraining("materials");
    expect(mocks.notebookListMaterials).toHaveBeenCalledTimes(1);

    const cards = () =>
      container.querySelectorAll<HTMLElement>('[data-testid="training-material-card"]');
    const toggleBtns = () =>
      container.querySelectorAll<HTMLButtonElement>(
        '[data-testid="training-material-toggle-finished"]',
      );

    expect(cards()[0].textContent).not.toContain("Coach.Training.Materials.FinishedBadge");
    expect(cards()[1].textContent).toContain("Coach.Training.Materials.FinishedBadge");

    // Finish activeMat -> sends true, reloads list, and renders the updated finished state.
    await act(async () => {
      toggleBtns()[0].click();
    });
    expect(mocks.notebookSetMaterialFinished).toHaveBeenCalledWith("m-1", true);
    expect(mocks.notebookListMaterials).toHaveBeenCalledTimes(2);
    expect(cards()[0].textContent).toContain("Coach.Training.Materials.FinishedBadge");
    expect(cards()[1].textContent).toContain("Coach.Training.Materials.FinishedBadge");

    // Reopen finishedMat -> sends false, reloads list, and renders the reopened state.
    await act(async () => {
      toggleBtns()[1].click();
    });
    expect(mocks.notebookSetMaterialFinished).toHaveBeenCalledWith("m-2", false);
    expect(mocks.notebookListMaterials).toHaveBeenCalledTimes(3);
    expect(cards()[0].textContent).toContain("Coach.Training.Materials.FinishedBadge");
    expect(cards()[1].textContent).not.toContain("Coach.Training.Materials.FinishedBadge");

    // Failed finish shows notification.
    mocks.notebookSetMaterialFinished.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      toggleBtns()[0].click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger", message: "Coach.Notebook.Error.Storage" }),
    );

    // Failed delete shows notification.
    mocks.notebookDeleteMaterial.mockRejectedValueOnce(new NotebookCommandError("notFound"));
    await act(async () => {
      (
        container.querySelector('[data-testid="training-material-delete"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        document.querySelector(
          '[data-testid="training-material-confirm-delete"]',
        ) as HTMLButtonElement
      ).click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger", message: "Coach.Training.Error.NotFound" }),
    );
  });

  test("materials paging/filter race: toggling clears stale list, failed reload hides finished items, and Load more never mixes queries", async () => {
    const finishedItem = makeMaterial({ id: "m-fin", title: "Finished Book", finished: true });
    const activePage0 = makeMaterial({ id: "m-act-1", title: "Active One", finished: false });
    const activePage1 = makeMaterial({ id: "m-act-2", title: "Active Two", finished: false });
    const allPage0 = makeMaterial({ id: "m-all-1", title: "All One", finished: false });

    mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });

    // Start with Show finished checked and 1 finished item loaded, then uncheck with a failing reload.
    mocks.notebookListMaterials.mockResolvedValueOnce(
      makeMaterialsResult({ materials: [finishedItem], total: 1 }),
    );
    const store = createStore();
    store.set(coachTrainingViewAtom, "materials");
    store.set(coachTrainingShowFinishedMaterialsAtom, true);
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <TrainingHarness />
          </Provider>
        </MantineProvider>,
      );
    });
    expect(container.textContent).toContain("Finished Book");

    // Uncheck "Show finished" while reload fails -> stale finished list is cleared, error shown.
    mocks.notebookListMaterials.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const showFinished = container.querySelector(
      '[data-testid="training-materials-show-finished"]',
    ) as HTMLInputElement;
    await act(async () => {
      showFinished.click();
    });
    expect(container.querySelector('[data-testid="training-materials-error"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Finished Book");

    // Retry succeeds with page 0 of 2 active items -> Load more appears.
    mocks.notebookListMaterials.mockResolvedValueOnce(
      makeMaterialsResult({ materials: [activePage0], total: 2 }),
    );
    await act(async () => {
      (
        container.querySelector('[data-testid="training-materials-retry"]') as HTMLButtonElement
      ).click();
    });
    expect(container.textContent).toContain("Active One");
    const loadMoreBtn = container.querySelector(
      '[data-testid="training-materials-load-more"]',
    ) as HTMLButtonElement;
    expect(loadMoreBtn).not.toBeNull();

    // Start loading page 1 (deferred), then toggle Show finished (page-0 in flight) before page 1 settles.
    const page1Deferred = deferred<TrainingMaterialListResult>();
    const toggledPage0Deferred = deferred<TrainingMaterialListResult>();
    mocks.notebookListMaterials
      .mockReturnValueOnce(page1Deferred.promise)
      .mockReturnValueOnce(toggledPage0Deferred.promise);

    await act(async () => {
      loadMoreBtn.click();
    });
    await act(async () => {
      showFinished.click();
    });

    // While page-0 of the toggled query is in flight, the stale active list & Load more are cleared.
    expect(container.textContent).not.toContain("Active One");
    expect(container.querySelector('[data-testid="training-materials-load-more"]')).toBeNull();

    // Even if the older page-1 response arrives now, it is ignored; only the toggled query's page renders.
    await act(async () => {
      page1Deferred.resolve(makeMaterialsResult({ materials: [activePage1], total: 2 }));
      await page1Deferred.promise;
    });
    expect(container.textContent).not.toContain("Active Two");

    await act(async () => {
      toggledPage0Deferred.resolve(makeMaterialsResult({ materials: [allPage0], total: 1 }));
      await toggledPage0Deferred.promise;
    });
    expect(container.textContent).toContain("All One");
    expect(container.textContent).not.toContain("Active One");
    expect(container.textContent).not.toContain("Active Two");
  });

  test.each([
    ["unavailable", "notebook-store-unavailable"],
    ["damaged", "notebook-store-damaged"],
    ["tooNew", "notebook-store-too-new"],
  ] as const)(
    "materials view shows fatal card for %s from list load, finish action, and delete action",
    async (code, testId) => {
      mocks.notebookGetTrainingPlan.mockResolvedValue({ plan: makePlan(), setupDismissed: false });

      // 1. From list load
      mocks.notebookListMaterials.mockRejectedValueOnce(new NotebookCommandError(code));
      await renderTraining("materials");
      expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();

      // 2. From finish action
      mocks.notebookListMaterials.mockResolvedValueOnce(
        makeMaterialsResult({ materials: [makeMaterial()], total: 1 }),
      );
      await renderTraining("materials");
      mocks.notebookSetMaterialFinished.mockRejectedValueOnce(new NotebookCommandError(code));
      await act(async () => {
        (
          container.querySelector(
            '[data-testid="training-material-toggle-finished"]',
          ) as HTMLButtonElement
        ).click();
      });
      expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();

      // 3. From delete action
      mocks.notebookListMaterials.mockResolvedValueOnce(
        makeMaterialsResult({ materials: [makeMaterial()], total: 1 }),
      );
      await renderTraining("materials");
      mocks.notebookDeleteMaterial.mockRejectedValueOnce(new NotebookCommandError(code));
      await act(async () => {
        (
          container.querySelector('[data-testid="training-material-delete"]') as HTMLButtonElement
        ).click();
      });
      await act(async () => {
        (
          document.querySelector(
            '[data-testid="training-material-confirm-delete"]',
          ) as HTMLButtonElement
        ).click();
      });
      expect(container.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
    },
  );
});
