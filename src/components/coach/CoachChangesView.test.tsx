import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CoachChangeRecord } from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { coachNotebookRevisionAtom } from "./coachPageState";

const mocks = vi.hoisted(() => ({
  notebookListCoachChanges: vi.fn(),
  notebookUndoCoachChange: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));

// The error formatter comes with the entry dialog, which links to settings through the tab commands.
vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: vi.fn() }),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    notebookListCoachChanges: mocks.notebookListCoachChanges,
    notebookUndoCoachChange: mocks.notebookUndoCoachChange,
  },
}));

const { CoachChangesView } = await import("./CoachChangesView");
const { personalConversationAtom } = await import("@/state/personalCoach");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;
const onStoreFatal = vi.fn();

function makeChange(overrides: Partial<CoachChangeRecord> = {}): CoachChangeRecord {
  return {
    id: "chg-1",
    changedAt: new Date(2026, 11, 16, 9, 30).getTime(),
    turnId: "turn-1",
    action: "written",
    entryId: "cn-1",
    entryKind: "coachNote",
    entryTitle: "Time trouble pattern",
    entryDate: null,
    undone: false,
    canUndo: true,
    ...overrides,
  };
}

function byId(id: string): HTMLElement | null {
  return host.querySelector(`[data-testid="${id}"]`);
}

async function click(id: string) {
  await act(async () => byId(id)!.click());
}

async function render() {
  const store = createStore();
  await act(async () => {
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <CoachChangesView onStoreFatal={onStoreFatal} />
        </MantineProvider>
      </Provider>,
    );
  });
  return store;
}

const bump = (store: ReturnType<typeof createStore>) =>
  act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));

beforeEach(() => {
  vi.resetAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("CoachChangesView", () => {
  test("groups the changes by local day with the time on each line, in the store's order", async () => {
    const at = (day: number, hour: number, minute: number) =>
      new Date(2026, 11, day, hour, minute).getTime();
    mocks.notebookListCoachChanges.mockResolvedValue([
      makeChange({ id: "late", changedAt: at(16, 23, 59) }),
      makeChange({ id: "early", changedAt: at(16, 0, 1) }),
      makeChange({ id: "before", changedAt: at(15, 23, 58) }),
    ]);
    await render();
    expect(mocks.notebookListCoachChanges).toHaveBeenCalledWith(null);
    const days = [...host.querySelectorAll('[data-testid="coach-changes-day"]')].map((day) => ({
      heading: day.querySelector("h2")?.textContent,
      lines: [...day.querySelectorAll('[data-testid^="coach-change-line-"]')].map((line) =>
        line.getAttribute("data-testid"),
      ),
    }));
    expect(days).toEqual([
      {
        heading: "Dec 16, 2026",
        lines: ["coach-change-line-late", "coach-change-line-early"],
      },
      { heading: "Dec 15, 2026", lines: ["coach-change-line-before"] },
    ]);
    expect(byId("coach-change-line-late")?.textContent).toMatch(/11:59\sPM/);
    expect(byId("coach-change-line-late")?.textContent).not.toContain("2026");
  });

  test("a failed read offers a retry, and an undo bumps the revision and reads the log again", async () => {
    mocks.notebookListCoachChanges
      .mockRejectedValueOnce(new NotebookCommandError("storage"))
      .mockResolvedValueOnce([makeChange()])
      .mockResolvedValue([makeChange({ undone: true, canUndo: false })]);
    mocks.notebookUndoCoachChange.mockResolvedValueOnce(null);
    const store = await render();
    expect(byId("notebook-coach-changes-error")).not.toBeNull();
    await click("notebook-coach-changes-retry");
    expect(byId("notebook-coach-changes-error")).toBeNull();

    const before = store.get(coachNotebookRevisionAtom);
    await click("coach-change-undo-chg-1");
    expect(mocks.notebookUndoCoachChange).toHaveBeenCalledWith("chg-1", expect.any(Array));
    expect(store.get(coachNotebookRevisionAtom)).toBe(before + 1);
    expect(mocks.notebookListCoachChanges).toHaveBeenCalledTimes(3);
    expect(byId("coach-change-undo-chg-1")).toBeNull();
  });

  test("an undo here reads the changes under the conversation's answers again", async () => {
    mocks.notebookListCoachChanges.mockResolvedValue([makeChange()]);
    mocks.notebookUndoCoachChange.mockResolvedValueOnce(null);
    const store = await render();
    store.set(personalConversationAtom, {
      id: "conv-1",
      messages: [
        {
          id: "a1",
          role: "assistant",
          text: "",
          state: "completed",
          turnId: "turn-1",
          changes: { status: "loaded", changes: [makeChange()] },
        },
      ],
    });
    expect(mocks.notebookListCoachChanges).not.toHaveBeenCalledWith("turn-1");
    await click("coach-change-undo-chg-1");
    expect(mocks.notebookListCoachChanges).toHaveBeenCalledWith("turn-1");
  });

  test("a cancelled first read offers a retry, never the empty line; a cancelled reload keeps the list", async () => {
    mocks.notebookListCoachChanges
      .mockRejectedValueOnce(new NotebookCommandError("cancelled"))
      .mockResolvedValueOnce([makeChange()])
      .mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    const store = await render();
    expect(byId("notebook-coach-changes-empty")).toBeNull();
    await click("notebook-coach-changes-retry");
    expect(byId("coach-change-line-chg-1")).not.toBeNull();
    await bump(store);
    expect(mocks.notebookListCoachChanges).toHaveBeenCalledTimes(3);
    expect(byId("coach-change-line-chg-1")).not.toBeNull();
    expect(byId("notebook-coach-changes-error")).toBeNull();
  });

  test("a late answer or failure of an older read never replaces the newer list", async () => {
    let resolveFirst!: (value: CoachChangeRecord[]) => void;
    let rejectThird!: (reason: unknown) => void;
    mocks.notebookListCoachChanges
      .mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce([makeChange({ id: "fresh" })])
      .mockReturnValueOnce(new Promise((_resolve, reject) => (rejectThird = reject)))
      .mockResolvedValueOnce([makeChange({ id: "fresh" })]);
    const store = await render();
    expect(byId("notebook-coach-changes-loading")).not.toBeNull();
    await bump(store);
    await act(async () => resolveFirst([makeChange({ id: "stale" })]));
    expect(byId("coach-change-line-fresh")).not.toBeNull();
    expect(byId("coach-change-line-stale")).toBeNull();

    await bump(store);
    await bump(store);
    await act(async () => rejectThird(new NotebookCommandError("damaged")));
    expect(byId("coach-change-line-fresh")).not.toBeNull();
    expect(onStoreFatal).not.toHaveBeenCalled();
  });

  test.each(["damaged", "tooNew", "unavailable"] as const)(
    "a store that is %s goes to the section",
    async (code) => {
      mocks.notebookListCoachChanges.mockRejectedValueOnce(new NotebookCommandError(code));
      await render();
      expect(onStoreFatal).toHaveBeenCalledWith(code);
      expect(byId("notebook-coach-changes-error")).toBeNull();
    },
  );

  test("the empty line stays while the log is read again (2026-12-10)", async () => {
    mocks.notebookListCoachChanges.mockResolvedValueOnce([]);
    const store = await render();
    expect(byId("notebook-coach-changes-empty")).not.toBeNull();
    mocks.notebookListCoachChanges.mockReturnValueOnce(new Promise(() => {}));
    await bump(store);
    expect(byId("notebook-coach-changes-empty")).not.toBeNull();
    expect(byId("notebook-coach-changes-loading")).toBeNull();
  });
});
