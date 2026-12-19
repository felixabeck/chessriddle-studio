import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CoachCommandError } from "@/platform/coach";
import type { CoachAttempt } from "@/state/chessRiddleTraining";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { chooseSelectOption } from "@/tests/select";

const mocks = vi.hoisted(() => ({ categories: vi.fn(), save: vi.fn(), noted: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    notebookListMistakeCategories: mocks.categories,
    coachPracticeAttemptNote: mocks.save,
  },
}));
vi.mock("@/state/chessRiddleTraining", () => ({
  chessRiddleTrainingSessions: { noted: mocks.noted },
}));
import TrainingNote from "./TrainingNote";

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
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith("run-1", 4, note);
  expect(mocks.noted).toHaveBeenCalledExactlyOnceWith("tab", attempt, note);
  expect(dialog()).toBeNull();
});

test("a stored note opens again, with a kind the notebook no longer has, and can be removed", async () => {
  await render({ ...attempt, note: { category: "Old name", text: "Too fast" } });
  expect(opener()!.textContent).toBe("Training.Note.Edit");
  await click(opener()!);
  expect(document.querySelector<HTMLInputElement>('input[aria-haspopup="listbox"]')!.value).toBe(
    "Old name",
  );
  expect(textarea().value).toBe("Too fast");
  await click(button("Training.Note.Remove"));
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith("run-1", 4, null);
  expect(dialog()).toBeNull();
});

test("a failed save keeps what was typed and says what failed", async () => {
  mocks.categories.mockRejectedValue(new Error("damaged"));
  await render();
  await click(opener()!);
  expect(dialog()!.textContent).toContain("Training.Note.CategoriesFailed");
  await type("Too fast");
  mocks.save.mockRejectedValueOnce(new CoachCommandError("storage"));
  await click(button("Common.Save"));
  expect(dialog()!.textContent).toContain("Training.Note.SaveFailed");
  expect(textarea().value).toBe("Too fast");
  expect(mocks.noted).not.toHaveBeenCalled();
  mocks.save.mockRejectedValueOnce(new CoachCommandError("notFound"));
  await click(button("Common.Save"));
  expect(dialog()!.textContent).toContain("Training.Note.Gone");
  // Without the notebook the words alone can be saved.
  await click(button("Common.Save"));
  expect(mocks.save).toHaveBeenLastCalledWith("run-1", 4, { category: null, text: "Too fast" });
  expect(dialog()).toBeNull();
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
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith("run-1", 4, {
    category: null,
    text: "Only a guess",
  });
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
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("run-1", 4, {
      category: null,
      text: "Too fast",
    });
    expect(dialog()).toBeNull();
  }
});
