import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { SpeechVoiceEntry } from "@/utils/coach/speechCatalog";

const mocks = vi.hoisted(() => ({
  speechInstalled: vi.fn(),
  installSpeechEntry: vi.fn(),
  cancelDownloadJob: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { name?: string }) => (values?.name ? `${key} ${values.name}` : key),
    i18n: { language: "en-US" },
  }),
}));
vi.mock("@/platform/tauri", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/tauri")>()),
  tauri: { speechInstalled: mocks.speechInstalled },
}));
vi.mock("@/platform/native", () => ({ platform: () => "linux", warn: vi.fn() }));
vi.mock("@/hooks/downloadJobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/downloadJobs")>()),
  cancelDownloadJob: mocks.cancelDownloadJob,
}));
vi.mock("@/hooks/useProgress", () => ({
  useProgress: () => ({ progress: 0, finished: false, isActive: false, item: null }),
}));
vi.mock("@/utils/coach/speechCatalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/coach/speechCatalog")>()),
  installSpeechEntry: mocks.installSpeechEntry,
}));

const { coachVoicesAtom } = await import("@/state/atoms");
const { offerVoice, voiceOfferAtom } = await import("./coachReading");
const { CoachVoiceOffer } = await import("./CoachVoiceOffer");
const { useInstalledSpeech } = await import("./SpeechDownloads");

/** Reads the installed list again, as another list does after its install. */
let reload: () => Promise<unknown>;
function Elsewhere() {
  const installed = useInstalledSpeech();
  reload = () => installed.mutate();
  return null;
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const voice = (name: string): SpeechVoiceEntry => ({
  kind: "voice",
  id: `voice-${name}`,
  language: "en-US",
  gender: "male",
  name,
  size: 1024,
  sha256: name,
  signature: "s",
  downloadLink: "https://example.com/a",
  credit: {
    author: "A",
    website: "https://example.com",
    license: { name: "CC0", url: "https://example.com/l" },
  },
});
const JOE = voice("Joe");
const NORMAN = voice("Norman");

let root: Root;
let host: HTMLDivElement;
let store: ReturnType<typeof createStore>;

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.speechInstalled.mockResolvedValue([NORMAN]);
  store = createStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SWRConfig value={{ provider: () => new Map() }}>
          <MantineProvider>
            <Elsewhere />
            <CoachVoiceOffer />
          </MantineProvider>
        </SWRConfig>
      </Provider>,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const offer = (picked = JOE) =>
  act(async () => offerVoice(store, { language: "en", voice: picked, current: NORMAN }));
const shown = () => host.querySelector('[data-testid="coach-voice-offer"]');
const click = (label: string) =>
  act(async () =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click(),
  );

test("a missing voice is offered, and Keep leaves the voice as it was", async () => {
  await offer();
  expect(shown()).not.toBeNull();
  await click("CoachVoice.KeepVoice Norman");
  expect(shown()).toBeNull();
  expect(store.get(voiceOfferAtom)).toBeNull();
  expect(store.get(coachVoicesAtom)).toEqual({});
});

test("Install takes the voice once it is there, and cannot be declined meanwhile", async () => {
  let done = () => {};
  mocks.installSpeechEntry.mockReturnValue(new Promise<void>((resolve) => (done = resolve)));
  await offer();
  await click("Common.Install");
  expect(mocks.installSpeechEntry).toHaveBeenCalledWith(JOE);
  expect(host.textContent).not.toContain("CoachVoice.KeepVoice");
  expect(store.get(coachVoicesAtom)).toEqual({});

  mocks.speechInstalled.mockResolvedValue([NORMAN, JOE]);
  await act(async () => done());
  await vi.waitFor(() => expect(store.get(coachVoicesAtom)).toEqual({ en: JOE.id }));
  expect(shown()).toBeNull();
});

test("cancelling the download leads back to the choice, with the voice as it was", async () => {
  let cancel = (_: Error) => {};
  mocks.installSpeechEntry.mockReturnValue(new Promise((_, reject) => (cancel = reject)));
  mocks.cancelDownloadJob.mockImplementation(async () => {
    cancel(new Error("cancelled"));
    return { clearedGeneration: null };
  });
  await offer();
  await click("Common.Install");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Common.Cancel"]')!.click(),
  );
  expect(mocks.cancelDownloadJob).toHaveBeenCalledWith("speech:voice-Joe", "Common.Error");
  await click("CoachVoice.KeepVoice Norman");
  expect(shown()).toBeNull();
  expect(store.get(coachVoicesAtom)).toEqual({});
});

test("an offered voice installed elsewhere takes over", async () => {
  await offer();
  mocks.speechInstalled.mockResolvedValue([NORMAN, JOE]);
  await act(async () => reload());
  await vi.waitFor(() => expect(store.get(coachVoicesAtom)).toEqual({ en: JOE.id }));
  expect(shown()).toBeNull();
});

test("a failed download changes nothing and can be tried again or declined", async () => {
  mocks.installSpeechEntry.mockRejectedValue(new Error("offline"));
  await offer();
  await click("Common.Install");
  await vi.waitFor(() => expect(host.textContent).toContain("CoachVoice.KeepVoice Norman"));
  expect(host.textContent).toContain("Common.Install");
  expect(store.get(coachVoicesAtom)).toEqual({});
});

test("an installed voice takes over at once, without an offer", async () => {
  await act(async () => root.render(null));
  mocks.speechInstalled.mockResolvedValue([NORMAN, JOE]);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SWRConfig value={{ provider: () => new Map() }}>
          <MantineProvider>
            <CoachVoiceOffer />
          </MantineProvider>
        </SWRConfig>
      </Provider>,
    ),
  );
  await offer();
  expect(shown()).toBeNull();
  expect(store.get(coachVoicesAtom)).toEqual({ en: JOE.id });
});
