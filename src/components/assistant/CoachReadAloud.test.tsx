import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PersonalAnswerMessage } from "@/state/personalCoach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { LINUX_SPEECH_HELPER as HELPER, signedDownload } from "@/tests/speechCatalog";
import type { SpeechCatalogEntry } from "@/utils/coach/speechCatalog";

const mocks = vi.hoisted(() => ({
  speechInstalled: vi.fn(),
  speechPlay: vi.fn(),
  getSpeechCatalog: vi.fn(),
  installSpeechEntry: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@/platform/tauri", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/tauri")>()),
  tauri: {
    speechInstalled: mocks.speechInstalled,
    speechDetectLanguage: async () => "en",
    speechPlay: mocks.speechPlay,
    speechPlaybackControl: async () => true,
  },
  tauriSubscriptions: { speechPlayback: async () => () => {} },
}));
vi.mock("@/platform/native", () => ({ platform: () => "linux", warn: mocks.warn }));
vi.mock("@/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/i18n")>()),
  translationFor: async () => (key: string) => key,
}));
vi.mock("@/hooks/useProgress", () => ({
  useProgress: () => ({ progress: 0, finished: false, isActive: false, item: null }),
}));
vi.mock("@/utils/coach/speechCatalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/coach/speechCatalog")>()),
  getSpeechCatalog: mocks.getSpeechCatalog,
  installSpeechEntry: mocks.installSpeechEntry,
}));

const { coachReadingAtom, stopReading } = await import("./coachReading");
const { voiceInputAtom } = await import("./coachVoiceInput");
const { CoachReadAloud } = await import("./CoachReadAloud");
const { SpeechDownloads, useInstalledSpeech } = await import("./SpeechDownloads");
const { useCoachReading } = await import("./useCoachReading");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const VOICE: SpeechCatalogEntry = {
  kind: "voice",
  id: "voice-en",
  language: "en",
  gender: "male",
  name: "Norman",
  sha256: "b",
  credit: {
    author: "A",
    website: "https://example.com",
    license: { name: "CC0", url: "https://example.com/l" },
  },
  ...signedDownload,
};
const ANSWER: PersonalAnswerMessage = {
  id: "a1",
  role: "assistant",
  text: "",
  state: "completed",
  segments: [{ type: "text", text: "It is simple." }],
};

let root: Root;
let host: HTMLDivElement;
let store: ReturnType<typeof createStore>;
/** Ends the install that runs. */
let finishInstall: () => void;

/** Settings → AI beside the Coach: reads the installed list again after its own installs. */
let reloadInstalled: () => Promise<unknown>;
function Settings() {
  const installed = useInstalledSpeech();
  reloadInstalled = () => installed.mutate();
  return null;
}
const swrCache = { provider: () => new Map() };

/** The Coach with two answers in its conversation, as far as reading goes. */
function Conversation({ id }: { id: string }) {
  useCoachReading(id, []);
  if (id !== "c1") return null;
  return [ANSWER, { ...ANSWER, id: "a2" }].map((message) => (
    <div key={message.id} id={message.id}>
      <CoachReadAloud message={message} question={null} />
    </div>
  ));
}
const show = (id: string) =>
  act(async () =>
    root.render(
      <Provider store={store}>
        <SWRConfig value={swrCache}>
          <MantineProvider>
            <Settings />
            <Conversation id={id} />
          </MantineProvider>
        </SWRConfig>
      </Provider>,
    ),
  );
const button = (id = "a1") =>
  host.querySelector<HTMLButtonElement>(`#${id} [data-testid="coach-read-aloud-start"]`)!;
const downloads = (id = "a1") =>
  host.querySelector(`#${id} [data-testid="coach-read-aloud-downloads"]`);

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.getSpeechCatalog.mockResolvedValue([HELPER, VOICE]);
  mocks.speechInstalled.mockResolvedValue([HELPER]);
  mocks.speechPlay.mockResolvedValue(null);
  mocks.installSpeechEntry.mockReturnValue(
    new Promise<void>((resolve) => {
      finishInstall = () => {
        mocks.speechInstalled.mockResolvedValue([HELPER, VOICE]);
        resolve();
      };
    }),
  );
  store = createStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await show("c1");
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** Read was clicked, and the voice it needs is being installed. */
async function installing() {
  await act(async () => button().click());
  await vi.waitFor(() => expect(downloads()).not.toBeNull());
  await act(async () =>
    [...downloads()!.querySelectorAll("button")]
      .find((element) => element.textContent === "Common.Install")!
      .click(),
  );
  expect(mocks.installSpeechEntry).toHaveBeenCalledWith(VOICE);
}

test("the answer is read once the voice it needs is installed", async () => {
  await installing();
  await act(async () => finishInstall());
  await vi.waitFor(() => expect(mocks.speechPlay).toHaveBeenCalledTimes(1));
  expect(downloads()).toBeNull();
});

test("another conversation opened during the install ends the wish to read", async () => {
  await installing();
  await show("c2");
  await act(async () => finishInstall());
  await show("c1");
  // Back again: nothing is missing any more, and nothing is read.
  await vi.waitFor(() => expect(downloads()).toBeNull());
  expect(store.get(coachReadingAtom)).toBeNull();
  expect(mocks.speechPlay).not.toHaveBeenCalled();
});

test("a new question during the install ends the wish; the download row stays until it is done", async () => {
  await installing();
  // What sending a question does.
  act(() => stopReading(store));
  expect(downloads()).not.toBeNull();
  await act(async () => finishInstall());
  await vi.waitFor(() => expect(downloads()).toBeNull());
  expect(store.get(coachReadingAtom)).toBeNull();
  expect(mocks.speechPlay).not.toHaveBeenCalled();
});

test("another answer asked for meanwhile is the one read, not the one that began the install", async () => {
  await installing();
  await act(async () => button("a2").click());
  await vi.waitFor(() => expect(downloads("a2")).not.toBeNull());
  expect(downloads()).toBeNull();
  await act(async () => finishInstall());
  await vi.waitFor(() => expect(mocks.speechPlay).toHaveBeenCalledTimes(1));
  expect(store.get(coachReadingAtom)?.messageId).toBe("a2");
  expect(downloads("a2")).toBeNull();
});

test("an answer asked for while the install ends is read as well", async () => {
  await installing();
  // Its own look at the installed list is from before the end of the install.
  let answerOld = () => {};
  mocks.speechInstalled.mockReturnValueOnce(
    new Promise((resolve) => (answerOld = () => resolve([HELPER]))),
  );
  await act(async () => button("a2").click());
  await act(async () => finishInstall());
  expect(mocks.speechPlay).not.toHaveBeenCalled();
  await act(async () => answerOld());
  await vi.waitFor(() => expect(mocks.speechPlay).toHaveBeenCalledTimes(1));
  expect(store.get(coachReadingAtom)?.messageId).toBe("a2");
});

test("the answer waits until everything it needs is installed", async () => {
  mocks.speechInstalled.mockResolvedValue([]);
  await act(async () => reloadInstalled());
  await act(async () => button().click());
  await vi.waitFor(() => expect(downloads()).not.toBeNull());
  mocks.speechInstalled.mockResolvedValue([HELPER]);
  await act(async () => reloadInstalled());
  // Still the same request: nothing was tried again for the helper alone.
  expect(downloads()!.querySelectorAll('[data-testid="speech-entry-row"]')).toHaveLength(2);
  expect(store.get(coachReadingAtom)).toBeNull();
  mocks.speechInstalled.mockResolvedValue([HELPER, VOICE]);
  await act(async () => reloadInstalled());
  await vi.waitFor(() => expect(mocks.speechPlay).toHaveBeenCalledTimes(1));
});

test("an installed list from before a removal does not count as the download", async () => {
  mocks.speechInstalled.mockResolvedValue([HELPER, VOICE]);
  await act(async () => reloadInstalled());
  // Removed outside Studio: the list in the cache still has the voice.
  mocks.speechInstalled.mockClear();
  mocks.speechInstalled.mockResolvedValue([HELPER]);
  await act(async () => button().click());
  await vi.waitFor(() => expect(downloads()).not.toBeNull());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(downloads()).not.toBeNull();
  // Nothing asks again and again: the answer, its row and the shared list each looked, the row
  // once more for the list's change.
  expect(mocks.speechInstalled.mock.calls.length).toBeLessThanOrEqual(4);
  expect(store.get(coachReadingAtom)).toBeNull();
});

/** The request for the voice alone, with its own `onReady`. */
const showDownloads = (onReady: () => void) =>
  act(async () =>
    root.render(
      <SWRConfig value={swrCache}>
        <MantineProvider>
          <SpeechDownloads label="Needed" entries={[VOICE]} onReady={onReady} testId="needed" />
        </MantineProvider>
      </SWRConfig>,
    ),
  );

test("a look at the installed list that ends after its request has gone settles nothing", async () => {
  const onReady = vi.fn();
  const looks: (() => void)[] = [];
  mocks.speechInstalled.mockImplementation(
    () => new Promise((resolve) => looks.push(() => resolve([HELPER, VOICE]))),
  );
  await showDownloads(onReady);
  act(() => root.render(null));
  await act(async () => looks.forEach((end) => end()));
  expect(looks.length).toBeGreaterThan(0);
  expect(onReady).not.toHaveBeenCalled();
});

test("a look at the installed list that fails settles nothing", async () => {
  const onReady = vi.fn();
  mocks.speechInstalled.mockRejectedValue(new Error("disk"));
  await showDownloads(onReady);
  await vi.waitFor(() => expect(mocks.warn).toHaveBeenCalled());
  expect(onReady).not.toHaveBeenCalled();
});

test("a voice installed in the settings reads the answer that waits for it", async () => {
  await act(async () => button().click());
  await vi.waitFor(() => expect(downloads()).not.toBeNull());
  mocks.speechInstalled.mockResolvedValue([HELPER, VOICE]);
  await act(async () => reloadInstalled());
  await vi.waitFor(() => expect(mocks.speechPlay).toHaveBeenCalledTimes(1));
  expect(downloads()).toBeNull();
});

test("Read waits while a question is dictated", async () => {
  for (const status of [
    { kind: "starting", sessionId: "s" },
    { kind: "recording", sessionId: "s", level: 0, startedAt: 0 },
    { kind: "recognizing", sessionId: "s" },
  ] as const) {
    act(() => store.set(voiceInputAtom, status));
    expect(button().disabled).toBe(true);
  }
  act(() => store.set(voiceInputAtom, { kind: "idle" }));
  expect(button().disabled).toBe(false);
});
