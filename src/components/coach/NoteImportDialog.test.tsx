import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ImportedDocument } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  coachPickDocument: vi.fn(),
  showPageTab: vi.fn(),
  gate: { current: "ready" as "ready" | "none" | "failed" },
  chosen: {
    current: { handle: "conn-1", label: "OpenAI" } as { handle: string; label: string } | null,
  },
  connections: { current: 1 },
}));

vi.mock("@/platform/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/native")>()),
  warn: vi.fn(async () => {}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: mocks.showPageTab }),
}));

vi.mock("@/components/panels/coach/AiModelSelection", () => ({
  useAiModelSelection: () => ({
    connectionsState: { status: "ready", connections: [] },
    connections: Array.from({ length: mocks.connections.current }, (_, i) => ({
      handle: `conn-${i + 1}`,
    })),
    reloadConnections: vi.fn(),
    chosen: {
      connection: mocks.chosen.current,
      model: mocks.chosen.current ? { id: "gpt-test", name: "GPT Test" } : null,
      effort: null,
    },
    retryModels: undefined,
  }),
  aiSelectionHint: () => null,
  AiModelButton: () => <div data-testid="mock-model-button" />,
  AiConnectionGate: ({
    children,
    noConnectionText,
  }: {
    children: ReactNode;
    noConnectionText: string;
  }) =>
    mocks.gate.current === "none" ? (
      <div data-testid="mock-gate-none">{noConnectionText}</div>
    ) : mocks.gate.current === "failed" ? (
      <div data-testid="mock-gate-failed" />
    ) : (
      <>{children}</>
    ),
}));

// Every command the dialog calls is recorded, so a test can prove nothing else was sent.
const called: Record<string, true> = {};
const tauriCalls = () => called;
vi.mock("@/platform/tauri", () => ({
  tauri: new Proxy(
    {},
    {
      get: (_target, command: string) => {
        if (command === "then") return undefined;
        return (...args: unknown[]) => {
          called[command] = true;
          if (command === "coachPickDocument") return mocks.coachPickDocument(...args);
          throw new Error(`unexpected command ${command}`);
        };
      },
    },
  ),
}));

const { NoteImportDialog } = await import("./NoteImportDialog");
const { noteImportOpenAtom } = await import("@/state/noteImport");
const { personalCoachNoticeAcceptedAtom } = await import("@/state/personalCoach");
const { assistantDockModeAtom, assistantPanelOpenAtom } = await import("@/state/coachAvailability");
const { MAX_IMPORT_TEXT_BYTES } = await import("@/utils/coach/importParts");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

async function show() {
  store.set(noteImportOpenAtom, true);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <NoteImportDialog />
        </MantineProvider>
      </Provider>,
    ),
  );
  await act(async () => {});
}

const query = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);

async function click(testId: string) {
  const element = query(testId) as HTMLElement | null;
  expect(element).not.toBeNull();
  await act(async () => element!.click());
  await act(async () => {});
}

async function type(testId: string, value: string) {
  const field = query(testId) as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createStore();
  store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
  mocks.gate.current = "ready";
  mocks.chosen.current = { handle: "conn-1", label: "OpenAI" };
  mocks.connections.current = 1;
  mocks.coachPickDocument.mockReset();
  mocks.showPageTab.mockReset();
  for (const command of Object.keys(called)) delete called[command];
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("the import dialog's states (I1)", () => {
  test("without a connection it shows the gate's text and nothing to import", async () => {
    mocks.gate.current = "none";
    await show();
    expect(query("mock-gate-none")?.textContent).toBe("Coach.Import.NoConnection");
    expect(query("note-import-source")).toBeNull();
  });

  test("with the connection list failed it shows the gate's own state", async () => {
    mocks.gate.current = "failed";
    await show();
    expect(query("mock-gate-failed")).not.toBeNull();
    expect(query("note-import-source")).toBeNull();
  });

  test("without a chosen connection it asks for one", async () => {
    mocks.chosen.current = null;
    await show();
    expect(query("note-import-choose-connection")).not.toBeNull();
    expect(query("note-import-source")).toBeNull();
  });

  test("with the personal coach off for the chosen connection it links to the Coach", async () => {
    store.set(personalCoachNoticeAcceptedAtom, ["conn-2"]);
    await show();
    const off = query("note-import-coach-off");
    expect(off?.textContent).toContain('Coach.Import.CoachOff:{"provider":"OpenAI"}');
    expect(query("note-import-source")).toBeNull();
    const open = Array.from(off!.querySelectorAll("button")).find(
      (button) => button.textContent === "Coach.Import.OpenCoach",
    )!;
    await act(async () => open.click());
    expect(store.get(noteImportOpenAtom)).toBe(false);
    expect(store.get(assistantDockModeAtom)).toBe("coach");
    expect(store.get(assistantPanelOpenAtom)).toBe(true);
  });

  test("ready, it offers a file and pasted text, and shows nothing to send yet", async () => {
    await show();
    expect(query("note-import-choose-file")?.textContent).toBe("Coach.Import.ChooseFile");
    expect(query("note-import-paste-text")?.textContent).toBe("Coach.Import.PasteText");
    expect(query("note-import-read")).toBeNull();
  });
});

describe("the two ways in", () => {
  test("a chosen file shows its name, the size, the parts and the button that names the provider", async () => {
    const document: ImportedDocument = {
      text: "# Openings\nPlay the main lines.",
      name: "Schach-Training.docx",
      cut: false,
    };
    mocks.coachPickDocument.mockResolvedValue(document);
    await show();
    await click("note-import-choose-file");
    expect(mocks.coachPickDocument).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
    expect(query("note-import-file")?.textContent).toContain("Schach-Training.docx");
    expect(query("note-import-file-cut")).toBeNull();
    expect(query("note-import-summary")?.textContent).toBe(
      'Coach.Import.Summary:{"size":"1 kB","count":1}',
    );
    const read = query("note-import-read") as HTMLButtonElement;
    expect(read.textContent).toBe('Coach.Import.Read:{"provider":"OpenAI"}');
    // Nothing is sent before the button that names the provider: the pick is the only command.
    expect(read.disabled).toBe(true);
    await act(async () => read.click());
    expect(Object.keys(tauriCalls())).toEqual(["coachPickDocument"]);
    expect(query("note-import-choose-file")?.textContent).toBe("Coach.Import.ChooseOtherFile");
  });

  test("a cut file says so, and Remove drops it", async () => {
    mocks.coachPickDocument.mockResolvedValue({ text: "x", name: "long.txt", cut: true });
    await show();
    await click("note-import-choose-file");
    expect(query("note-import-file-cut")).not.toBeNull();
    await click("note-import-file-remove");
    expect(query("note-import-file")).toBeNull();
    expect(query("note-import-read")).toBeNull();
  });

  test("pasted text shows the size and the parts; over its bound it shows the reason and no button", async () => {
    await show();
    await click("note-import-paste-text");
    await type("note-import-paste-field", "First idea.\nSecond idea.");
    expect(query("note-import-summary")?.textContent).toBe(
      'Coach.Import.Summary:{"size":"1 kB","count":1}',
    );
    expect(query("note-import-read")).not.toBeNull();

    await type("note-import-paste-field", "a".repeat(MAX_IMPORT_TEXT_BYTES + 1));
    expect(document.body.textContent).toContain('Coach.Import.PastedTooLong:{"size":"512 kB"}');
    expect(query("note-import-read")).toBeNull();
  });

  test("blank text has no parts to read", async () => {
    mocks.coachPickDocument.mockResolvedValue({ text: "", name: "empty.txt", cut: false });
    await show();
    await click("note-import-choose-file");
    expect(query("note-import-summary")?.textContent).toBe("Coach.Import.NoText");
  });

  test("the reader's refusals show their texts, and a closed picker shows nothing", async () => {
    await show();
    for (const code of [
      "documentUnsupported",
      "documentTooLarge",
      "documentUnreadable",
      "unavailable",
    ] as const) {
      mocks.coachPickDocument.mockRejectedValueOnce(new CoachCommandError(code));
      await click("note-import-choose-file");
      const key = `Coach.Error.${code[0].toUpperCase()}${code.slice(1)}`;
      expect(query("note-import-pick-error")?.textContent).toBe(key);
    }
    mocks.coachPickDocument.mockRejectedValueOnce(new CoachCommandError("cancelled"));
    await click("note-import-choose-file");
    expect(query("note-import-pick-error")).toBeNull();
    // Any other code, such as the boundary's fallback, reads as a file that could not be opened.
    mocks.coachPickDocument.mockRejectedValueOnce(new CoachCommandError("providerFailure"));
    await click("note-import-choose-file");
    expect(query("note-import-pick-error")?.textContent).toBe("Coach.Import.PickFailed");
  });

  test("closing the dialog while the picker is open ends the read through its signal", async () => {
    let signal: AbortSignal | undefined;
    mocks.coachPickDocument.mockImplementation(
      (options: { signal: AbortSignal }) =>
        new Promise(() => {
          signal = options.signal;
        }),
    );
    await show();
    await click("note-import-choose-file");
    expect(signal?.aborted).toBe(false);
    await act(async () => store.set(noteImportOpenAtom, false));
    expect(signal?.aborted).toBe(true);
  });
});
