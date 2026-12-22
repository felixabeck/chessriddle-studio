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
vi.mock("@/components/assistant/coachReading", () => ({ speechCatalog: mocks.speechCatalog }));
vi.mock("@/components/assistant/SpeechEntryCard", () => ({
  SpeechEntryCard: ({ entry }: { entry: { id: string } }) => (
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

test("lists this system's helper, then the recognizer, then the voices", async () => {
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
  mocks.speechInstalled.mockResolvedValue([]);
  await render();
  await vi.waitFor(() =>
    expect([...host.querySelectorAll('[data-testid="entry"]')].map((e) => e.textContent)).toEqual([
      "helper-linux",
      "recognizer",
      "voice-de",
    ]),
  );
});
