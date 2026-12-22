import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { CatalogVerificationError } from "@/utils/signedCatalog";

const mocks = vi.hoisted(() => ({
  speechInstalled: vi.fn(),
  speechCatalog: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@/platform/tauri", () => ({ tauri: { speechInstalled: mocks.speechInstalled } }));
vi.mock("@/platform/native", () => ({ platform: () => "linux", warn: vi.fn() }));
vi.mock("@/components/assistant/coachReading", () => ({
  speechCatalog: mocks.speechCatalog,
  offerVoice: vi.fn(),
}));
vi.mock("@/components/assistant/CoachVoiceOffer", () => ({ CoachVoiceOffer: () => null }));
vi.mock("@/components/assistant/SpeechEntryRow", () => ({
  SpeechEntryRow: ({ entry }: { entry: { id: string } }) => (
    <div data-testid="entry">{entry.id}</div>
  ),
}));

const { CoachVoiceDownloads, CoachVoiceSelect } = await import("./CoachVoiceSettings");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(children = <CoachVoiceDownloads />) {
  await act(async () =>
    root.render(
      // A cache of its own per render: what one test loaded is not the next one's.
      <SWRConfig value={{ provider: () => new Map() }}>
        <MantineProvider>{children}</MantineProvider>
      </SWRConfig>,
    ),
  );
}

test("a failed listing of the installed voices says so instead of loading forever", async () => {
  mocks.speechCatalog.mockResolvedValue([]);
  mocks.speechInstalled.mockRejectedValue(new Error("unreadable"));
  await render();
  await vi.waitFor(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "CoachVoice.InstalledUnavailable",
    ),
  );
  expect(host.querySelector('[role="status"]')).toBeNull();
});

test.each([
  ["loaded", new Error("offline"), "CoachVoice.CatalogUnavailable"],
  ["verified", new CatalogVerificationError("signature"), "CoachVoice.CatalogUnverified"],
])("the voice row says so when the list of voices cannot be %s", async (_, error, text) => {
  mocks.speechCatalog.mockRejectedValue(error);
  await render(<CoachVoiceSelect />);
  await vi.waitFor(() => expect(host.querySelector("p")?.textContent).toBe(text));
});

test("the voice row says so when the installed voices cannot be read", async () => {
  mocks.speechCatalog.mockResolvedValue([]);
  mocks.speechInstalled.mockRejectedValue(new Error("unreadable"));
  await render(<CoachVoiceSelect />);
  await vi.waitFor(() =>
    expect(host.querySelector("p")?.textContent).toBe("CoachVoice.InstalledUnavailable"),
  );
});

test("lists this system's helper, the recognizer and the installed voices; the others on request", async () => {
  const signed = {
    size: 1,
    downloadLink: "https://example.com/a",
    sha256: "a".repeat(64),
    signature: "s",
  };
  const credit = {
    author: "A",
    website: "https://e.com",
    license: { name: "CC0", url: "https://e.com/l" },
  };
  mocks.speechCatalog.mockResolvedValue([
    {
      kind: "voice",
      id: "voice-de",
      language: "de",
      gender: "male",
      name: "Thorsten",
      credit,
      ...signed,
    },
    { kind: "voice", id: "voice-fr", language: "fr", name: "SIWIS", credit, ...signed },
    {
      kind: "helper",
      id: "helper-windows",
      os: "windows",
      version: "1.0.0",
      protocol: 1,
      ...signed,
    },
    { kind: "helper", id: "helper-linux", os: "linux", version: "1.0.0", protocol: 1, ...signed },
    { kind: "recognizer", id: "recognizer", name: "Whisper", credit, ...signed },
  ]);
  mocks.speechInstalled.mockResolvedValue([{ id: "voice-de", sha256: signed.sha256 }]);
  await render();
  const listed = () =>
    [...host.querySelectorAll('[data-testid="entry"]')].map((entry) => entry.textContent);
  await vi.waitFor(() => expect(listed()).toEqual(["helper-linux", "recognizer", "voice-de"]));
  await act(async () => host.querySelector("button")!.click());
  expect(listed()).toEqual(["helper-linux", "recognizer", "voice-de", "voice-fr"]);
  expect(host.querySelector("button")).toBeNull();
});
