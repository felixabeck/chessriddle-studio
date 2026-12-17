import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SavedConversationEntry } from "@/bindings";
import { SavedConversationCommandError } from "@/platform/coach";
import { personalConversationAtom } from "@/state/personalCoach";
import {
  resetSavedConversationsForTests,
  savedConversationListAtom,
  storedBody,
} from "@/state/savedConversations";
import enUS from "@/translation/en-US.json";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  startNew: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    coachConversationsList: mocks.list,
    coachConversationRead: mocks.read,
    coachConversationSave: mocks.save,
    coachConversationRename: mocks.rename,
    coachConversationDelete: mocks.remove,
  },
}));

vi.mock("@/platform/native", () => ({
  warn: vi.fn(() => Promise.resolve()),
  error: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/state/personalCoachTurns", () => ({
  loadPersonalTurnChanges: vi.fn(),
  startNewPersonalConversation: mocks.startNew,
}));

const translations = enUS.translation as Record<string, string>;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      let text = translations[key] ?? key;
      for (const [k, v] of Object.entries(params ?? {}))
        text = text.replaceAll(`{{${k}}}`, String(v));
      return text;
    },
    i18n: { language: "en-US" },
  }),
}));

import { SavedConversationsMenu } from "./SavedConversationsMenu";

const CURRENT = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const EARLIER = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";

function summary(id: string, title: string): SavedConversationEntry {
  const now = Date.now();
  return { id, title, name: null, createdAt: now - 60_000, updatedAt: now - 60_000, messages: 2 };
}

const outerSubmit = vi.fn((event: FormEvent) => event.preventDefault());

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function mount(store: ReturnType<typeof createStore>) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <Provider store={store}>
        <MantineProvider>
          {/* The composer's form holds the menu. */}
          <form onSubmit={outerSubmit}>
            <SavedConversationsMenu />
          </form>
        </MantineProvider>
      </Provider>,
    );
  });
}

async function click(element: Element | null | undefined) {
  expect(element).toBeTruthy();
  await act(async () => {
    (element as HTMLElement).click();
  });
}

const openButton = () =>
  document.querySelector(`button[aria-label="${translations["Coach.Conversations"]}"]`);
const rows = () => [...document.querySelectorAll('[data-testid="saved-conversation"]')];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  resetSavedConversationsForTests();
  installMatchMediaStub();
  installResizeObserverStub();
  mocks.save.mockResolvedValue(null);
  mocks.rename.mockResolvedValue(null);
  mocks.remove.mockResolvedValue(true);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

/** The confirmation's Delete button (the list's popover is a dialog too). */
function confirmDelete(): Promise<HTMLButtonElement> {
  return vi.waitFor(() => {
    const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (candidate) => candidate.textContent === translations["Common.Delete"],
    );
    expect(button).toBeDefined();
    return button!;
  });
}

function storeWithCurrent() {
  const store = createStore();
  store.set(personalConversationAtom, { id: CURRENT, messages: [] });
  return store;
}

test("lists the saved conversations, the current one marked; choosing it only closes the list", async () => {
  mocks.list.mockResolvedValue([summary(CURRENT, "Now"), summary(EARLIER, "Before")]);
  await mount(storeWithCurrent());
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  const [current, earlier] = rows();
  expect(current.hasAttribute("data-current")).toBe(true);
  expect(earlier.hasAttribute("data-current")).toBe(false);
  expect(earlier.textContent).toContain("Before");
  // The first focus goes to the conversation, not to its Delete button.
  const open = current.querySelector<HTMLButtonElement>("button[aria-current]")!;
  expect(open.disabled).toBe(false);
  await click(open);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="saved-conversations"]')).toBeNull(),
  );
  expect(mocks.read).not.toHaveBeenCalled();
});

test("choosing an earlier conversation resumes it and closes the list", async () => {
  mocks.list.mockResolvedValue([summary(EARLIER, "Before")]);
  mocks.read.mockResolvedValue(
    storedBody({ id: EARLIER, messages: [{ id: "q", role: "user", text: "Before" }] }),
  );
  const store = storeWithCurrent();
  await mount(store);
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  await click(
    document.querySelector(
      `button[aria-label="${translations["Coach.Conversations.Open"].replace("{{title}}", "Before")}"]`,
    ),
  );
  await vi.waitFor(() => expect(store.get(personalConversationAtom).id).toBe(EARLIER));
  expect(mocks.startNew).toHaveBeenCalledOnce();
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="saved-conversations"]')).toBeNull(),
  );
});

test("a resume that fails keeps the list open with its line", async () => {
  mocks.list.mockResolvedValue([summary(EARLIER, "Before")]);
  mocks.read.mockRejectedValue(new SavedConversationCommandError("notFound"));
  const store = storeWithCurrent();
  await mount(store);
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  await click(rows()[0].querySelector("button"));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="saved-conversations-error"]')?.textContent).toBe(
      translations["Coach.Conversations.Gone"],
    ),
  );
  expect(store.get(personalConversationAtom).id).toBe(CURRENT);
});

test("delete asks first and removes the row once the store confirmed", async () => {
  mocks.list.mockResolvedValue([summary(EARLIER, "Before")]);
  const store = storeWithCurrent();
  await mount(store);
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  await click(
    document.querySelector(
      `button[aria-label="${translations["Coach.Conversations.Delete"].replace("{{title}}", "Before")}"]`,
    ),
  );
  expect(mocks.remove).not.toHaveBeenCalled();
  await click(await confirmDelete());
  expect(mocks.remove).toHaveBeenCalledWith(EARLIER);
  expect(store.get(savedConversationListAtom)).toEqual({ status: "loaded", conversations: [] });
});

test("a delete that fails keeps the confirmation open and says so", async () => {
  mocks.list.mockResolvedValue([summary(EARLIER, "Before")]);
  mocks.remove.mockRejectedValue(new SavedConversationCommandError("storage"));
  const store = storeWithCurrent();
  await mount(store);
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  await click(
    document.querySelector(
      `button[aria-label="${translations["Coach.Conversations.Delete"].replace("{{title}}", "Before")}"]`,
    ),
  );
  const confirm = await confirmDelete();
  await click(confirm);
  await vi.waitFor(() =>
    expect(confirm.closest('[role="dialog"]')?.querySelector('[role="alert"]')?.textContent).toBe(
      translations["Common.ConfirmationError.unexpected"],
    ),
  );
  expect(store.get(savedConversationListAtom)).toMatchObject({ conversations: [{ id: EARLIER }] });

  // Cancelled and asked again, the confirmation opens without the old error.
  const cancel = [...confirm.closest('[role="dialog"]')!.querySelectorAll("button")].find(
    (button) => button.textContent === translations["Common.Cancel"],
  );
  await click(cancel);
  if (rows().length === 0) await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  await click(
    document.querySelector(
      `button[aria-label="${translations["Coach.Conversations.Delete"].replace("{{title}}", "Before")}"]`,
    ),
  );
  const again = await confirmDelete();
  expect(again.closest('[role="dialog"]')?.querySelector('[role="alert"]')).toBeNull();
});

test("a list that cannot be read offers Retry", async () => {
  mocks.list.mockRejectedValueOnce(new SavedConversationCommandError("storage"));
  mocks.list.mockResolvedValueOnce([]);
  await mount(storeWithCurrent());
  await click(openButton());
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="saved-conversations"]')?.textContent).toContain(
      translations["Coach.Conversations.Failed"],
    ),
  );
  const retry = [...document.querySelectorAll('[data-testid="saved-conversations"] button')].find(
    (button) => button.textContent === translations["Common.Retry"],
  );
  await click(retry);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="saved-conversations"]')?.textContent).toContain(
      translations["Coach.Conversations.Empty"],
    ),
  );
});

test("an unreadable conversation is marked, cannot be opened and can still be deleted", async () => {
  mocks.list.mockResolvedValue([summary(EARLIER, "Before")]);
  mocks.read.mockResolvedValue("{}");
  await mount(storeWithCurrent());
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  await click(rows()[0].querySelector("button"));
  await vi.waitFor(() =>
    expect(rows()[0].textContent).toContain(translations["Coach.Conversations.Unreadable"]),
  );
  const [open, remove] = rows()[0].querySelectorAll("button");
  expect(open.disabled).toBe(true);
  expect(remove.disabled).toBe(false);
  await click(remove);
  await click(await confirmDelete());
  expect(mocks.remove).toHaveBeenCalledWith(EARLIER);
});

const nameField = () =>
  document.querySelector<HTMLInputElement>(
    `input[aria-label="${translations["Coach.Conversations.Name"]}"]`,
  );
const searchField = () =>
  document.querySelector<HTMLInputElement>(
    `input[aria-label="${translations["Coach.Conversations.Search"]}"]`,
  );

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function startRename(title: string) {
  await click(
    document.querySelector(
      `button[aria-label="${translations["Coach.Conversations.Rename"].replace("{{title}}", title)}"]`,
    ),
  );
  await vi.waitFor(() => expect(nameField()).not.toBeNull());
  return nameField()!;
}

async function pressEscape() {
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
}

async function submit(input: HTMLInputElement) {
  await act(async () => input.form!.requestSubmit());
}

test("a rename saves in the row, without reaching a form around the menu", async () => {
  mocks.list.mockResolvedValue([summary(EARLIER, "Before")]);
  await mount(storeWithCurrent());
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  const input = await startRename("Before");
  expect(input.value).toBe("Before");
  expect(document.activeElement).toBe(input);
  await type(input, "Rook endings");
  await submit(input);
  expect(mocks.rename).toHaveBeenCalledWith(EARLIER, "Rook endings");
  await vi.waitFor(() => expect(nameField()).toBeNull());
  expect(rows()[0].textContent).toContain("Rook endings");
  expect(document.activeElement).toBe(rows()[0].querySelector("button"));
  expect(outerSubmit).not.toHaveBeenCalled();

  // Cleared, the name goes and the title is back.
  await type(await startRename("Rook endings"), "");
  await submit(nameField()!);
  expect(mocks.rename).toHaveBeenLastCalledWith(EARLIER, null);
  await vi.waitFor(() => expect(nameField()).toBeNull());
  expect(rows()[0].textContent).toContain("Before");
});

test("Escape while a name is being saved keeps the field for its failure", async () => {
  mocks.list.mockResolvedValue([summary(EARLIER, "Before")]);
  let fail: (cause: unknown) => void = () => {};
  mocks.rename.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await mount(storeWithCurrent());
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  const input = await startRename("Before");
  await type(input, "Mine");
  await submit(input);
  await pressEscape();
  expect(nameField()).not.toBeNull();
  await act(async () => fail(new SavedConversationCommandError("notFound")));
  expect(rows()[0].textContent).toContain(translations["Coach.Conversations.Gone"]);
});

test("a list loaded before the menu is shown again does not break it west of UTC", async () => {
  // A runtime TZ change is ignored in worker threads (Stryker's runner), so the local calendar
  // fields are read five hours west of UTC instead.
  const west = (date: Date) => new Date(date.getTime() - 5 * 60 * 60 * 1000);
  const year = vi.spyOn(Date.prototype, "getFullYear").mockImplementation(function (this: Date) {
    return west(this).getUTCFullYear();
  });
  const month = vi.spyOn(Date.prototype, "getMonth").mockImplementation(function (this: Date) {
    return west(this).getUTCMonth();
  });
  const day = vi.spyOn(Date.prototype, "getDate").mockImplementation(function (this: Date) {
    return west(this).getUTCDate();
  });
  try {
    expect(new Date(0).getFullYear()).toBe(1969);
    const store = storeWithCurrent();
    store.set(savedConversationListAtom, {
      status: "loaded",
      conversations: [summary(EARLIER, "Before")],
    });
    await mount(store);
    expect(openButton()).not.toBeNull();
  } finally {
    for (const field of [year, month, day]) field.mockRestore();
  }
});

test("Escape leaves the name field without saving and keeps the list open", async () => {
  mocks.list.mockResolvedValue([summary(EARLIER, "Before")]);
  await mount(storeWithCurrent());
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  const input = await startRename("Before");
  await type(input, "Dropped");
  await pressEscape();
  expect(nameField()).toBeNull();
  expect(rows()[0].textContent).toContain("Before");
  expect(mocks.rename).not.toHaveBeenCalled();
  await pressEscape();
  await vi.waitFor(() => expect(rows()).toHaveLength(0));
});

test("a rename that fails keeps the field with what was typed and says so", async () => {
  mocks.list.mockResolvedValue([summary(EARLIER, "Before")]);
  mocks.rename.mockRejectedValue(new SavedConversationCommandError("storage"));
  await mount(storeWithCurrent());
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  const input = await startRename("Before");
  await type(input, "Mine");
  await submit(input);
  await vi.waitFor(() =>
    expect(rows()[0].textContent).toContain(translations["Coach.Conversations.RenameFailed"]),
  );
  expect(nameField()!.value).toBe("Mine");
});

test("more than eight conversations can be searched; fewer show no search", async () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, n) =>
      summary(`7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c${10 + n}`, `Question ${n}`),
    );
  mocks.list.mockResolvedValueOnce(many(8)).mockResolvedValueOnce(many(9));
  await mount(storeWithCurrent());
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(8));
  expect(searchField()).toBeNull();
  await click(openButton());
  await click(openButton());
  await vi.waitFor(() => expect(rows()).toHaveLength(9));
  await type(searchField()!, "QUESTION 7");
  expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining("Question 7")]);
  await type(searchField()!, "nothing like it");
  expect(rows()).toHaveLength(0);
  expect(document.querySelector('[data-testid="saved-conversations"]')!.textContent).toContain(
    translations["Common.NoResults"],
  );
});
