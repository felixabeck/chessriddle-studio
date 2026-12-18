import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { chooseSelectOption } from "@/tests/select";
import type { TrainingVoice } from "./useTrainingVoice";

const mocks = vi.hoisted(() => ({ change: vi.fn() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "de-DE" } }),
}));
vi.mock("@/state/chessRiddleTrainingSettings", async (original) => ({
  ...(await original<typeof import("@/state/chessRiddleTrainingSettings")>()),
  trainingSettings: { change: mocks.change },
}));
import TrainingVoiceControls from "./TrainingVoiceControls";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const voice: TrainingVoice = {
  enabled: true,
  speed: 100,
  index: 2,
  count: 3,
  playing: false,
  failed: null,
  englishFallback: false,
  ownsMoveKeys: true,
  toggle: vi.fn(),
  togglePlaying: vi.fn(),
  goTo: vi.fn(),
};
let root: Root;
let host: HTMLElement;
let restoreScroll: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  restoreScroll = stubScrollIntoView();
  installMatchMediaStub();
  installResizeObserverStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  restoreScroll();
});
const render = (state: Partial<TrainingVoice> = {}) =>
  act(async () =>
    root.render(
      <MantineProvider env="test">
        <TrainingVoiceControls voice={{ ...voice, ...state }} />
      </MantineProvider>,
    ),
  );
const button = (name: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="Training.Voice.${name}"]`)!;

test("previous and next speak the neighbouring announcement and stop at the ends", async () => {
  await render();
  await act(async () => button("Previous").click());
  await act(async () => button("Next").click());
  expect(vi.mocked(voice.goTo).mock.calls).toEqual([[1], [3]]);
  await render({ index: 0 });
  expect([button("Previous").disabled, button("Next").disabled]).toEqual([true, false]);
  await render({ index: 3 });
  expect([button("Previous").disabled, button("Next").disabled]).toEqual([false, true]);
});

test("play becomes pause while the voice reads", async () => {
  await render();
  await act(async () => button("Play").click());
  await render({ playing: true });
  expect(button("Play")).toBeNull();
  await act(async () => button("Pause").click());
  expect(voice.togglePlaying).toHaveBeenCalledTimes(2);
});

test("a chosen speed is saved to the account", async () => {
  await render();
  const speed = host.querySelector<HTMLInputElement>('input[aria-label="Training.Voice.Speed"]')!;
  expect(speed.value).toBe("1×");
  await chooseSelectOption(speed, "1,25×");
  expect(mocks.change).toHaveBeenCalledExactlyOnceWith({ voiceSpeed: 125 });
});

test("the row says why the voice is silent or speaks English", async () => {
  await render({ englishFallback: true });
  expect(host.textContent).toContain("Training.Voice.English");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await render({ englishFallback: true, failed: "download" });
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Training.Voice.DownloadFailed");
  await render({ failed: "playback" });
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Training.Voice.Failed");
});
