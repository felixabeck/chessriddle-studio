import { MantineProvider } from "@mantine/core";
import { atom, createStore, Provider } from "jotai";
import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PgnFileDrag } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { createChatAttachmentsAtom } from "@/state/chatAttachments";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  coachChatChoosePictures: vi.fn(),
  scoresheetPastePhoto: vi.fn(),
  coachChatTakeDroppedPictures: vi.fn(),
}));
const drags = vi.hoisted(() => ({
  listeners: new Set<(event: { payload: unknown }) => void>(),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: mocks,
  tauriSubscriptions: {
    pgnFileDrag: async (listener: (event: { payload: unknown }) => void) => {
      drags.listeners.add(listener);
      return () => drags.listeners.delete(listener);
    },
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && "count" in options ? `${key}:${String(options.count)}` : key,
  }),
}));

import { photoDropConsumer } from "@/components/coach/photoDropRouting";
import { AiComposer } from "./AiComposer";
import { ChatDropArea } from "./ChatDropArea";
import { type ChatAttachments, useChatAttachments } from "./useChatAttachments";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

type Message =
  | { id: string; role: "user"; text: string; pictures?: (string | null)[] }
  | { id: string; role: "assistant"; state: "completed" | "cancelled" | "failed"; error?: string };

const picture = (index: number) => ({ dataUrl: `data:image/jpeg;base64,${index}` });

let latest: ChatAttachments | null = null;

const attachmentsAtom = createChatAttachmentsAtom();
const conversationAtom = atom<{ id: string; messages: Message[] }>({ id: "", messages: [] });
let store: ReturnType<typeof createStore>;

const onSubmit = vi.fn();

function Harness({ composer = true }: { composer?: boolean }) {
  const [draft, setDraft] = useState("Question");
  const attachments = useChatAttachments(conversationAtom, attachmentsAtom);
  latest = attachments;
  return (
    <ChatDropArea attachments={composer ? attachments : null}>
      <div data-testid="conversation" />
      <AiComposer
        draft={draft}
        onDraftChange={setDraft}
        onSubmit={onSubmit}
        onStop={() => {}}
        running={false}
        stopping={false}
        canSend
        placeholder="Ask"
        ariaLabel="Ask"
        missingChoice={null}
        controls={null}
        attachments={attachments}
      />
    </ChatDropArea>
  );
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.resetAllMocks();
  store = createStore();
  latest = null;
  onSubmit.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function show(node: ReactNode) {
  act(() =>
    root.render(
      <Provider store={store}>
        <MantineProvider>{node}</MantineProvider>
      </Provider>,
    ),
  );
}

function renderHarness(messages: Message[] = [], conversationId = "conversation-1") {
  act(() => store.set(conversationAtom, { id: conversationId, messages }));
  show(<Harness />);
}

/** The composer goes away as it does with a switch to another tab. */
function leave() {
  act(() => root.unmount());
  root = createRoot(host);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const all = (testId: string) => host.querySelectorAll(`[data-testid="${testId}"]`);
const one = (testId: string) => host.querySelector(`[data-testid="${testId}"]`);
const click = (element: Element | null) =>
  act(() => {
    (element as HTMLElement).click();
  });
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}
const removeButtons = () => host.querySelectorAll('button[aria-label="Coach.ChatPictures.Remove"]');

describe("composer pictures", () => {
  test("the paperclip adds previews, Remove takes one away, and a fourth picture is refused", async () => {
    mocks.coachChatChoosePictures.mockResolvedValueOnce({
      photos: [picture(1), picture(2), picture(3)],
      skipped: 0,
      failed: 0,
    });
    renderHarness();
    click(one("ai-composer-attach"));
    await settle();
    expect(all("ai-composer-picture")).toHaveLength(3);

    // Full: the next choice does not even open the picker and says why.
    click(one("ai-composer-attach"));
    expect(mocks.coachChatChoosePictures).toHaveBeenCalledExactlyOnceWith("FilePicker.Images");
    expect(one("ai-composer-pictures-status")?.textContent).toBe("Coach.ChatPictures.Skipped:1");

    click(removeButtons()[0]);
    expect(all("ai-composer-picture")).toHaveLength(2);
    expect(latest?.pictures).toEqual([picture(2).dataUrl, picture(3).dataUrl]);
  });

  test("a batch larger than the room left keeps what fits and counts the rest", async () => {
    mocks.coachChatChoosePictures
      .mockResolvedValueOnce({ photos: [picture(1), picture(2)], skipped: 0, failed: 0 })
      .mockResolvedValueOnce({ photos: [picture(3), picture(4)], skipped: 1, failed: 0 });
    renderHarness();
    click(one("ai-composer-attach"));
    await settle();
    expect(all("ai-composer-picture")).toHaveLength(2);
    click(one("ai-composer-attach"));
    await settle();
    expect(all("ai-composer-picture")).toHaveLength(3);
    expect(one("ai-composer-pictures-status")?.textContent).toBe("Coach.ChatPictures.Skipped:2");
  });

  test("a paste with text and no image pastes text; a paste without text reads the clipboard natively", async () => {
    mocks.scoresheetPastePhoto.mockResolvedValueOnce(picture(7));
    renderHarness();
    const field = host.querySelector("textarea")!;

    const textPaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(textPaste, {
      clipboardData: { items: [], getData: (type: string) => (type === "text/plain" ? "e4" : "") },
    });
    act(() => {
      field.dispatchEvent(textPaste);
    });
    expect(textPaste.defaultPrevented).toBe(false);
    expect(mocks.scoresheetPastePhoto).not.toHaveBeenCalled();

    const imagePaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(imagePaste, { clipboardData: { items: [], getData: () => "" } });
    act(() => {
      field.dispatchEvent(imagePaste);
    });
    expect(imagePaste.defaultPrevented).toBe(true);
    await settle();
    expect(all("ai-composer-picture")).toHaveLength(1);
  });

  test("a dismissed picker says nothing", async () => {
    mocks.coachChatChoosePictures.mockRejectedValueOnce(new CoachCommandError("cancelled"));
    renderHarness();
    click(one("ai-composer-attach"));
    await settle();
    expect(latest?.busy).toBe(false);
    expect(one("ai-composer-pictures-status")).toBeNull();
  });

  test("a question that failed puts its pictures back into an empty composer only", async () => {
    const asked: Message[] = [
      { id: "q1", role: "user", text: "What is this?", pictures: ["data:a", null, "data:b"] },
    ];
    const failed: Message[] = [
      ...asked,
      { id: "a1", role: "assistant", state: "failed", error: "providerFailure" },
    ];
    renderHarness(asked);
    renderHarness(failed);
    await settle();
    expect(latest?.pictures).toEqual(["data:a", "data:b"]);

    // With pictures already in the composer, a later failure replaces nothing.
    leave();
    store = createStore();
    mocks.coachChatChoosePictures.mockResolvedValueOnce({
      photos: [picture(9)],
      skipped: 0,
      failed: 0,
    });
    renderHarness(asked);
    click(one("ai-composer-attach"));
    await settle();
    expect(latest?.pictures).toEqual([picture(9).dataUrl]);
    renderHarness(failed);
    await settle();
    expect(latest?.pictures).toEqual([picture(9).dataUrl]);
  });
});

describe("composer pictures: drop, paste and guards", () => {
  test.each([
    ["the composer", "textarea"],
    ["the conversation", '[data-testid="conversation"]'],
  ])("a drop released over %s is taken as the composer's pictures", async (_, selector) => {
    mocks.coachChatTakeDroppedPictures.mockResolvedValueOnce({
      photos: [picture(5)],
      skipped: 1,
      failed: 0,
    });
    renderHarness();
    const handler = photoDropConsumer(
      { drop: "drop-1", position: { window: "main", x: 1, y: 1 } },
      () => host.querySelector(selector),
    );
    expect(handler).not.toBeNull();
    await act(async () => {
      await handler!("drop-1", new AbortController().signal);
    });
    expect(mocks.coachChatTakeDroppedPictures).toHaveBeenCalledWith("drop-1");
    expect(all("ai-composer-picture")).toHaveLength(1);
    expect(one("ai-composer-pictures-status")?.textContent).toBe("Coach.ChatPictures.Skipped:1");
    // Outside the chat nobody takes it.
    expect(
      photoDropConsumer(
        { drop: "d", position: { window: "main", x: 0, y: 0 } },
        () => document.body,
      ),
    ).toBeNull();
  });

  test("a picture dragged over the chat shows where it can be dropped, until it leaves or is released", async () => {
    const under = vi.fn<() => Element | null>(() => one("conversation"));
    document.elementFromPoint = under;
    renderHarness();
    await settle();
    const drag = (payload: PgnFileDrag) =>
      act(async () => {
        for (const listener of drags.listeners) listener({ payload });
      });
    const position = { window: "main" as const, x: 5, y: 5 };
    const enter = (carriesPictures: boolean): PgnFileDrag => ({
      kind: "enter",
      carriesPgn: !carriesPictures,
      carriesPictures,
      position,
    });
    const hint = () => one("chat-drop-hint");

    await drag(enter(false));
    await drag({ kind: "over", position });
    expect(hint()).toBeNull();
    await drag({ kind: "leave" });

    await drag(enter(true));
    expect(hint()?.textContent).toBe("Coach.ChatPictures.DropHere");
    // Elsewhere in the window, then back over the chat.
    under.mockReturnValue(document.body);
    await drag({ kind: "over", position });
    expect(hint()).toBeNull();
    under.mockReturnValue(one("conversation"));
    await drag({ kind: "over", position });
    expect(hint()).not.toBeNull();
    // An earlier drop's files arrive during this drag: it goes on.
    await drag({ kind: "drop", drop: 1, position, files: [], skipped: 0, failed: 0 });
    expect(hint()).not.toBeNull();
    await drag({ kind: "leave" });
    expect(hint()).toBeNull();
    await drag({ kind: "over", position });
    expect(hint()).toBeNull();

    await drag(enter(true));
    await drag({ kind: "dropping", drop: 2, position });
    expect(hint()).toBeNull();

    // A chat that shows no composer takes nothing and says so by showing nothing.
    show(<Harness composer={false} />);
    await drag(enter(true));
    expect(hint()).toBeNull();
    expect(photoDropConsumer({ drop: "d", position }, () => one("conversation"))).toBeNull();
  });

  test("a paste that carries text and an image takes the image", () => {
    mocks.scoresheetPastePhoto.mockResolvedValueOnce(picture(8));
    renderHarness();
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(paste, {
      clipboardData: {
        items: [{ kind: "file", type: "image/png" }],
        getData: (type: string) => (type === "text/plain" ? "a caption" : ""),
      },
    });
    act(() => {
      host.querySelector("textarea")!.dispatchEvent(paste);
    });
    expect(paste.defaultPrevented).toBe(true);
    expect(mocks.scoresheetPastePhoto).toHaveBeenCalledTimes(1);
  });

  test("Send and Enter wait while a picture is being read", async () => {
    const pending = deferred<{ photos: { dataUrl: string }[]; skipped: number; failed: number }>();
    mocks.coachChatChoosePictures.mockReturnValueOnce(pending.promise);
    renderHarness();
    click(one("ai-composer-attach"));
    const send = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(send.disabled).toBe(true);
    act(() => {
      host
        .querySelector("textarea")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve({ photos: [picture(1)], skipped: 0, failed: 0 });
      await pending.promise;
    });
    await settle();
    expect(latest?.busy).toBe(false);
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });

  test("overlapping intakes both apply; a removal or another conversation drops what was in flight", async () => {
    const first = deferred<{ photos: { dataUrl: string }[]; skipped: number; failed: number }>();
    const second = deferred<{ photos: { dataUrl: string }[]; skipped: number; failed: number }>();
    mocks.coachChatChoosePictures.mockReturnValueOnce(first.promise);
    mocks.coachChatTakeDroppedPictures.mockReturnValueOnce(second.promise);
    renderHarness();
    click(one("ai-composer-attach"));
    const drop = photoDropConsumer({ drop: "d2", position: { window: "main", x: 1, y: 1 } }, () =>
      host.querySelector("textarea"),
    )!;
    void drop("d2", new AbortController().signal);
    await act(async () => {
      second.resolve({ photos: [picture(2)], skipped: 0, failed: 0 });
      first.resolve({ photos: [picture(1)], skipped: 0, failed: 0 });
      await Promise.all([first.promise, second.promise]);
    });
    expect(latest?.pictures).toEqual([picture(2).dataUrl, picture(1).dataUrl]);

    // A removal while a choice is in flight: the late result is not added.
    const late = deferred<{ photos: { dataUrl: string }[]; skipped: number; failed: number }>();
    mocks.coachChatChoosePictures.mockReturnValueOnce(late.promise);
    click(one("ai-composer-attach"));
    click(removeButtons()[0]);
    await act(async () => {
      late.resolve({ photos: [picture(3)], skipped: 0, failed: 0 });
      await late.promise;
    });
    expect(latest?.pictures).toEqual([picture(1).dataUrl]);

    // Another conversation while a choice is in flight: the late result is not added.
    const other = deferred<{ photos: { dataUrl: string }[]; skipped: number; failed: number }>();
    mocks.coachChatChoosePictures.mockReturnValueOnce(other.promise);
    click(one("ai-composer-attach"));
    renderHarness([], "conversation-2");
    await act(async () => {
      other.resolve({ photos: [picture(4)], skipped: 0, failed: 0 });
      await other.promise;
    });
    expect(latest?.pictures).toEqual([picture(1).dataUrl]);
  });

  test("overlapping intakes keep the line of the one that had something to say", async () => {
    const fine = deferred<{ photos: { dataUrl: string }[]; skipped: number; failed: number }>();
    mocks.coachChatTakeDroppedPictures.mockReturnValueOnce(fine.promise);
    mocks.coachChatChoosePictures.mockRejectedValueOnce(new CoachCommandError("photoUnreadable"));
    renderHarness();
    const drop = photoDropConsumer({ drop: "d3", position: { window: "main", x: 1, y: 1 } }, () =>
      host.querySelector("textarea"),
    )!;
    void drop("d3", new AbortController().signal);
    click(one("ai-composer-attach"));
    await settle();
    expect(one("ai-composer-pictures-status")?.textContent).toBe("Picture.Error.PhotoUnreadable");
    // A later success with nothing to report keeps the error line.
    await act(async () => {
      fine.resolve({ photos: [picture(1)], skipped: 0, failed: 0 });
      await fine.promise;
    });
    await settle();
    expect(one("ai-composer-pictures-status")?.textContent).toBe("Picture.Error.PhotoUnreadable");
    expect(latest?.pictures).toEqual([picture(1).dataUrl]);
    // The next intake on its own starts with an empty line again.
    mocks.coachChatChoosePictures.mockResolvedValueOnce({
      photos: [picture(2)],
      skipped: 0,
      failed: 0,
    });
    click(one("ai-composer-attach"));
    await settle();
    expect(one("ai-composer-pictures-status")).toBeNull();
  });

  test("a composer that mounts after a failed question puts its pictures back", async () => {
    renderHarness([
      { id: "q1", role: "user", text: "What is this?", pictures: ["data:a"] },
      { id: "a1", role: "assistant", state: "failed", error: "imagesUnsupported" },
    ]);
    await settle();
    expect(latest?.pictures).toEqual(["data:a"]);
  });

  test("restore puts a waiting question's pictures beside the composer's own, as many as fit", async () => {
    renderHarness();
    mocks.coachChatChoosePictures.mockResolvedValueOnce({
      photos: [picture(1)],
      skipped: 0,
      failed: 0,
    });
    click(one("ai-composer-attach"));
    await settle();
    act(() => latest?.restore(["data:w1", "data:w2", "data:w3"]));
    expect(latest?.pictures).toEqual([picture(1).dataUrl, "data:w1", "data:w2"]);
    expect(one("ai-composer-pictures-status")?.textContent).toBe("Coach.ChatPictures.Skipped:1");
  });
});

describe("composer pictures outlive the composer", () => {
  test("pictures are still there after the composer was away, and can be removed", async () => {
    mocks.coachChatChoosePictures.mockResolvedValueOnce({
      photos: [picture(1), picture(2)],
      skipped: 0,
      failed: 0,
    });
    renderHarness();
    click(one("ai-composer-attach"));
    await settle();
    leave();
    expect(all("ai-composer-picture")).toHaveLength(0);
    renderHarness();
    expect(all("ai-composer-picture")).toHaveLength(2);
    click(removeButtons()[0]);
    expect(latest?.pictures).toEqual([picture(2).dataUrl]);
  });

  test("a picture still being read when the composer goes away is added, and Send waits for it", async () => {
    const pending = deferred<{ photos: { dataUrl: string }[]; skipped: number; failed: number }>();
    mocks.coachChatChoosePictures.mockReturnValueOnce(pending.promise);
    renderHarness();
    click(one("ai-composer-attach"));
    leave();
    renderHarness();
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    leave();
    await act(async () => {
      pending.resolve({ photos: [picture(1)], skipped: 0, failed: 0 });
      await pending.promise;
    });
    renderHarness();
    expect(latest?.busy).toBe(false);
    expect(latest?.pictures).toEqual([picture(1).dataUrl]);
  });

  test("another conversation opened while the composer is away drops a picture being read", async () => {
    const pending = deferred<{ photos: { dataUrl: string }[]; skipped: number; failed: number }>();
    mocks.coachChatChoosePictures.mockReturnValueOnce(pending.promise);
    renderHarness();
    click(one("ai-composer-attach"));
    leave();
    store.set(conversationAtom, { id: "conversation-2", messages: [] });
    await act(async () => {
      pending.resolve({ photos: [picture(1)], skipped: 0, failed: 0 });
      await pending.promise;
    });
    renderHarness([], "conversation-2");
    expect(latest?.pictures).toEqual([]);
    expect(latest?.busy).toBe(false);
  });

  test("a send drops a picture still being read, and what it would have said", async () => {
    const late = deferred<{ photos: { dataUrl: string }[]; skipped: number; failed: number }>();
    mocks.coachChatChoosePictures.mockReturnValueOnce(late.promise);
    renderHarness();
    click(one("ai-composer-attach"));
    act(() => latest?.clear());
    await act(async () => {
      late.resolve({ photos: [picture(1)], skipped: 1, failed: 0 });
      await late.promise;
    });
    expect(latest?.pictures).toEqual([]);
    expect(latest?.status).toBeNull();

    let fail!: (cause: unknown) => void;
    mocks.coachChatChoosePictures.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    click(one("ai-composer-attach"));
    act(() => latest?.clear());
    await act(async () => fail(new CoachCommandError("photoUnreadable")));
    expect(latest?.status).toBeNull();
    expect(latest?.busy).toBe(false);
  });

  test("a picture that could not be read while the composer was away says so on return", async () => {
    let fail!: (cause: unknown) => void;
    mocks.coachChatChoosePictures.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    renderHarness();
    click(one("ai-composer-attach"));
    leave();
    await act(async () => fail(new CoachCommandError("photoUnreadable")));
    renderHarness();
    expect(latest?.busy).toBe(false);
    expect(one("ai-composer-pictures-status")?.textContent).toBe("Picture.Error.PhotoUnreadable");
  });

  test("a waiting question replaces the pictures a failed one gave back, not ones attached since", async () => {
    const failed: Message[] = [
      { id: "q1", role: "user", text: "What is this?", pictures: [picture(1).dataUrl] },
      { id: "a1", role: "assistant", state: "failed", error: "providerFailure" },
    ];
    renderHarness(failed);
    expect(latest?.pictures).toEqual([picture(1).dataUrl]);
    act(() => latest?.restore(["data:w1"]));
    expect(latest?.pictures).toEqual(["data:w1"]);

    // The same picture, removed and attached again by the player, stays.
    leave();
    store = createStore();
    renderHarness(failed);
    click(removeButtons()[0]);
    mocks.coachChatChoosePictures.mockResolvedValueOnce({
      photos: [picture(1)],
      skipped: 0,
      failed: 0,
    });
    click(one("ai-composer-attach"));
    await settle();
    act(() => latest?.restore(["data:w1"]));
    expect(latest?.pictures).toEqual([picture(1).dataUrl, "data:w1"]);
  });

  test("a failed question's pictures count as the player's own once one is removed or added", async () => {
    const failed: Message[] = [
      { id: "q1", role: "user", text: "What is this?", pictures: ["data:a", "data:b"] },
      { id: "a1", role: "assistant", state: "failed", error: "providerFailure" },
    ];
    renderHarness(failed);
    click(removeButtons()[0]);
    act(() => latest?.restore(["data:w1"]));
    expect(latest?.pictures).toEqual(["data:b", "data:w1"]);

    leave();
    store = createStore();
    renderHarness(failed);
    mocks.coachChatChoosePictures.mockResolvedValueOnce({
      photos: [picture(1)],
      skipped: 0,
      failed: 0,
    });
    click(one("ai-composer-attach"));
    await settle();
    act(() => latest?.restore([]));
    expect(latest?.pictures).toEqual(["data:a", "data:b", picture(1).dataUrl]);
  });

  test("a waiting question that came back keeps a failed question's pictures out", () => {
    const failed: Message[] = [
      { id: "q1", role: "user", text: "What is this?", pictures: [picture(1).dataUrl] },
      { id: "a1", role: "assistant", state: "failed", error: "providerFailure" },
    ];
    renderHarness();
    act(() => {
      store.set(conversationAtom, { id: "conversation-1", messages: failed });
      latest?.restore([]);
    });
    expect(latest?.pictures).toEqual([]);
  });

  test("a failed question's pictures, once removed, do not come back with the composer", async () => {
    const failed: Message[] = [
      { id: "q1", role: "user", text: "What is this?", pictures: ["data:a"] },
      { id: "a1", role: "assistant", state: "failed", error: "providerFailure" },
    ];
    renderHarness(failed);
    expect(latest?.pictures).toEqual(["data:a"]);
    click(removeButtons()[0]);
    leave();
    renderHarness(failed);
    expect(latest?.pictures).toEqual([]);
  });
});
