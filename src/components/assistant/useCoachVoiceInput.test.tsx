import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { mutate } from "swr";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { VoiceInput } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  listen: vi.fn(),
  unlisten: vi.fn(),
  speechInstalled: vi.fn(),
  voiceInputCancel: vi.fn(async () => true),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    speechInstalled: mocks.speechInstalled,
    voiceInputStart: async () => null,
    voiceInputStop: async () => true,
    voiceInputCancel: mocks.voiceInputCancel,
  },
  tauriSubscriptions: { voiceInput: mocks.listen },
}));
vi.mock("@/platform/native", () => ({ platform: () => "linux", warn: vi.fn() }));
vi.mock("@/hooks/useProgress", () => ({
  useProgress: () => ({ progress: 0, finished: false, isActive: false, item: null }),
}));
vi.mock("@/utils/coach/speechCatalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/coach/speechCatalog")>()),
  getSpeechCatalog: async () => [
    { kind: "helper", id: "helper-linux", os: "linux", version: "1", protocol: 1, sha256: "a" },
    {
      kind: "recognizer",
      id: "recognizer",
      sha256: "b",
      size: 1,
      credit: { author: "A", website: "https://e.com", license: { name: "MIT", url: "" } },
    },
  ],
}));

const { useCoachVoiceInput } = await import("./useCoachVoiceInput");
const { startVoiceInput, voiceInputAtom } = await import("./coachVoiceInput");

const HELPER = { id: "helper-linux", sha256: "a" };
const RECOGNIZER = { id: "recognizer", sha256: "b" };

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let store: ReturnType<typeof createStore>;
let host: HTMLDivElement;
let root: Root;
let askedByVoice: () => boolean;
let active: boolean;
let type: (draft: string) => void;

function Probe({ conversationId, initial }: { conversationId: string; initial: string }) {
  const [draft, setDraft] = useState(initial);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const voice = useCoachVoiceInput({ draft, setDraft, inputRef, conversationId });
  askedByVoice = voice.askedByVoice;
  active = voice.control.active;
  type = setDraft;
  return (
    <>
      <textarea ref={inputRef} value={draft} onChange={() => {}} />
      {voice.control.button}
      {voice.control.status}
    </>
  );
}

function render(conversationId = "c1", initial = "") {
  act(() =>
    root.render(
      <Provider store={store}>
        <MantineProvider>
          <Probe conversationId={conversationId} initial={initial} />
        </MantineProvider>
      </Provider>,
    ),
  );
}

const microphone = () =>
  host.querySelector('[data-testid="coach-voice-input"]') as HTMLButtonElement;
const field = () => host.querySelector("textarea") as HTMLTextAreaElement;

/** Starts a session and returns its id. */
async function record(): Promise<string> {
  await act(() => startVoiceInput(store, Promise.resolve()));
  const status = store.get(voiceInputAtom);
  if (status.kind === "idle") throw new Error("no session");
  return status.sessionId;
}

function send(sessionId: string, kind: VoiceInput["kind"]) {
  const listener = mocks.listen.mock.calls.at(-1)?.[0] as (event: { payload: VoiceInput }) => void;
  act(() => listener({ payload: { sessionId, kind } }));
}

const text = (value: string): VoiceInput["kind"] => ({
  type: "ended",
  outcome: { type: "text", text: value },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listen.mockResolvedValue(mocks.unlisten);
  mocks.speechInstalled.mockResolvedValue([HELPER, RECOGNIZER]);
  store = createStore();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("useCoachVoiceInput", () => {
  test("recognized text goes into the draft at the cursor", async () => {
    render("c1", "Erst dann");
    act(() => field().focus());
    field().setSelectionRange(4, 4);
    // The microphone button takes the focus; the cursor stays where it was.
    act(() => microphone().focus());
    const id = await record();
    send(id, text("Sf3"));
    expect(field().value).toBe("Erst Sf3 dann");
  });

  test("recognized text goes to the end of a draft whose field had no focus yet", async () => {
    render("c1", "What about the endgame?");
    act(() => microphone().focus());
    const id = await record();
    // What a field reports when it was just mounted.
    field().setSelectionRange(0, 0);
    send(id, text("And the opening?"));
    expect(field().value).toBe("What about the endgame? And the opening?");
  });

  test("a question counts as asked by voice until its draft is empty, also after an edit", async () => {
    render();
    expect(askedByVoice()).toBe(false);
    send(await record(), text("Was spielt man nach e fünf?"));
    act(() => type("Was spielt man nach e5?"));
    expect(askedByVoice()).toBe(true);
    act(() => type(""));
    expect(askedByVoice()).toBe(false);
  });

  test("it shows recording only once sound arrives", async () => {
    render();
    const id = await record();
    expect(host.querySelector('[data-testid="coach-voice-input-recording"]')).toBeNull();
    send(id, { type: "level", level: 0.3 });
    expect(host.querySelector('[data-testid="coach-voice-input-recording"]')).not.toBeNull();
  });

  test("Enter must not send from opening the microphone until the text is there", async () => {
    render();
    expect(active).toBe(false);
    const id = await record();
    expect(store.get(voiceInputAtom).kind).toBe("starting");
    expect(active).toBe(true);
    send(id, { type: "level", level: 0.3 });
    expect(active).toBe(true);
    send(id, { type: "recognizing" });
    expect(active).toBe(true);
    send(id, text("Sf3"));
    expect(active).toBe(false);
  });

  test("the request for the recognizer stays until it is there", async () => {
    const request = () => host.querySelector('[data-testid="coach-voice-input-downloads"]');
    render();
    mocks.speechInstalled.mockResolvedValue([HELPER]);
    await act(() => startVoiceInput(store, Promise.resolve()));
    // A shared list that is wrong does not count, nor does typing look again and again.
    await act(async () => mutate("speech_installed", [HELPER, RECOGNIZER], { revalidate: false }));
    expect(request()).not.toBeNull();
    mocks.speechInstalled.mockClear();
    act(() => type("And"));
    act(() => type("And now?"));
    expect(mocks.speechInstalled).not.toHaveBeenCalled();
    await act(async () => mutate("speech_installed"));
    expect(request()).not.toBeNull();

    mocks.speechInstalled.mockResolvedValue([HELPER, RECOGNIZER]);
    await act(async () => mutate("speech_installed"));
    await vi.waitFor(() => expect(request()).toBeNull());
    // The next click records; nothing starts by itself.
    expect(store.get(voiceInputAtom).kind).toBe("idle");
  });

  test("another conversation cancels the recording and drops its text", async () => {
    render("c1");
    const id = await record();
    render("c2");
    await vi.waitFor(() => expect(mocks.voiceInputCancel).toHaveBeenCalledWith(id));
    send(id, text("zu spät"));
    expect(field().value).toBe("");
  });

  test("closing the Coach cancels the recording and ends the subscription", async () => {
    render();
    const id = await record();
    act(() => root.render(null));
    await vi.waitFor(() => expect(mocks.voiceInputCancel).toHaveBeenCalledWith(id));
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
  });
});
