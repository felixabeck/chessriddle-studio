import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PersonalMessage } from "@/state/personalCoach";

const mocks = vi.hoisted(() => ({
  readAnswer: vi.fn(),
  stopReading: vi.fn(),
  syncReadingSpeed: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
  tauriSubscriptions: { speechPlayback: mocks.listen },
}));
vi.mock("@/platform/native", () => ({ warn: vi.fn() }));
// The reading itself is replaced: the hook decides when to read and stop, not how.
vi.mock("./coachReading", async () => {
  const { atom } = await import("jotai");
  return {
    coachReadingAtom: atom(null),
    voiceQuestionIdsAtom: atom(new Set<string>()),
    applyPlaybackEvent: vi.fn(),
    shouldReadAloud: (preference: string, askedByVoice: boolean) =>
      preference === "always" || (preference === "voice" && askedByVoice),
    readAnswer: mocks.readAnswer,
    stopReading: mocks.stopReading,
    syncReadingSpeed: mocks.syncReadingSpeed,
    speechCatalog: vi.fn(),
    speechReadiness: vi.fn(),
  };
});

const { coachReadAloudAtom, coachVoiceSpeedAtom } = await import("@/state/atoms");
const { coachReadingAtom, voiceQuestionIdsAtom } = await import("./coachReading");
const { voiceInputAtom } = await import("./coachVoiceInput");
const { useCoachReading } = await import("./useCoachReading");

const question = (id: string, text = "Welcher Zug?"): PersonalMessage => ({
  id,
  role: "user",
  text,
});
const answer = (id: string): PersonalMessage => ({
  id,
  role: "assistant",
  text: "",
  state: "completed",
  segments: [{ type: "text", text: "Sf3 ist gut." }],
});

let store: ReturnType<typeof createStore>;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Probe({ id, list }: { id: string; list: PersonalMessage[] }) {
  useCoachReading(id, list);
  return null;
}

/** The hook in a component under `store`, rendered again with new props by `rerender`. */
function mount(conversationId: string, messages: PersonalMessage[]) {
  const root = createRoot(document.createElement("div"));
  const render = (props: { id: string; list: PersonalMessage[] }) =>
    act(() =>
      root.render(
        <Provider store={store}>
          <Probe {...props} />
        </Provider>,
      ),
    );
  render({ id: conversationId, list: messages });
  return { rerender: render, unmount: () => act(() => root.unmount()) };
}

beforeEach(() => {
  store = createStore();
  vi.clearAllMocks();
  mocks.listen.mockResolvedValue(() => {});
});

describe("useCoachReading", () => {
  test("answers there already are not read; one completing afterwards follows the setting", () => {
    const first = [question("q1"), answer("a1")];
    const view = mount("c1", first);
    expect(mocks.readAnswer).not.toHaveBeenCalled();

    // A typed question under the default: not read.
    view.rerender({ id: "c1", list: [...first, question("q2"), answer("a2")] });
    expect(mocks.readAnswer).not.toHaveBeenCalled();

    // A question asked by voice: read, with its question for the language.
    store.set(voiceQuestionIdsAtom, new Set(["q3"]));
    view.rerender({
      id: "c1",
      list: [...first, question("q2"), answer("a2"), question("q3", "Und jetzt?"), answer("a3")],
    });
    expect(mocks.readAnswer).toHaveBeenCalledTimes(1);
    expect(mocks.readAnswer.mock.calls[0][1]).toMatchObject({ id: "a3" });
    expect(mocks.readAnswer.mock.calls[0][2]).toBe("Und jetzt?");
    // Started by the setting, so the transcript does not pull a reader along.
    expect(mocks.readAnswer.mock.calls[0][4]).toBe(true);
  });

  test("Always reads every new answer and Never none", () => {
    store.set(coachReadAloudAtom, "always");
    const view = mount("c1", []);
    view.rerender({ id: "c1", list: [question("q1"), answer("a1")] });
    expect(mocks.readAnswer).toHaveBeenCalledTimes(1);

    store.set(coachReadAloudAtom, "never");
    store.set(voiceQuestionIdsAtom, new Set(["q2"]));
    view.rerender({
      id: "c1",
      list: [question("q1"), answer("a1"), question("q2"), answer("a2")],
    });
    expect(mocks.readAnswer).toHaveBeenCalledTimes(1);
  });

  test.each([
    { kind: "starting", sessionId: "s" },
    { kind: "recording", sessionId: "s", level: 0, startedAt: 0 },
    { kind: "recognizing", sessionId: "s" },
  ] as const)("an answer completing while voice input is $kind is not read", (status) => {
    const first = [question("q1")];
    store.set(voiceQuestionIdsAtom, new Set(["q1", "q2"]));
    const view = mount("c1", first);
    act(() => store.set(voiceInputAtom, status));
    view.rerender({ id: "c1", list: [...first, answer("a1")] });
    expect(mocks.readAnswer).not.toHaveBeenCalled();

    // Nor afterwards; the next answer is read again.
    act(() => store.set(voiceInputAtom, { kind: "idle" }));
    view.rerender({ id: "c1", list: [...first, answer("a1"), question("q2"), answer("a2")] });
    expect(mocks.readAnswer).toHaveBeenCalledTimes(1);
    expect(mocks.readAnswer.mock.calls[0][1]).toMatchObject({ id: "a2" });
  });

  test("another conversation's answers are not read by themselves, and the reading stops", () => {
    store.set(coachReadAloudAtom, "always");
    const view = mount("c1", []);
    view.rerender({ id: "c2", list: [question("q1"), answer("a1")] });
    expect(mocks.readAnswer).not.toHaveBeenCalled();
    expect(mocks.stopReading).toHaveBeenCalled();
  });

  test("a new voice speed is passed on to the reading that runs, and to one that begins to play", () => {
    const view = mount("c1", []);
    act(() => store.set(coachVoiceSpeedAtom, 150));
    expect(mocks.syncReadingSpeed).not.toHaveBeenCalled();
    const reading = {
      jobId: "job",
      messageId: "a1",
      marker: null,
      chunk: null,
      sources: [],
      speed: 1,
      voice: null,
      byItself: false,
    };
    act(() => store.set(coachReadingAtom, { ...reading, status: "preparing" }));
    mocks.syncReadingSpeed.mockClear();
    act(() => store.set(coachReadingAtom, { ...reading, status: "playing" }));
    expect(mocks.syncReadingSpeed).toHaveBeenCalledTimes(1);
    act(() => store.set(coachVoiceSpeedAtom, 300));
    expect(mocks.syncReadingSpeed).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  test("Esc stops a reading, and closing the Coach stops it", () => {
    const view = mount("c1", []);
    act(() => {
      store.set(coachReadingAtom, {
        jobId: "job",
        messageId: "a1",
        status: "playing",
        marker: null,
        chunk: null,
        sources: [],
        speed: 1,
        voice: null,
        byItself: false,
      });
    });
    mocks.stopReading.mockClear();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(mocks.stopReading).toHaveBeenCalledTimes(1);

    mocks.stopReading.mockClear();
    view.unmount();
    expect(mocks.stopReading).toHaveBeenCalled();
  });
});
