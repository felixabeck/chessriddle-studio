import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NotebookCommandError } from "@/platform/coach";
import type { CoachAttempt } from "@/state/chessRiddleTraining";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { chooseSelectOption } from "@/tests/select";

const mocks = vi.hoisted(() => ({
  categories: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  noted: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    notebookListMistakeCategories: mocks.categories,
    coachPracticeAttemptNote: mocks.save,
    coachPracticeAttemptNoteRead: mocks.read,
  },
}));
vi.mock("@/state/chessRiddleTraining", () => ({
  chessRiddleTrainingSessions: { noted: mocks.noted },
}));
import TrainingNote, { TrainingNoteDialog } from "./TrainingNote";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const attempt: CoachAttempt = { session: "run-1", number: 4, solved: false, note: null };
let root: Root;
let host: HTMLElement;
let restoreScroll: () => void;

beforeEach(() => {
  vi.resetAllMocks();
  restoreScroll = stubScrollIntoView();
  installMatchMediaStub();
  installResizeObserverStub();
  mocks.categories.mockResolvedValue([
    { id: "c1", name: "Calculation error", sortOrder: 0 },
    { id: "c2", name: "Missed reply", sortOrder: 1 },
  ]);
  mocks.read.mockResolvedValue(null);
  mocks.save.mockResolvedValue(null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  restoreScroll();
});

const render = (shown: CoachAttempt = attempt) =>
  act(async () =>
    root.render(
      <MantineProvider env="test">
        <TrainingNote id="tab" attempt={shown} />
      </MantineProvider>,
    ),
  );
const opener = () => document.querySelector<HTMLButtonElement>("[data-training-note]");
const dialog = () => document.querySelector("[data-training-note-dialog]");
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("[data-training-note-dialog] button")].find(
    (node) => node.textContent === label,
  )!;
const textarea = () => document.querySelector<HTMLTextAreaElement>('textarea[maxlength="500"]')!;
const click = (node: HTMLElement) => act(async () => node.click());
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      textarea(),
      value,
    );
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  });

test("a kind of mistake and a text are saved for the shown attempt", async () => {
  await render();
  expect(opener()!.textContent).toBe("Training.Note.Title");
  expect(mocks.categories).not.toHaveBeenCalled();
  await click(opener()!);
  expect(button("Common.Save").disabled).toBe(true);
  await chooseSelectOption(
    document.querySelector<HTMLElement>('input[aria-haspopup="listbox"]')!,
    "Missed reply",
  );
  await type("  I did not see Nd5 ");
  await click(button("Common.Save"));
  const note = { category: "Missed reply", text: "I did not see Nd5" };
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith("run-1", 4, note, { kind: "nothing" });
  expect(mocks.noted).toHaveBeenLastCalledWith("tab", attempt, note);
  expect(dialog()).toBeNull();
});

test("a stored note opens again, with a kind the notebook no longer has, and can be removed", async () => {
  const note = { category: "Old name", text: "Too fast" };
  mocks.read.mockResolvedValue({ note, updatedAt: 12 });
  await render({ ...attempt, note });
  expect(opener()!.textContent).toBe("Training.Note.Edit");
  await click(opener()!);
  expect(document.querySelector<HTMLInputElement>('input[aria-haspopup="listbox"]')!.value).toBe(
    "Old name",
  );
  expect(textarea().value).toBe("Too fast");
  await click(button("Training.Note.Remove"));
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith("run-1", 4, null, {
    kind: "loaded",
    updatedAt: 12,
  });
  expect(dialog()).toBeNull();
});

test("a failed save keeps what was typed and says what failed", async () => {
  mocks.categories.mockRejectedValue(new Error("damaged"));
  await render();
  await click(opener()!);
  expect(dialog()!.textContent).toContain("Training.Note.CategoriesFailed");
  await type("Too fast");
  mocks.save.mockRejectedValueOnce(new NotebookCommandError("storage"));
  await click(button("Common.Save"));
  expect(dialog()!.textContent).toContain("Coach.Notebook.Error.Storage");
  expect(textarea().value).toBe("Too fast");
  expect(mocks.noted).toHaveBeenCalledTimes(1);
  mocks.save.mockRejectedValueOnce(new NotebookCommandError("notFound"));
  await click(button("Common.Save"));
  expect(dialog()!.textContent).toContain("Training.Note.Gone");
  // Without the notebook the words alone can be saved.
  await click(button("Common.Save"));
  expect(mocks.save).toHaveBeenLastCalledWith(
    "run-1",
    4,
    { category: null, text: "Too fast" },
    { kind: "nothing" },
  );
  expect(dialog()).toBeNull();
});

test("the dialog shows the note the Coach wrote since, and saves nothing before it was read", async () => {
  let answer = (_: unknown) => {};
  mocks.read.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await render();
  await click(opener()!);
  // Not disabled, which would take the focus from the field.
  expect(textarea().readOnly).toBe(true);
  expect(button("Common.Save").disabled).toBe(true);
  const note = { category: "Missed reply", text: "By the Coach" };
  await act(async () => answer({ note, updatedAt: 7 }));
  expect(textarea().value).toBe("By the Coach");
  expect(mocks.noted).toHaveBeenCalledExactlyOnceWith("tab", { session: "run-1", number: 4 }, note);
  await type("By me");
  await click(button("Common.Save"));
  expect(mocks.save.mock.lastCall![3]).toEqual({ kind: "loaded", updatedAt: 7 });
});

test("a note that could not be read is never written over", async () => {
  mocks.read.mockRejectedValue(new NotebookCommandError("damaged"));
  await render({ ...attempt, note: { category: null, text: "Mine" } });
  await click(opener()!);
  expect(dialog()!.textContent).toContain("Coach.Notebook.Error.Damaged");
  expect(button("Common.Save").disabled).toBe(true);
  expect(button("Training.Note.Remove").disabled).toBe(true);
  expect(button("Common.Cancel").disabled).toBe(false);
});

test("a save over a newer note is refused once, names it, and then replaces it", async () => {
  await render();
  await click(opener()!);
  await type("By me");
  const note = { category: null, text: "By the Coach" };
  mocks.save.mockRejectedValueOnce(new NotebookCommandError("conflict"));
  mocks.read.mockResolvedValue({ note, updatedAt: 9 });
  await click(button("Common.Save"));
  expect(dialog()!.textContent).toContain("Coach.Notebook.Error.Conflict");
  expect(dialog()!.textContent).toContain("By the Coach");
  expect(textarea().value).toBe("By me");
  await click(button("Common.Save"));
  expect(mocks.save.mock.lastCall!.slice(2)).toEqual([
    { category: null, text: "By me" },
    { kind: "replace" },
  ]);
  expect(dialog()).toBeNull();
});

test("a newer note that cannot be shown is not replaced", async () => {
  await render();
  await click(opener()!);
  await type("By\tme\nagain");
  mocks.save.mockRejectedValue(new NotebookCommandError("conflict"));
  mocks.read.mockRejectedValue(new NotebookCommandError("storage"));
  await click(button("Common.Save"));
  expect(dialog()!.textContent).toContain("Coach.Notebook.Error.Storage");
  await click(button("Common.Save"));
  expect(mocks.save).toHaveBeenCalledTimes(2);
  // Still the version the dialog showed; a pasted tab is a space and a line break stays.
  expect(mocks.save.mock.lastCall!.slice(2)).toEqual([
    { category: null, text: "By me\nagain" },
    { kind: "nothing" },
  ]);
});

test("a solved puzzle takes words alone, and asks for no kind of mistake", async () => {
  await render({ ...attempt, solved: true });
  expect(opener()!.textContent).toBe("Training.Note.Add");
  await click(opener()!);
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain("Training.Note.Add");
  expect(document.querySelector('input[aria-haspopup="listbox"]')).toBeNull();
  expect(mocks.categories).not.toHaveBeenCalled();
  await type("Only a guess");
  await click(button("Common.Save"));
  const note = { category: null, text: "Only a guess" };
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith("run-1", 4, note, { kind: "nothing" });
});

const press = async (target: EventTarget, key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await act(async () => void target.dispatchEvent(event));
  return event;
};

test("asked for by Next, Ctrl+Enter saves and goes on, and removing a note stays at the puzzle", async () => {
  const onClose = vi.fn();
  const onGoOn = vi.fn();
  const renderAsked = (shown: CoachAttempt) =>
    act(async () =>
      root.render(
        <MantineProvider env="test">
          <TrainingNoteDialog
            key={shown.note?.text ?? "none"}
            id="tab"
            attempt={shown}
            onClose={onClose}
            onGoOn={onGoOn}
          />
        </MantineProvider>,
      ),
    );
  await renderAsked(attempt);
  await type("Too fast");
  mocks.save.mockRejectedValueOnce(new NotebookCommandError("storage"));
  await press(textarea(), "Enter", { ctrlKey: true });
  // A failed save loses neither the words nor the puzzle.
  expect(onGoOn).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  await press(textarea(), "Enter", { ctrlKey: true });
  expect(onClose).toHaveBeenCalledOnce();
  expect(onGoOn).toHaveBeenCalledOnce();
  // The Coach may have written a note since the verdict.
  const note = { category: null, text: "By the Coach" };
  mocks.read.mockResolvedValue({ note, updatedAt: 7 });
  await renderAsked({ ...attempt, note });
  await click(button("Training.Note.Remove"));
  expect(mocks.save.mock.lastCall![2]).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(onGoOn).toHaveBeenCalledOnce();
});

test("a save that ends after the dialog is gone keeps the note and does not go on", async () => {
  let stored = (_: null) => {};
  mocks.save.mockReturnValue(new Promise((resolve) => (stored = resolve)));
  const onGoOn = vi.fn();
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <TrainingNoteDialog id="tab" attempt={attempt} onClose={() => {}} onGoOn={onGoOn} />
      </MantineProvider>,
    ),
  );
  await type("Too fast");
  await click(button("Common.Save"));
  await act(async () => root.render(null));
  await act(async () => stored(null));
  const note = { category: null, text: "Too fast" };
  expect(mocks.noted).toHaveBeenLastCalledWith("tab", attempt, note);
  expect(onGoOn).not.toHaveBeenCalled();
});

test("N opens the note and Ctrl or Cmd with Enter saves it, but not an empty one", async () => {
  await render();
  // The letter that opens the note is not typed into it.
  expect((await press(document.body, "n")).defaultPrevented).toBe(true);
  expect(dialog()).not.toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(textarea()));
  await press(textarea(), "Enter", { ctrlKey: true });
  expect(mocks.save).not.toHaveBeenCalled();
  await type("Too fast");
  // Enter alone stays a line break.
  expect((await press(textarea(), "Enter")).defaultPrevented).toBe(false);
  expect(mocks.save).not.toHaveBeenCalled();
  for (const modifier of ["metaKey", "ctrlKey"] as const) {
    mocks.save.mockClear();
    if (!dialog()) {
      await press(document.body, "n");
      await type("Too fast");
    }
    await press(textarea(), "Enter", { [modifier]: true });
    const note = { category: null, text: "Too fast" };
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("run-1", 4, note, { kind: "nothing" });
    expect(dialog()).toBeNull();
  }
});

test("typed words are asked about on every way out but Skip, and a loaded note is no change", async () => {
  const onClose = vi.fn();
  const onGoOn = vi.fn();
  mocks.read.mockResolvedValue({ note: { category: null, text: "By the Coach" }, updatedAt: 7 });
  const renderNote = (goOn?: () => void) =>
    act(async () =>
      root.render(
        <MantineProvider env="test">
          <TrainingNoteDialog id="tab" attempt={attempt} onClose={onClose} onGoOn={goOn} />
        </MantineProvider>,
      ),
    );
  const question = () => document.querySelector('[data-testid="training-note-discard-keep"]');
  await renderNote();
  expect(textarea().value).toBe("By the Coach");
  await press(document.body, "Escape");
  expect(question()).toBeNull();
  expect(onClose).toHaveBeenCalledOnce();

  await type("By me");
  for (const leave of [
    () => press(document.body, "Escape"),
    () => click(button("Common.Cancel")),
  ]) {
    await leave();
    expect(question()).not.toBeNull();
    await press(document.body, "Escape");
    expect(question()).toBeNull();
  }
  expect(textarea().value).toBe("By me");
  expect(onClose).toHaveBeenCalledOnce();
  await press(document.body, "Escape");
  await click(
    document.querySelector<HTMLElement>('[data-testid="training-note-discard-confirm"]')!,
  );
  expect(onClose).toHaveBeenCalledTimes(2);

  await renderNote(onGoOn);
  await click(button("TrainingRun.Skip"));
  expect(question()).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(3);
  expect(onGoOn).toHaveBeenCalledOnce();
});
