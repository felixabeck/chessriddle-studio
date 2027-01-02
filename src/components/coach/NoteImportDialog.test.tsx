import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ImportedDocument } from "@/bindings";
import { CoachCommandError, NotebookCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  coachPickDocument: vi.fn(),
  coachImportPart: vi.fn(),
  coachImportCompare: vi.fn(),
  notebookImportCheck: vi.fn(),
  notebookImportSave: vi.fn(),
  coachReadPosition: vi.fn(),
  navigate: vi.fn(),
  showPageTab: vi.fn(),
  gate: { current: "ready" as "ready" | "none" | "failed" },
  chosen: {
    current: { handle: "conn-1", label: "OpenAI" } as { handle: string; label: string } | null,
  },
  connections: { current: 1 },
  trainingPlan: { current: null as unknown },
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

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/components/common/MiniBoard", () => ({
  MiniBoard: ({ fen, orientation }: { fen: string; orientation: string }) => (
    <div data-testid="mock-mini-board" data-fen={fen} data-orientation={orientation} />
  ),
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
    reconnect: undefined,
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
          if (command === "coachImportPart") return mocks.coachImportPart(...args);
          if (command === "coachImportCompare") return mocks.coachImportCompare(...args);
          if (command === "notebookImportCheck") return mocks.notebookImportCheck(...args);
          if (command === "notebookImportSave") return mocks.notebookImportSave(...args);
          if (command === "coachReadPosition") return mocks.coachReadPosition(...args);
          if (command === "notebookGetTrainingPlan")
            return Promise.resolve({ plan: mocks.trainingPlan.current });
          throw new Error(`unexpected command ${command}`);
        };
      },
    },
  ),
}));

const { NoteImportDialog } = await import("./NoteImportDialog");
const { noteImportOpenAtom } = await import("@/state/importDialogs");
const { askChangedForm, hasChangedForm } = await import("@/state/openForms");
const { personalCoachNoticeAcceptedAtom } = await import("@/state/personalCoach");
const { coachConnectionHandlesAtom } = await import("@/state/coachAvailability");
const { MAX_IMPORT_TEXT_BYTES, splitIntoParts } = await import("@/utils/coach/importParts");
const {
  coachNotebookRevisionAtom,
  coachSectionAtom,
  coachTrainingViewAtom,
  planProposalReviewRequestAtom,
} = await import("./coachPageState");
const { TRAINING_MAX_PLAN_GOAL_BYTES } = await import("@/utils/coach/training");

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

/** Opens the Coach page. */
const onShow = vi.fn();

/** Renders the dialog as the root layout does: `shown` is whether the Coach page is shown. */
async function render(shown: boolean) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <NoteImportDialog shown={shown} onShow={onShow} />
        </MantineProvider>
      </Provider>,
    ),
  );
  await act(async () => {});
}

async function show() {
  store.set(noteImportOpenAtom, true);
  await render(true);
}

/** Another page is shown, as a game link or the Coach does it. */
const leaveCoachPage = () => render(false);
const returnToCoachPage = () => render(true);
/** Whether any dialog is on screen: a closed Mantine modal leaves its empty root behind. */
const dialogShown = () => document.querySelector('[role="dialog"]') !== null;

const query = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);

async function click(testId: string) {
  const element = query(testId) as HTMLElement | null;
  expect(element).not.toBeNull();
  await act(async () => element!.click());
  await act(async () => {});
}

async function type(testId: string, value: string) {
  const field = query(testId) as HTMLTextAreaElement | HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!;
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
  mocks.trainingPlan.current = null;
  mocks.coachPickDocument.mockReset();
  mocks.coachImportPart.mockReset();
  // By default nothing is in the notebook, it takes 5000 more, and the model pairs nothing.
  mocks.notebookImportCheck.mockReset();
  mocks.notebookImportCheck.mockImplementation(async (page: unknown[]) => ({
    inNotebook: page.map(() => false),
    free: 5000,
  }));
  mocks.coachImportCompare.mockReset();
  mocks.coachImportCompare.mockResolvedValue({ same: [], contradict: [], known: [] });
  mocks.notebookImportSave.mockReset();
  mocks.coachReadPosition.mockReset();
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

  test("with a chosen connection that has not accepted the notice it offers the notice, and accepting opens the dialog", async () => {
    store.set(personalCoachNoticeAcceptedAtom, ["conn-2"]);
    await show();
    const off = query("note-import-coach-off");
    expect(off?.textContent).toContain('Coach.Import.CoachOff:{"provider":"OpenAI"}');
    expect(query("note-import-source")).toBeNull();
    const showNotice = Array.from(off!.querySelectorAll("button")).find(
      (button) => button.textContent === "PersonalCoach.ShowNotice",
    )!;
    await act(async () => showNotice.click());
    const accept = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      (button) => button.textContent === "PersonalCoach.Notice.Accept",
    ) as HTMLButtonElement;
    await act(async () => accept.click());
    expect(store.get(personalCoachNoticeAcceptedAtom)).toContain("conn-1");
    expect(query("note-import-source")).not.toBeNull();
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
      pictures: [],
      picturesLeftOut: 0,
    };
    mocks.coachPickDocument.mockResolvedValue(document);
    await show();
    await click("note-import-choose-file");
    expect(mocks.coachPickDocument).toHaveBeenCalledWith("FilePicker.Documents", {
      signal: expect.any(AbortSignal),
    });
    expect(query("note-import-file")?.textContent).toContain("Schach-Training.docx");
    expect(query("note-import-file-cut")).toBeNull();
    expect(query("note-import-summary")?.textContent).toBe(
      'Coach.Import.Summary:{"size":"1 kB","count":1}',
    );
    const read = query("note-import-read") as HTMLButtonElement;
    expect(read.textContent).toBe('Coach.Import.Read:{"provider":"OpenAI"}');
    expect(query("note-import-choose-file")?.textContent).toBe("Coach.Import.ChooseOtherFile");
    // Nothing is sent before the button that names the provider: the pick is the only command.
    expect(Object.keys(tauriCalls())).toEqual(["coachPickDocument"]);
    expect(mocks.coachImportPart).not.toHaveBeenCalled();
    // The call settles with `cancelled` once ended, as the facade's read reservation does.
    mocks.coachImportPart.mockImplementation(
      (_input: unknown, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () =>
            reject(new CoachCommandError("cancelled")),
          );
        }),
    );
    await click("note-import-read");
    expect(mocks.coachImportPart).toHaveBeenCalledTimes(1);
  });

  test("a cut file says so, and Remove drops it", async () => {
    mocks.coachPickDocument.mockResolvedValue({
      text: "x",
      name: "long.txt",
      cut: true,
      pictures: [],
      picturesLeftOut: 0,
    });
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
    mocks.coachPickDocument.mockResolvedValue({
      text: "",
      name: "empty.txt",
      cut: false,
      pictures: [],
      picturesLeftOut: 0,
    });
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
      (_filter: string, options: { signal: AbortSignal }) =>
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

type PartCall = {
  input: {
    connection: string;
    model: string;
    language: string;
    part: string;
    heading?: string;
    number: number;
    total: number;
  };
  signal: AbortSignal;
  resolve: (value: unknown) => void;
  reject: (cause: unknown) => void;
};

describe("reading the parts (I3) and the review (I5)", () => {
  let calls: PartCall[];

  beforeEach(() => {
    calls = [];
    mocks.coachImportPart.mockImplementation(
      (input: PartCall["input"], options: { signal: AbortSignal }) =>
        new Promise((resolve, reject) => {
          // An ended call settles with `cancelled`, as the facade's read reservation does.
          options.signal.addEventListener("abort", () =>
            reject(new CoachCommandError("cancelled")),
          );
          calls.push({ input, signal: options.signal, resolve, reject });
        }),
    );
  });

  const twoParts = `# Openings\n${"a".repeat(8_000)}\n${"b".repeat(8_000)}`;

  async function startReading(text = twoParts) {
    mocks.coachPickDocument.mockResolvedValue({
      text,
      name: "notes.txt",
      cut: false,
      pictures: [],
      picturesLeftOut: 0,
    });
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
  }

  async function answer(index: number, value: unknown) {
    await act(async () => calls[index].resolve(value));
    // The notebook query and the comparison after the last part settle in later ticks.
    for (let tick = 0; tick < 4; tick += 1) await act(async () => {});
  }

  const reply = (entries: unknown[], fields: Record<string, unknown> = {}) => ({
    entries,
    plan: null,
    leftOut: [],
    unusable: 0,
    beyondLimit: 0,
    ...fields,
  });

  test("each part is asked with its number, heading and the interface language, up to three at once", async () => {
    await startReading();
    // Step 11a, R5: both parts are read at the same time.
    expect(query("note-import-progress")?.textContent).toBe(
      'Coach.Import.ProgressParts:{"first":1,"last":2,"total":2}',
    );
    expect(calls).toHaveLength(2);
    expect(calls[0].input).toMatchObject({
      connection: "conn-1",
      model: "gpt-test",
      language: "en-US",
      number: 1,
      total: 2,
    });
    expect(calls[0].input.heading).toBeUndefined();
    // Each call carries one part, never the whole text.
    const parts = splitIntoParts(twoParts);
    expect(parts).toHaveLength(2);
    expect(calls[0].input.part).toBe(parts[0].text);
    expect(calls[1].input).toMatchObject({ number: 2, total: 2, heading: "Openings" });
    expect(calls[1].input.part).toBe(parts[1].text);
    await answer(0, reply([{ kind: "note", title: "A", body: "", group: null, shortened: false }]));
    expect(calls).toHaveLength(2);
    // One part is left in flight: the line names it alone.
    expect(query("note-import-progress")?.textContent).toBe(
      'Coach.Import.Progress:{"number":2,"total":2}',
    );
    expect(query("note-import-found")?.textContent).toBe('Coach.Import.Found:{"count":1}');
  });

  test("answers out of order are committed in the document's order, and a fourth part waits for a place", async () => {
    const fourParts = ["a", "b", "c", "d"].map((letter) => letter.repeat(8_000)).join("\n");
    expect(splitIntoParts(fourParts)).toHaveLength(4);
    await startReading(fourParts);
    expect(calls.map((call) => call.input.number)).toEqual([1, 2, 3]);
    expect(query("note-import-progress")?.textContent).toBe(
      'Coach.Import.ProgressParts:{"first":1,"last":3,"total":4}',
    );
    await answer(2, reply([note("Third")]));
    expect(calls.map((call) => call.input.number)).toEqual([1, 2, 3, 4]);
    // Nothing is committed before part 1.
    expect(query("note-import-found")?.textContent).toBe('Coach.Import.Found:{"count":0}');
    await answer(1, reply([note("Second")]));
    await answer(3, reply([note("Fourth")]));
    await answer(0, reply([note("First")]));
    expect(query("note-import-review")).not.toBeNull();
    const titles = Array.from(
      document.querySelectorAll('[data-testid="note-import-proposal"]'),
    ).map((proposal) => proposal.querySelector("p")?.textContent);
    expect(titles).toEqual(["First", "Second", "Third", "Fourth"]);
  });

  test("a failed part shows its error with both choices; try again asks the part once more", async () => {
    await startReading();
    await act(async () => calls[0].reject(new CoachCommandError("network")));
    await act(async () => {});
    const failed = query("note-import-part-failed");
    expect(failed?.textContent).toContain('Coach.Import.PartFailed:{"number":1}');
    expect(failed?.textContent).toContain("Coach.Error.Network");
    await click("note-import-retry");
    expect(calls).toHaveLength(3);
    expect(calls[2].input.number).toBe(1);
  });

  test("a rate refusal reads the rest one part at a time after the calls in flight settled", async () => {
    await startReading();
    await act(async () => calls[0].reject(new CoachCommandError("rateLimited")));
    await act(async () => {});
    // No failure is shown and nothing is sent while part 2 is in flight.
    expect(query("note-import-part-failed")).toBeNull();
    expect(calls).toHaveLength(2);
    await answer(1, reply([note("Second")]));
    // Then part 1 is asked once more, alone.
    expect(calls).toHaveLength(3);
    expect(calls[2].input.number).toBe(1);
    await act(async () => calls[2].reject(new CoachCommandError("rateLimited")));
    await act(async () => {});
    expect(query("note-import-part-failed")?.textContent).toContain("Coach.Error.RateLimited");
  });

  test("go on without a failed part names it as not read in the review", async () => {
    await startReading();
    await act(async () => calls[0].reject(new CoachCommandError("proposalsUnreadable")));
    await act(async () => {});
    expect(query("note-import-part-failed")?.textContent).toContain(
      "Coach.Import.Error.ProposalsUnreadable",
    );
    await click("note-import-skip");
    await answer(1, reply([]));
    expect(query("note-import-review")).not.toBeNull();
    expect(query("note-import-not-read")?.textContent).toBe(
      'Coach.Import.Review.NotRead:{"count":1,"parts":"1"}',
    );
  });

  test("cancel ends the running calls through their reservations and asks once before discarding", async () => {
    await startReading();
    await click("note-import-cancel");
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[1].signal.aborted).toBe(true);
    expect(query("note-import-discard")).not.toBeNull();
    // Keep importing asks both parts again.
    await click("note-import-discard-keep");
    expect(calls).toHaveLength(4);
    expect(calls[2].input.number).toBe(1);
    expect(calls[3].input.number).toBe(2);
    // A late answer of the ended call changes nothing.
    await answer(
      0,
      reply([{ kind: "note", title: "late", body: "", group: null, shortened: false }]),
    );
    expect(query("note-import-found")?.textContent).toBe('Coach.Import.Found:{"count":0}');

    await click("note-import-cancel");
    expect(calls[2].signal.aborted).toBe(true);
    expect(calls[3].signal.aborted).toBe(true);
    await click("note-import-discard-confirm");
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  test("leaving the Coach page hides the reading, which goes on and sends no part twice (f-20261229-24)", async () => {
    await startReading();
    await leaveCoachPage();
    expect(dialogShown()).toBe(false);
    await answer(0, reply([note("First")]));
    expect(calls.map((call) => call.signal.aborted)).toEqual([false, false]);
    await returnToCoachPage();
    expect(query("note-import-found")?.textContent).toBe('Coach.Import.Found:{"count":1}');
    await leaveCoachPage();
    await answer(1, reply([note("Second")]));
    await returnToCoachPage();
    expect(document.querySelectorAll('[data-testid="note-import-proposal"]')).toHaveLength(2);
    expect(calls).toHaveLength(2);
  });

  test("a dialog without a run closes when the Coach page is left and reads no source", async () => {
    await show();
    await leaveCoachPage();
    expect(store.get(noteImportOpenAtom)).toBe(false);
    await returnToCoachPage();
    expect(dialogShown()).toBe(false);
    expect(mocks.coachPickDocument).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  test("the question about discarding is hidden with its run, and Discard after the return ends it", async () => {
    await startReading();
    onShow.mockClear();
    await click("note-import-cancel");
    expect(onShow).not.toHaveBeenCalled();
    await leaveCoachPage();
    expect(dialogShown()).toBe(false);
    await returnToCoachPage();
    await click("note-import-discard-confirm");
    expect(store.get(noteImportOpenAtom)).toBe(false);
    expect(calls).toHaveLength(2);
  });

  test("a quit away from the Coach page opens it with the question and goes on after Discard", async () => {
    await startReading();
    await leaveCoachPage();
    onShow.mockClear();
    const quit = vi.fn();
    await act(async () => void askChangedForm(quit));
    expect(onShow).toHaveBeenCalledOnce();
    await returnToCoachPage();
    await click("note-import-discard-confirm");
    expect(quit).toHaveBeenCalledOnce();
    expect(hasChangedForm()).toBe(false);
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  test("closing the dialog during a call ends it, and its late answer changes nothing", async () => {
    await startReading();
    await act(async () => store.set(noteImportOpenAtom, false));
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[1].signal.aborted).toBe(true);
    await answer(0, reply([]));
    expect(query("note-import-review")).toBeNull();
  });

  test("the review groups proposals by kind with their marks, the plan and what was not imported", async () => {
    await startReading("short notes");
    await answer(
      0,
      reply(
        [
          { kind: "note", title: "A note", body: "Text", group: null, shortened: false },
          {
            kind: "principle",
            title: "Develop",
            body: "x".repeat(10),
            group: "Openings",
            shortened: true,
          },
          { kind: "lesson", title: "Game", body: "", group: null, shortened: false },
        ],
        {
          plan: {
            proposal: {
              goal: "Reach 1800",
              note: "",
              areas: [],
              weeklyQuestions: [],
              monthlyQuestions: [],
            },
            shortened: false,
          },
          leftOut: ["A greeting"],
          unusable: 3,
          beyondLimit: 2,
        },
      ),
    );
    const kinds = Array.from(document.querySelectorAll('[data-testid^="note-import-kind-"]')).map(
      (element) => element.getAttribute("data-testid"),
    );
    expect(kinds).toEqual([
      "note-import-kind-principle",
      "note-import-kind-lesson",
      "note-import-kind-note",
    ]);
    expect(query("note-import-mark-shortened")?.textContent).toBe("Coach.Import.Mark.Shortened");
    expect(query("note-import-group")?.textContent).toBe("Openings");
    expect(query("note-import-plan")).not.toBeNull();
    expect(query("note-import-left-out")?.textContent).toContain("A greeting");
    // The two "Not imported" lines say why, each only above zero (step 8, R1.2).
    expect(query("note-import-unusable")?.textContent).toBe(
      'Coach.Import.Review.Unusable:{"count":3}',
    );
    expect(query("note-import-beyond-limit")?.textContent).toBe(
      'Coach.Import.Review.BeyondLimit:{"count":2,"max":150}',
    );
    // Every proposal starts switched on, and the switch turns one off.
    const switches = () =>
      Array.from(
        document.querySelectorAll<HTMLInputElement>(
          '[data-testid="note-import-include"] input, input[data-testid="note-import-include"]',
        ),
      );
    expect(switches().length).toBe(3);
    expect(switches().every((input) => input.checked)).toBe(true);
    await act(async () => switches()[0].click());
    expect(switches().map((input) => input.checked)).toEqual([false, true, true]);
    expect(query("note-import-plan-shortened")).toBeNull();

    // "Review this plan" loads the current plan, places the proposal beside it and opens
    // Training → Plan.
    const current = { goal: "Current goal", note: "", areas: [], createdAt: 1, updatedAt: 1 };
    mocks.trainingPlan.current = current;
    const review = Array.from(query("note-import-plan")!.querySelectorAll("button")).find(
      (button) => button.getAttribute("data-testid") === "personal-coach-proposal-review",
    )!;
    await act(async () => review.click());
    await act(async () => {});
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/coach",
      search: { section: "training", kind: undefined, view: "plan" },
    });
    expect(store.get(coachSectionAtom)).toBe("training");
    expect(store.get(coachTrainingViewAtom)).toBe("plan");
    expect(store.get(planProposalReviewRequestAtom)).toMatchObject({
      proposal: { goal: "Reach 1800" },
      loadedPlan: current,
    });
  });

  test("the review's plan card shows the merged plan's note and every question of both parts (step 15)", async () => {
    await startReading();
    const plan = (note: string, weeklyQuestions: string[], monthlyQuestions: string[]) => ({
      proposal: { goal: "", note, areas: [], weeklyQuestions, monthlyQuestions },
      shortened: false,
    });
    await answer(
      0,
      reply([{ kind: "note", title: "A note", body: "Text", group: null, shortened: false }], {
        plan: plan("Train before work.", ["Did I solve puzzles daily?"], []),
      }),
    );
    await answer(
      1,
      reply([], {
        plan: plan("Rest on Sundays.", ["Which game taught me most?"], ["Did my rating rise?"]),
      }),
    );
    const card = query("note-import-plan")?.querySelector(
      '[data-testid="personal-coach-plan-proposal"]',
    );
    expect(card).not.toBeNull();
    const texts = (testId: string) =>
      Array.from(card!.querySelector(`[data-testid="${testId}"]`)?.children ?? []).map(
        (element) => element.textContent,
      );
    expect(texts("personal-coach-proposal-note")).toEqual([
      "Coach.Training.PlanDialog.NoteLabel",
      "Train before work.\n\nRest on Sundays.",
    ]);
    expect(texts("personal-coach-proposal-weekly-questions")).toEqual([
      "Coach.Training.PlanDialog.WeeklyQuestionsHeading",
      "Did I solve puzzles daily?",
      "Which game taught me most?",
    ]);
    expect(texts("personal-coach-proposal-monthly-questions")).toEqual([
      "Coach.Training.PlanDialog.MonthlyQuestionsHeading",
      "Did my rating rise?",
    ]);
  });

  test("edit changes a proposal and its kind, and refuses a title, body or group that breaks a bound", async () => {
    await startReading("short notes");
    await answer(
      0,
      reply([{ kind: "note", title: "Old title", body: "Body", group: null, shortened: false }]),
    );
    await click("note-import-edit");
    const title = query("note-import-editor-title") as HTMLInputElement;
    const setInput = async (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const proto =
        element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
        element.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const done = () => query("note-import-editor-done") as HTMLButtonElement;

    await setInput(title, "   ");
    expect(done().disabled).toBe(true);
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.TitleRequired");
    await setInput(title, "t".repeat(201));
    expect(done().disabled).toBe(true);
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.TitleTooLong");
    await setInput(title, "New title");
    await setInput(
      query("note-import-editor-body") as HTMLTextAreaElement,
      "b".repeat(16 * 1024 + 1),
    );
    expect(done().disabled).toBe(true);
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.BodyTooLarge");
    await setInput(query("note-import-editor-body") as HTMLTextAreaElement, "New body");
    await setInput(query("note-import-editor-group") as HTMLInputElement, "g".repeat(65));
    expect(done().disabled).toBe(true);
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.GroupTooLong");
    await setInput(query("note-import-editor-group") as HTMLInputElement, "Endgames");

    const principle = Array.from(
      query("note-import-editor-kind")!.querySelectorAll<HTMLInputElement>("input"),
    ).find((input) => input.value === "principle")!;
    await act(async () => principle.click());
    await click("note-import-editor-done");
    expect(query("note-import-kind-note")).toBeNull();
    const card = query("note-import-kind-principle")!;
    expect(card.textContent).toContain("New title");
    expect(card.textContent).toContain("New body");
    expect(card.textContent).toContain("Endgames");
  });

  test("closing a review with proposals asks once", async () => {
    await startReading("short notes");
    await answer(0, reply([{ kind: "note", title: "A", body: "", group: null, shortened: false }]));
    const close = document.querySelector<HTMLButtonElement>(".mantine-Modal-close");
    await act(async () => close!.click());
    expect(query("note-import-discard")).not.toBeNull();
    expect(store.get(noteImportOpenAtom)).toBe(true);
    await click("note-import-discard-confirm");
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  const note = (title: string, body = "") => ({
    kind: "note",
    title,
    body,
    group: null,
    shortened: false,
  });

  test("the notebook query is asked in pages of 50 for 120 proposals, and the review opens after it", async () => {
    await startReading("short notes");
    const many = Array.from({ length: 120 }, (_, i) => note(`E${i}`));
    await answer(0, reply(many));
    const pages = mocks.notebookImportCheck.mock.calls.map(([page]) => (page as unknown[]).length);
    expect(pages).toEqual([50, 50, 20]);
    expect(mocks.notebookImportCheck.mock.calls[2][0]).toContainEqual({ title: "E119", body: "" });
    expect(query("note-import-review")).not.toBeNull();
  });

  test("a failing page fails the whole check: no review, and try again asks again", async () => {
    mocks.notebookImportCheck
      .mockImplementationOnce(async (page: unknown[]) => ({
        inNotebook: page.map(() => false),
        free: 9,
      }))
      .mockRejectedValueOnce(new NotebookCommandError("storage"));
    await startReading("short notes");
    await answer(0, reply(Array.from({ length: 60 }, (_, i) => note(`E${i}`))));
    expect(query("note-import-review")).toBeNull();
    const failed = query("note-import-check-failed");
    expect(failed?.textContent).toContain("Coach.Import.CheckFailed");
    expect(failed?.textContent).toContain("Coach.Notebook.Error.Storage");
    await click("note-import-check-retry");
    for (let tick = 0; tick < 4; tick += 1) await act(async () => {});
    expect(mocks.notebookImportCheck).toHaveBeenCalledTimes(4);
    expect(query("note-import-review")).not.toBeNull();
  });

  test("a check answer of another length fails the check as refused, not as storage", async () => {
    mocks.notebookImportCheck.mockResolvedValue({ inNotebook: [false], free: 9 });
    await startReading("short notes");
    await answer(0, reply([note("A"), note("B")]));
    expect(query("note-import-review")).toBeNull();
    const failed = query("note-import-check-failed");
    expect(failed?.textContent).toContain("Coach.Import.CheckFailed");
    // Neither the storage text nor the field-pointing invalid-input text.
    expect(failed?.textContent).not.toContain("Coach.Notebook.Error.Storage");
    expect(failed?.textContent).not.toContain("Coach.Notebook.Error.InvalidInput");
  });

  test("keep after closing on a part that failed on its own does not call the model again", async () => {
    await startReading("notes");
    await act(async () => calls[0].reject(new CoachCommandError("network")));
    await act(async () => {});
    const close = document.querySelector<HTMLButtonElement>(".mantine-Modal-close");
    await act(async () => close!.click());
    await click("note-import-discard-keep");
    expect(calls).toHaveLength(1);
    expect(query("note-import-part-failed")).not.toBeNull();
  });

  test("closing on a shown failure ends the later part still in flight; it is asked again after Try again", async () => {
    await startReading();
    await act(async () => calls[0].reject(new CoachCommandError("network")));
    await act(async () => {});
    expect(query("note-import-part-failed")).not.toBeNull();
    expect(calls[1].signal.aborted).toBe(false);
    const close = document.querySelector<HTMLButtonElement>(".mantine-Modal-close");
    await act(async () => close!.click());
    expect(calls[1].signal.aborted).toBe(true);
    expect(query("note-import-discard")).not.toBeNull();
    expect(calls).toHaveLength(2);
    // Keep: the failure stays shown, and no later part is sent while it shows.
    await click("note-import-discard-keep");
    expect(calls).toHaveLength(2);
    expect(query("note-import-part-failed")).not.toBeNull();
    await click("note-import-retry");
    expect(calls.map((call) => call.input.number)).toEqual([1, 2, 1, 2]);
  });

  test("the review shows every mark with its links and reasons, and each switch's start", async () => {
    const long = "Bring every piece out before the queen moves.";
    mocks.notebookImportCheck.mockImplementation(async (page: unknown[]) => ({
      inNotebook: page.map((_, i) => i === 4),
      free: 100,
    }));
    mocks.coachImportCompare.mockImplementation(async (input: { proposals: unknown[] }) => {
      expect(input).toMatchObject({ connection: "conn-1", model: "gpt-test", language: "en-US" });
      expect(input.proposals).toHaveLength(5);
      return {
        same: [{ a: 0, b: 2, reason: "Both say: develop first." }],
        contradict: [{ a: 2, b: 3, reason: "Castle early or late." }],
        known: [],
      };
    });
    await startReading("short notes");
    await answer(
      0,
      reply([
        note("Develop", long),
        note("develop  "),
        note("Pieces out", "Knights before bishops."),
        note("Castle late"),
        note("Known"),
      ]),
    );
    const cards = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="note-import-proposal"]'),
    );
    const switches = cards.map(
      (card) => card.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
    );
    // The double and the entry already in the notebook start off; every other starts on.
    expect(switches).toEqual([true, false, true, true, false]);
    expect(cards[1].querySelector('[data-testid="note-import-mark-double"]')).not.toBeNull();
    expect(cards[1].querySelector('[data-testid="note-import-link-double"]')?.textContent).toBe(
      "Coach.Import.Mark.DoubleOf Develop",
    );
    expect(cards[4].querySelector('[data-testid="note-import-mark-in-notebook"]')).not.toBeNull();
    expect(cards[0].querySelector('[data-testid="note-import-mark-same"]')).not.toBeNull();
    expect(cards[2].querySelector('[data-testid="note-import-link-same"]')?.textContent).toContain(
      "Both say: develop first.",
    );
    const contradiction = cards[3].querySelector('[data-testid="note-import-link-contradiction"]');
    expect(cards[3].querySelector('[data-testid="note-import-mark-contradiction"]')).not.toBeNull();
    expect(contradiction?.textContent).toContain("Pieces out");
    expect(contradiction?.textContent).toContain("Castle early or late.");
    // A link shows the proposal it names.
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    await act(async () =>
      contradiction!.querySelector<HTMLButtonElement>('[data-testid="note-import-link"]')!.click(),
    );
    expect(scrolled).toEqual([cards[2]]);
    expect(document.activeElement).toBe(cards[2]);
    expect(query("note-import-compare-missing")).toBeNull();
    expect(query("note-import-save-count")?.textContent).toBe(
      'Coach.Import.Save.Count:{"count":3,"total":5}',
    );
  });

  test("one proposal is compared with the notebook too, and no Not imported line shows at zero (step 8)", async () => {
    await startReading("short notes");
    await answer(0, reply([note("Only one")]));
    expect(mocks.coachImportCompare).toHaveBeenCalledTimes(1);
    expect(
      (mocks.coachImportCompare.mock.calls[0][0] as { proposals: unknown[] }).proposals,
    ).toHaveLength(1);
    expect(query("note-import-review")).not.toBeNull();
    expect(query("note-import-unusable")).toBeNull();
    expect(query("note-import-beyond-limit")).toBeNull();
    expect(query("note-import-repeats")).toBeNull();
    expect(query("note-import-not-imported")).toBeNull();
  });

  test("exact repeats are left out and counted, and the comparison sees each group (step 11a)", async () => {
    await startReading("short notes");
    await answer(
      0,
      reply([
        { ...note("Against stronger opponents: keep it closed."), group: "Stronger" },
        note("Time management: medium."),
        note("time management:  MEDIUM."),
        note("Time management: medium."),
      ]),
    );
    expect(query("note-import-review")).not.toBeNull();
    expect(document.querySelectorAll('[data-testid="note-import-proposal"]')).toHaveLength(2);
    expect(query("note-import-repeats")?.textContent).toBe(
      'Coach.Import.Review.Repeats:{"count":2}',
    );
    const { proposals } = mocks.coachImportCompare.mock.calls[0][0] as {
      proposals: Record<string, unknown>[];
    };
    expect(proposals).toEqual([
      {
        number: 0,
        kind: "note",
        title: "Against stronger opponents: keep it closed.",
        body: "",
        group: "Stronger",
      },
      { number: 1, kind: "note", title: "Time management: medium.", body: "" },
    ]);
  });

  test("a notebook entry of the same meaning marks the proposal and leaves it on; an exact match shows only its own mark", async () => {
    mocks.notebookImportCheck.mockImplementation(async (page: unknown[]) => ({
      inNotebook: page.map((_, i) => i === 1),
      free: 100,
    }));
    mocks.coachImportCompare.mockResolvedValue({
      same: [],
      contradict: [],
      known: [
        { a: 0, title: "Rooks belong behind passed pawns", reason: "Same idea in other words." },
        { a: 1, title: "Exact twin", reason: "Same words." },
      ],
    });
    await startReading("short notes");
    await answer(0, reply([note("Rook behind the pawn"), note("Exact twin"), note("New")]));
    const cards = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="note-import-proposal"]'),
    );
    const switches = cards.map(
      (card) => card.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
    );
    // The known mark leaves its proposal on; the exact match starts off (as before).
    expect(switches).toEqual([true, false, true]);
    expect(cards[0].querySelector('[data-testid="note-import-mark-known"]')?.textContent).toBe(
      "Coach.Import.Mark.Known",
    );
    const known = cards[0].querySelector('[data-testid="note-import-known"]');
    expect(known?.textContent).toContain("Coach.Import.Mark.KnownAs");
    expect(known?.textContent).toContain("Rooks belong behind passed pawns");
    expect(known?.textContent).toContain("Same idea in other words.");
    // "Already in the notebook" wins: no known mark beside it.
    expect(cards[1].querySelector('[data-testid="note-import-mark-in-notebook"]')).not.toBeNull();
    expect(cards[1].querySelector('[data-testid="note-import-mark-known"]')).toBeNull();
    expect(cards[1].querySelector('[data-testid="note-import-known"]')).toBeNull();
    expect(cards[2].querySelector('[data-testid="note-import-mark-known"]')).toBeNull();
  });

  test("an empty comparison opens the review with no line about missing marks", async () => {
    await startReading("short notes");
    await answer(0, reply([note("A"), note("B")]));
    expect(mocks.coachImportCompare).toHaveBeenCalledTimes(1);
    expect(query("note-import-review")).not.toBeNull();
    expect(query("note-import-compare-missing")).toBeNull();
  });

  test("cancel during the comparison asks without ending it; keep waits for its marks", async () => {
    let compareSignal: AbortSignal | null = null;
    let resolveCompare: (value: unknown) => void = () => {};
    mocks.coachImportCompare.mockImplementation(
      (_input: unknown, options: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          compareSignal = options.signal;
          resolveCompare = resolve;
        }),
    );
    await startReading("short notes");
    await answer(0, reply([note("A"), note("B")]));
    await click("note-import-cancel");
    expect(query("note-import-discard")).not.toBeNull();
    expect(compareSignal!.aborted).toBe(false);
    await click("note-import-discard-keep");
    await act(async () =>
      resolveCompare({ same: [{ a: 0, b: 1, reason: "Same idea." }], contradict: [], known: [] }),
    );
    for (let tick = 0; tick < 3; tick += 1) await act(async () => {});
    expect(query("note-import-review")).not.toBeNull();
    expect(query("note-import-compare-missing")).toBeNull();
    expect(document.querySelectorAll('[data-testid="note-import-mark-same"]')).toHaveLength(2);
  });

  test("skip ends the comparison through its reservation, and the review says it is not marked", async () => {
    let compareSignal: AbortSignal | null = null;
    mocks.coachImportCompare.mockImplementation(
      (_input: unknown, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          compareSignal = options.signal;
          options.signal.addEventListener("abort", () =>
            reject(new CoachCommandError("cancelled")),
          );
        }),
    );
    await startReading("short notes");
    await answer(0, reply([note("A"), note("B")]));
    expect(query("note-import-comparing")).not.toBeNull();
    await click("note-import-compare-skip");
    expect(compareSignal!.aborted).toBe(true);
    expect(query("note-import-review")).not.toBeNull();
    expect(query("note-import-compare-missing")?.textContent).toBe(
      "Coach.Import.Review.CompareSkipped",
    );
  });

  test("a dialog opened again after a skipped comparison sends its first part once that comparison settled", async () => {
    // The skipped command keeps the window's native place until it returns, whatever the abort did.
    let settleCompare: (cause: unknown) => void = () => {};
    mocks.coachImportCompare.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          settleCompare = reject;
        }),
    );
    await startReading("short notes");
    await answer(0, reply([note("A"), note("B")]));
    await click("note-import-compare-skip");
    expect(query("note-import-review")).not.toBeNull();
    const close = document.querySelector<HTMLButtonElement>(".mantine-Modal-close");
    await act(async () => close!.click());
    await click("note-import-discard-confirm");
    expect(store.get(noteImportOpenAtom)).toBe(false);
    await startReading("other notes");
    expect(calls).toHaveLength(1);
    await act(async () => settleCompare(new CoachCommandError("cancelled")));
    await act(async () => {});
    expect(calls).toHaveLength(2);
    expect(calls[1].input.number).toBe(1);
  });

  test("a failed comparison opens the review and says so", async () => {
    mocks.coachImportCompare.mockRejectedValue(new CoachCommandError("network"));
    await startReading("short notes");
    await answer(0, reply([note("A"), note("B")]));
    expect(query("note-import-compare-missing")?.textContent).toBe(
      "Coach.Import.Review.CompareFailed",
    );
    expect(query("note-import-proposal")).not.toBeNull();
  });

  test("save sends the proposals switched on with their source, holds the dialog, then closes it", async () => {
    let finish: (value: number) => void = () => {};
    mocks.notebookImportSave.mockImplementation(
      () => new Promise<number>((resolve) => (finish = resolve)),
    );
    await startReading("short notes");
    await answer(0, reply([note("A", "Body A"), note("B")]));
    const second = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="note-import-proposal"] input[type="checkbox"]',
    )[1];
    await act(async () => second.click());
    expect(query("note-import-save-count")?.textContent).toBe(
      'Coach.Import.Save.Count:{"count":1,"total":2}',
    );
    const revision = store.get(coachNotebookRevisionAtom);
    await click("note-import-save");
    const [entries, source] = mocks.notebookImportSave.mock.calls[0];
    expect(entries).toEqual([{ kind: "note", title: "A", body: "Body A", group: null }]);
    expect(source).toMatch(/^Coach\.Import\.SourceLine:\{"name":"notes\.txt","date":".+"\}$/);
    // While it saves, the button waits and the dialog cannot be closed.
    expect((query("note-import-save") as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector(".mantine-Modal-close")).toBeNull();
    await act(async () => finish(1));
    await act(async () => {});
    expect(store.get(noteImportOpenAtom)).toBe(false);
    expect(store.get(coachNotebookRevisionAtom)).toBe(revision + 1);
  });

  test("pasted text is saved with its own source name", async () => {
    mocks.notebookImportSave.mockResolvedValue(1);
    await show();
    await click("note-import-paste-text");
    await type("note-import-paste-field", "short notes");
    await click("note-import-read");
    await answer(0, reply([note("A")]));
    await click("note-import-save");
    expect(mocks.notebookImportSave.mock.calls[0][1]).toContain(
      '"name":"Coach.Import.SourcePasted"',
    );
  });

  test("a refused save keeps the review as it was and shows the reason", async () => {
    mocks.notebookImportSave.mockRejectedValue(new NotebookCommandError("full"));
    await startReading("short notes");
    await answer(0, reply([note("A")]));
    await click("note-import-save");
    expect(store.get(noteImportOpenAtom)).toBe(true);
    expect(query("note-import-save-error")?.textContent).toBe("Coach.Notebook.Error.Full");
    expect(query("note-import-proposal")?.textContent).toContain("A");
    expect((query("note-import-save") as HTMLButtonElement).disabled).toBe(false);
  });

  test("with every switch off there is nothing to save", async () => {
    await startReading("short notes");
    await answer(0, reply([note("A")]));
    expect((query("note-import-save") as HTMLButtonElement).disabled).toBe(false);
    const toggle = document.querySelector<HTMLInputElement>(
      '[data-testid="note-import-proposal"] input[type="checkbox"]',
    )!;
    await act(async () => toggle.click());
    expect(query("note-import-save-count")?.textContent).toBe(
      'Coach.Import.Save.Count:{"count":0,"total":1}',
    );
    expect((query("note-import-save") as HTMLButtonElement).disabled).toBe(true);
    expect(query("note-import-save-over")).toBeNull();
  });

  test("more switched on than the notebook can take disables save and says by how many", async () => {
    mocks.notebookImportCheck.mockImplementation(async (page: unknown[]) => ({
      inNotebook: page.map(() => false),
      free: 1,
    }));
    await startReading("short notes");
    await answer(0, reply([note("A"), note("B"), note("C")]));
    expect((query("note-import-save") as HTMLButtonElement).disabled).toBe(true);
    expect(query("note-import-save-over")?.textContent).toBe('Coach.Import.Save.Over:{"count":2}');
    const switches = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="note-import-proposal"] input[type="checkbox"]',
    );
    await act(async () => switches[1].click());
    await act(async () => switches[2].click());
    expect(query("note-import-save-over")).toBeNull();
    expect((query("note-import-save") as HTMLButtonElement).disabled).toBe(false);
  });

  test("an acceptance stored only under the earlier key leaves the import in the personal coach off state", async () => {
    // A fresh store reads the acceptances from storage, as a restart does.
    localStorage.clear();
    localStorage.setItem("personal-coach-notice-accepted-v4", JSON.stringify(["conn-1"]));
    store = createStore();
    await show();
    expect(query("note-import-coach-off")).not.toBeNull();
    expect(query("note-import-source")).toBeNull();
    localStorage.removeItem("personal-coach-notice-accepted-v4");
  });
});

describe("a plan whose merge cut its text", () => {
  test("says the plan was shortened", async () => {
    const calls: Array<(value: unknown) => void> = [];
    mocks.coachImportPart.mockImplementation(
      () =>
        new Promise((resolve) => {
          calls.push(resolve);
        }),
    );
    mocks.coachPickDocument.mockResolvedValue({
      text: `${"a".repeat(8_000)}\n${"b".repeat(8_000)}`,
      name: "notes.txt",
      cut: false,
      pictures: [],
      picturesLeftOut: 0,
    });
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
    const plan = {
      proposal: {
        goal: "g".repeat(TRAINING_MAX_PLAN_GOAL_BYTES),
        note: "",
        areas: [],
        weeklyQuestions: [],
        monthlyQuestions: [],
      },
      shortened: false,
    };
    const answer = { entries: [], plan, leftOut: [], unusable: 0, beyondLimit: 0 };
    await act(async () => calls[0](answer));
    await act(async () => {});
    await act(async () => calls[1](answer));
    await act(async () => {});
    expect(query("note-import-plan-shortened")?.textContent).toBe(
      "Coach.Import.Review.PlanShortened",
    );
  });
});

describe("the shortened plan line and the wait for an ended call", () => {
  test("a plan a part's reply cut shows the line without any cut by the merge", async () => {
    let answer: (value: unknown) => void = () => {};
    mocks.coachImportPart.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    mocks.coachPickDocument.mockResolvedValue({
      text: "notes",
      name: "n.txt",
      cut: false,
      pictures: [],
      picturesLeftOut: 0,
    });
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
    await act(async () =>
      answer({
        entries: [],
        plan: {
          proposal: { goal: "g", note: "", areas: [], weeklyQuestions: [], monthlyQuestions: [] },
          shortened: true,
        },
        leftOut: [],
        unusable: 0,
        beyondLimit: 0,
      }),
    );
    await act(async () => {});
    expect(query("note-import-plan-shortened")).not.toBeNull();
  });

  test("after cancel, the parts are asked again only as the ended calls settle, three at a time", async () => {
    const pending: Array<{ reject: (cause: unknown) => void }> = [];
    // The ended command keeps the window's native place until it returns, whatever the abort did.
    mocks.coachImportPart.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          pending.push({ reject });
        }),
    );
    mocks.coachPickDocument.mockResolvedValue({
      text: ["a", "b", "c", "d"].map((letter) => letter.repeat(8_000)).join("\n"),
      name: "n.txt",
      cut: false,
      pictures: [],
      picturesLeftOut: 0,
    });
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
    expect(pending).toHaveLength(3);
    await click("note-import-cancel");
    await click("note-import-discard-keep");
    // The three ended calls have not settled: no part is sent beside them.
    expect(pending).toHaveLength(3);
    await act(async () => pending[0].reject(new CoachCommandError("cancelled")));
    await act(async () => {});
    expect(pending).toHaveLength(4);
    // Closing ends the calls; a dialog opened again waits for them too.
    await act(async () => store.set(noteImportOpenAtom, false));
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
    expect(pending).toHaveLength(4);
    await act(async () => pending[1].reject(new CoachCommandError("cancelled")));
    await act(async () => {});
    expect(pending).toHaveLength(5);
    for (const index of [2, 3]) {
      await act(async () => pending[index].reject(new CoachCommandError("cancelled")));
      await act(async () => {});
    }
    // The new run's three parts run now, and no more.
    expect(pending).toHaveLength(7);
    await act(async () => store.set(noteImportOpenAtom, false));
    for (const call of pending.slice(4)) {
      await act(async () => call.reject(new CoachCommandError("cancelled")));
    }
  });
});

describe("the pictures of a Word document (plan 5c)", () => {
  const PICTURE = "data:image/jpeg;base64,/9j/AAAA";
  const docx: ImportedDocument = {
    text: "# Najdorf\nThe key position: [picture 1]\nA lost scan: [picture 2]",
    name: "Diagrams.docx",
    cut: false,
    pictures: [{ status: "readable", dataUrl: PICTURE }, { status: "notReadable" }],
    picturesLeftOut: 3,
  };

  async function review(entries: unknown[]) {
    mocks.coachPickDocument.mockResolvedValue(docx);
    mocks.coachImportPart.mockResolvedValue({
      entries,
      plan: null,
      leftOut: [],
      unusable: 0,
      beyondLimit: 0,
    });
    await show();
    await click("note-import-choose-file");
    // Nothing is sent before the button that names the provider: the pick is the only command.
    expect(Object.keys(tauriCalls())).toEqual(["coachPickDocument"]);
    await click("note-import-read");
    for (let tick = 0; tick < 6; tick += 1) await act(async () => {});
    expect(query("note-import-review")).not.toBeNull();
  }

  const lesson = (title: string, picture: number | null) => ({
    kind: "lesson",
    title,
    body: "",
    group: null,
    shortened: false,
    picture,
  });

  test("a proposal with a readable picture shows it small and opens it larger", async () => {
    await review([lesson("The key position", 1), lesson("No picture", null)]);
    const pictures = document.body.querySelectorAll('[data-testid="note-import-picture"]');
    expect(pictures).toHaveLength(1);
    const thumbnail = query("note-import-picture-thumbnail") as HTMLButtonElement;
    expect(thumbnail.getAttribute("aria-label")).toBe("Coach.Notebook.Picture.ShowLarger");
    expect(thumbnail.querySelector("img")?.getAttribute("src")).toBe(PICTURE);
    expect(thumbnail.querySelector("img")?.getAttribute("alt")).toBe(
      'Coach.Import.Picture.Alt:{"number":1}',
    );
    expect(query("note-import-picture-large")).toBeNull();
    await click("note-import-picture-thumbnail");
    expect(query("note-import-picture-large")?.getAttribute("src")).toBe(PICTURE);
    // Showing a picture sends nothing.
    expect(Object.keys(tauriCalls()).sort()).toEqual([
      "coachImportCompare",
      "coachImportPart",
      "coachPickDocument",
      "notebookImportCheck",
    ]);
  });

  test("a proposal whose picture is not readable says so and shows no picture", async () => {
    await review([lesson("A lost scan", 2), lesson("Other", null)]);
    expect(query("note-import-picture-thumbnail")).toBeNull();
    expect(query("note-import-picture-not-readable")?.textContent).toBe(
      'Coach.Import.Picture.NotReadable:{"number":2}',
    );
  });

  test("a picture number the import has no entry for is ignored", async () => {
    await review([lesson("Pasted marker", 7), lesson("Other", null)]);
    expect(query("note-import-picture")).toBeNull();
  });

  test("the review counts the pictures left out by the bounds", async () => {
    await review([lesson("The key position", 1), lesson("Other", null)]);
    expect(query("note-import-pictures-left-out")?.textContent).toBe(
      'Coach.Import.Review.PicturesLeftOut:{"count":3}',
    );
  });
});

describe("reading, confirming and saving the positions of the pictures (plan 5c, V3, V4)", () => {
  const KP = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
  const pictures = ["AA", "BB", "CC", "DD"].map((data) => ({
    status: "readable" as const,
    dataUrl: `data:image/jpeg;base64,${data}`,
  }));
  type ReadCall = {
    read: { connection: string; model: string; effort?: string; picture: string };
    signal: AbortSignal;
    resolve: (value: unknown) => void;
    reject: (cause: unknown) => void;
  };
  let reads: ReadCall[];

  beforeEach(() => {
    reads = [];
    mocks.coachReadPosition.mockImplementation(
      (read: ReadCall["read"], options: { signal: AbortSignal }) =>
        new Promise((resolve, reject) => {
          reads.push({ read, signal: options.signal, resolve, reject });
        }),
    );
  });

  // A read's command that never settled would hold the next test's buttons (the window's tracker
  // outlives the dialog, as it should): every read settles before the next test.
  afterEach(async () => {
    for (const call of reads) call.reject(new CoachCommandError("cancelled"));
    for (let tick = 0; tick < 4; tick += 1) await act(async () => {});
  });

  const proposal = (title: string, picture: number | null, kind = "note") => ({
    kind,
    title,
    body: "",
    group: null,
    shortened: false,
    picture,
  });

  async function review(entries = [proposal("A", 1), proposal("B", 2), proposal("C", 3)]) {
    mocks.coachPickDocument.mockResolvedValue({
      text: "[picture 1] [picture 2] [picture 3] [picture 4]",
      name: "Diagrams.docx",
      cut: false,
      pictures,
      picturesLeftOut: 0,
    });
    mocks.coachImportPart.mockResolvedValue({
      entries,
      plan: null,
      leftOut: [],
      unusable: 0,
      beyondLimit: 0,
    });
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
    for (let tick = 0; tick < 6; tick += 1) await act(async () => {});
    expect(query("note-import-review")).not.toBeNull();
  }

  const all = (testId: string) =>
    Array.from(document.querySelectorAll(`[data-testid="${testId}"]`)) as HTMLButtonElement[];

  const card = (index: number) => all("note-import-proposal")[index] as unknown as HTMLElement;

  async function clickIn(element: Element, testId: string) {
    const target = element.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
    expect(target).not.toBeNull();
    await act(async () => target!.click());
    await act(async () => {});
  }

  async function settle(index: number, value: unknown, fail = false) {
    await act(async () => (fail ? reads[index].reject(value) : reads[index].resolve(value)));
    for (let tick = 0; tick < 4; tick += 1) await act(async () => {});
  }

  async function setField(element: Element, value: string) {
    const field = element.querySelector('[data-testid="note-import-read-fen"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  test("nothing is read before a button that names the provider; the read sends the picture with the import's connection", async () => {
    await review();
    expect(Object.keys(tauriCalls())).not.toContain("coachReadPosition");
    const read = card(0).querySelector('[data-testid="note-import-picture-read"]')!;
    expect(read.textContent).toBe('Coach.Import.Picture.Read:{"provider":"OpenAI"}');
    expect(query("note-import-read-all")?.textContent).toBe(
      'Coach.Import.Picture.ReadAll:{"number":3,"provider":"OpenAI"}',
    );
    await clickIn(card(0), "note-import-picture-read");
    expect(reads).toHaveLength(1);
    expect(reads[0].read).toEqual({
      connection: "conn-1",
      model: "gpt-test",
      effort: undefined,
      picture: "data:image/jpeg;base64,AA",
    });
  });

  test("while a read runs, every reading button is held, also after Stop until its command has settled", async () => {
    await review();
    await clickIn(card(0), "note-import-picture-read");
    expect(card(0).querySelector('[data-testid="note-import-picture-reading"]')).not.toBeNull();
    for (const button of all("note-import-picture-read")) expect(button.disabled).toBe(true);
    expect((query("note-import-read-all") as HTMLButtonElement).disabled).toBe(true);
    await clickIn(card(0), "note-import-picture-stop");
    expect(reads[0].signal.aborted).toBe(true);
    // Stopped, but the command has not settled: the buttons stay held.
    for (const button of all("note-import-picture-read")) expect(button.disabled).toBe(true);
    // Its rejection after Stop is ignored and changes nothing.
    await settle(0, new CoachCommandError("cancelled"), true);
    expect(query("note-import-picture-failed")).toBeNull();
    for (const button of all("note-import-picture-read")) expect(button.disabled).toBe(false);
  });

  test("try again is held while another read runs", async () => {
    await review();
    await clickIn(card(2), "note-import-picture-read");
    await settle(0, new CoachCommandError("network"), true);
    const retry = () =>
      card(2).querySelector('[data-testid="note-import-picture-retry"]') as HTMLButtonElement;
    expect(retry().disabled).toBe(false);
    await clickIn(card(0), "note-import-picture-read");
    expect(retry().disabled).toBe(true);
    await settle(1, { status: "noBoard" });
    expect(retry().disabled).toBe(false);
  });

  test("a read ended by closing the dialog holds the reopened dialog's buttons until it has settled", async () => {
    await review();
    await clickIn(card(0), "note-import-picture-read");
    const close = document.querySelector(".mantine-Modal-close") as HTMLButtonElement;
    await act(async () => close.click());
    expect(reads[0].signal.aborted).toBe(true);
    await click("note-import-discard-confirm");
    expect(dialogShown()).toBe(false);
    await review();
    for (const button of all("note-import-picture-read")) expect(button.disabled).toBe(true);
    expect((query("note-import-read-all") as HTMLButtonElement).disabled).toBe(true);
    await settle(0, new CoachCommandError("cancelled"), true);
    for (const button of all("note-import-picture-read")) expect(button.disabled).toBe(false);
  });

  test("a confirmed position can be removed, and a proposal that is no longer a lesson says it keeps none", async () => {
    await review();
    await clickIn(card(0), "note-import-picture-read");
    await settle(0, { status: "position", fen: KP, orientation: "white" });
    await clickIn(card(0), "note-import-read-use");
    const lesson = () => query("note-import-kind-lesson")!;
    await clickIn(lesson(), "note-import-edit");
    const note = lesson().querySelector(
      '[data-testid="note-import-editor-kind"] input[value="note"]',
    ) as HTMLInputElement;
    await act(async () => note.click());
    await clickIn(lesson(), "note-import-editor-done");
    const moved = query("note-import-kind-note")!;
    expect(moved.querySelector('[data-testid="note-import-position-needs-lesson"]')).not.toBeNull();
    expect(moved.querySelector('[data-testid="mock-mini-board"]')).toBeNull();

    // Back to a lesson: the position is there again, and Remove position takes it away.
    await clickIn(moved.querySelector('[data-testid="note-import-proposal"]')!, "note-import-edit");
    const lessonKind = document.querySelector(
      '[data-testid="note-import-editor-kind"] input[value="lesson"]',
    ) as HTMLInputElement;
    await act(async () => lessonKind.click());
    await click("note-import-editor-done");
    expect(lesson().querySelector('[data-testid="note-import-position-confirmed"]')).not.toBeNull();
    await clickIn(lesson(), "note-import-position-remove");
    expect(lesson().querySelector('[data-testid="note-import-position-confirmed"]')).toBeNull();
    expect(lesson().querySelector('[data-testid="note-import-picture-read"]')).not.toBeNull();
  });

  test("use all positions shown is disabled while every shown position is refused", async () => {
    await review();
    await clickIn(card(0), "note-import-picture-read");
    await settle(0, { status: "position", fen: KP, orientation: "white" });
    expect((query("note-import-use-all") as HTMLButtonElement).disabled).toBe(false);
    await setField(card(0), "not a fen");
    expect((query("note-import-use-all") as HTMLButtonElement).disabled).toBe(true);
  });

  test("a read position stands on a board beside the picture; a refused change disables use; use makes a lesson", async () => {
    await review();
    await clickIn(card(0), "note-import-picture-read");
    await settle(0, { status: "position", fen: KP, orientation: "black" });
    const board = card(0).querySelector('[data-testid="mock-mini-board"]')!;
    expect(board.getAttribute("data-fen")).toBe(KP);
    expect(board.getAttribute("data-orientation")).toBe("black");
    expect(card(0).querySelector('[data-testid="note-import-picture-thumbnail"]')).not.toBeNull();
    const use = () =>
      card(0).querySelector('[data-testid="note-import-read-use"]') as HTMLButtonElement;
    const flip = () =>
      card(0).querySelector('[data-testid="note-import-read-flip-board"]') as HTMLButtonElement;
    const black = () =>
      card(0).querySelector(
        '[data-testid="note-import-read-side-to-move"] input[value="black"]',
      ) as HTMLInputElement;
    expect(use().disabled).toBe(false);

    // A readable position that is refused (the side not to move in check) keeps the controls.
    await setField(card(0), "4k2R/8/8/8/8/8/8/4K3 w - - 0 1");
    expect(use().disabled).toBe(true);
    expect(card(0).textContent).toContain("Coach.Notebook.Validation");
    expect(flip().disabled).toBe(false);
    expect(black().disabled).toBe(false);
    await act(async () => black().click());
    expect(use().disabled).toBe(false);

    // Text that is no FEN at all disables the orientation and the side to move.
    await setField(card(0), "not a fen");
    expect(use().disabled).toBe(true);
    expect(flip().disabled).toBe(true);
    expect(black().disabled).toBe(true);

    await setField(card(0), KP);
    await act(async () => flip().click());
    expect(
      card(0).querySelector('[data-testid="mock-mini-board"]')!.getAttribute("data-orientation"),
    ).toBe("white");
    await act(async () => use().click());
    await act(async () => {});
    // The proposal is now a lesson with that position.
    const lessons = query("note-import-kind-lesson")!;
    expect(lessons.textContent).toContain("A");
    expect(lessons.querySelector('[data-testid="note-import-position-confirmed"]')).not.toBeNull();
    expect(lessons.querySelector('[data-testid="mock-mini-board"]')!.getAttribute("data-fen")).toBe(
      KP,
    );

    mocks.notebookImportSave.mockResolvedValue(3);
    await click("note-import-save");
    const [entries] = mocks.notebookImportSave.mock.calls[0] as [Record<string, unknown>[]];
    expect(entries.find((entry) => entry.title === "A")).toEqual({
      kind: "lesson",
      title: "A",
      body: "",
      group: null,
      positionFen: KP,
      orientation: "white",
    });
    expect(entries.find((entry) => entry.title === "B")).not.toHaveProperty("positionFen");
  });

  test("no position leaves the proposal as it was; no board and a failed read show as such", async () => {
    await review();
    await clickIn(card(0), "note-import-picture-read");
    await settle(0, { status: "position", fen: KP, orientation: "white" });
    await clickIn(card(0), "note-import-read-no-position");
    expect(card(0).querySelector('[data-testid="note-import-read-fen"]')).toBeNull();
    expect(query("note-import-kind-note")?.textContent).toContain("A");

    await clickIn(card(1), "note-import-picture-read");
    await settle(1, { status: "noBoard" });
    expect(card(1).querySelector('[data-testid="note-import-picture-no-board"]')).not.toBeNull();

    await clickIn(card(2), "note-import-picture-read");
    await settle(2, new CoachCommandError("positionUnreadable"), true);
    const failed = card(2).querySelector('[data-testid="note-import-picture-failed"]')!;
    expect(failed.textContent).toContain("Coach.Import.Picture.Error.PositionUnreadable");
    await clickIn(card(2), "note-import-picture-retry");
    expect(reads).toHaveLength(4);
  });

  test("Read all reads one picture after another with its progress, and Stop ends it with a line", async () => {
    await review();
    await click("note-import-read-all");
    expect(reads).toHaveLength(1);
    expect(query("note-import-read-all-progress")?.textContent).toContain(
      'Coach.Import.Picture.ReadAllProgress:{"number":1,"total":3}',
    );
    await settle(0, { status: "position", fen: KP, orientation: "white" });
    expect(reads).toHaveLength(2);
    expect(reads[1].read.picture).toBe("data:image/jpeg;base64,BB");
    await click("note-import-read-all-stop");
    expect(reads[1].signal.aborted).toBe(true);
    expect(query("note-import-read-all-end")?.textContent).toBe(
      "Coach.Import.Picture.ReadAllStopped",
    );
    await settle(1, new CoachCommandError("cancelled"), true);
    expect(reads).toHaveLength(2);
    // Use all positions shown takes the read one.
    await click("note-import-use-all");
    expect(query("note-import-kind-lesson")?.textContent).toContain("A");
  });

  test("Read all goes on after a picture's own failure and stops after three in a row", async () => {
    await review([proposal("A", 1), proposal("B", 2), proposal("C", 3), proposal("D", 4)]);
    await click("note-import-read-all");
    await settle(0, new CoachCommandError("positionUnreadable"), true);
    await settle(1, new CoachCommandError("network"), true);
    expect(query("note-import-read-all-end")).toBeNull();
    await settle(2, new CoachCommandError("limitExceeded"), true);
    expect(reads).toHaveLength(3);
    expect(query("note-import-read-all-end")?.textContent).toContain(
      "Coach.Import.Picture.ReadAllFailures",
    );
  });

  test("Read all stops at once on any other code, with the reason", async () => {
    await review();
    await click("note-import-read-all");
    await settle(0, new CoachCommandError("imagesUnsupported"), true);
    expect(reads).toHaveLength(1);
    expect(query("note-import-read-all-end")?.textContent).toBe(
      'Coach.Import.Picture.ReadAllError:{"error":"Picture.Error.ImagesUnsupported"}',
    );
  });

  test("saving and closing first end a running read", async () => {
    await review();
    await clickIn(card(0), "note-import-picture-read");
    mocks.notebookImportSave.mockResolvedValue(3);
    await click("note-import-save");
    expect(reads[0].signal.aborted).toBe(true);
    await settle(0, { status: "position", fen: KP, orientation: "white" });

    await review();
    await clickIn(card(0), "note-import-picture-read");
    const close = document.querySelector(".mantine-Modal-close") as HTMLButtonElement;
    await act(async () => close.click());
    expect(reads[1].signal.aborted).toBe(true);
  });
});

describe("reading the rest of a long text after the 600 bound (step 8, R1.3)", () => {
  // The tests that call readUntilTheBound() render a review of 600 proposals (the bound): measured
  // 0.7–2.1 s alone locally, and one exceeded the 5 s default under the full CI frontend job
  // (f-20261208-01), the same cause as GameNoteDialog's f-20261129-04.
  const BOUND_TEST_TIMEOUT_MS = 15_000;
  let calls: PartCall[];

  beforeEach(() => {
    calls = [];
    store.set(coachConnectionHandlesAtom, ["conn-1"]);
    mocks.coachImportPart.mockImplementation(
      (input: PartCall["input"], options: { signal: AbortSignal }) =>
        new Promise((resolve, reject) => {
          options.signal.addEventListener("abort", () =>
            reject(new CoachCommandError("cancelled")),
          );
          calls.push({ input, signal: options.signal, resolve, reject });
        }),
    );
    mocks.notebookImportSave.mockResolvedValue(590);
  });

  const threeParts = `${"a".repeat(8_000)}\n${"b".repeat(8_000)}\n${"c".repeat(8_000)}`;
  const notes = (count: number, from: number) =>
    Array.from({ length: count }, (_, i) => ({
      kind: "note",
      title: `E${from + i}`,
      body: "",
      group: null,
      shortened: false,
    }));
  const reply = (entries: unknown[]) => ({
    entries,
    plan: null,
    leftOut: [],
    unusable: 0,
    beyondLimit: 0,
  });

  async function answer(index: number, value: unknown) {
    await act(async () => calls[index].resolve(value));
    for (let tick = 0; tick < 4; tick += 1) await act(async () => {});
  }

  /** Reads the three parts until the bound stops the reading at the second. */
  async function readUntilTheBound(plan: unknown = null) {
    expect(splitIntoParts(threeParts)).toHaveLength(3);
    mocks.coachPickDocument.mockResolvedValue({
      text: threeParts,
      name: "notes.txt",
      cut: false,
      pictures: [],
      picturesLeftOut: 0,
    });
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
    // Step 11a, R5: the three parts are read at the same time.
    expect(calls).toHaveLength(3);
    await answer(0, { ...reply(notes(590, 0)), plan });
    await answer(1, reply(notes(11, 590)));
    // Part 3's call is ended through its reservation when the bound is reached.
    expect(calls[2].signal.aborted).toBe(true);
    expect(query("note-import-review")).not.toBeNull();
    expect(query("note-import-not-read-limit")?.textContent).toBe(
      'Coach.Import.Review.NotReadLimit:{"count":2,"parts":"2, 3"}',
    );
  }

  test(
    "after a save the dialog offers the parts left, and the continuation reads them numbered on",
    async () => {
      await readUntilTheBound();
      await click("note-import-save");
      expect(store.get(noteImportOpenAtom)).toBe(true);
      expect(query("note-import-end-saved")?.textContent).toBe(
        'Coach.Import.End.Saved:{"count":590}',
      );
      expect(query("note-import-end-remaining")?.textContent).toBe(
        'Coach.Import.End.Remaining:{"count":2}',
      );
      expect(query("note-import-continue")?.textContent).toBe(
        'Coach.Import.End.ReadRest:{"count":2}',
      );
      await click("note-import-continue");
      expect(calls).toHaveLength(5);
      expect(calls[3].input).toMatchObject({
        connection: "conn-1",
        model: "gpt-test",
        part: "b".repeat(8_000),
        number: 2,
        total: 3,
      });
      expect(calls[4].input).toMatchObject({ part: "c".repeat(8_000), number: 3, total: 3 });
      expect(query("note-import-progress")?.textContent).toBe(
        'Coach.Import.ProgressParts:{"first":2,"last":3,"total":3}',
      );
      await answer(3, reply(notes(1, 0)));
      await answer(4, reply(notes(1, 1)));
      // The continuation's own review: its proposals only, everything read.
      expect(document.querySelectorAll('[data-testid="note-import-proposal"]')).toHaveLength(2);
      expect(query("note-import-not-read-limit")).toBeNull();
      // Saving it closes the dialog: nothing is left.
      await click("note-import-save");
      expect(store.get(noteImportOpenAtom)).toBe(false);
    },
    BOUND_TEST_TIMEOUT_MS,
  );

  test(
    "after a discard the same offer is shown, without a saved line; Close ends the import",
    async () => {
      await readUntilTheBound();
      const close = document.querySelector<HTMLButtonElement>(".mantine-Modal-close");
      await act(async () => close!.click());
      await click("note-import-discard-confirm");
      expect(store.get(noteImportOpenAtom)).toBe(true);
      expect(query("note-import-end")).not.toBeNull();
      expect(query("note-import-end-saved")).toBeNull();
      expect(query("note-import-continue")).not.toBeNull();
      await click("note-import-end-close");
      expect(store.get(noteImportOpenAtom)).toBe(false);
      expect(mocks.notebookImportSave).not.toHaveBeenCalled();
    },
    BOUND_TEST_TIMEOUT_MS,
  );

  const plan = {
    proposal: {
      goal: "Reach 1800",
      note: "",
      areas: [],
      weeklyQuestions: [],
      monthlyQuestions: [],
    },
    shortened: false,
  };

  test(
    "an unopened plan stands beside the parts left, and reading on asks before it is lost",
    async () => {
      await readUntilTheBound(plan);
      await click("note-import-save");
      expect(query("note-import-plan")).not.toBeNull();
      expect(query("note-import-end-remaining")).not.toBeNull();
      await click("note-import-continue");
      expect(calls).toHaveLength(3);
      await click("note-import-discard-plan-confirm");
      expect(calls).toHaveLength(5);
      expect(query("note-import-reading")).not.toBeNull();
    },
    BOUND_TEST_TIMEOUT_MS,
  );

  test(
    "a quit after reading on was asked for and kept back gives the plan up and reads nothing",
    async () => {
      await readUntilTheBound(plan);
      await click("note-import-save");
      await click("note-import-continue");
      await click("note-import-discard-plan-keep");
      const quit = vi.fn();
      await act(async () => void askChangedForm(quit));
      await click("note-import-discard-plan-confirm");
      expect(quit).toHaveBeenCalledOnce();
      expect(calls).toHaveLength(3);
      expect(store.get(noteImportOpenAtom)).toBe(false);
    },
    BOUND_TEST_TIMEOUT_MS,
  );

  test(
    "a discard gives the plan up: the end view offers the parts left alone",
    async () => {
      await readUntilTheBound(plan);
      const close = document.querySelector<HTMLButtonElement>(".mantine-Modal-close");
      await act(async () => close!.click());
      await click("note-import-discard-confirm");
      expect(query("note-import-end-remaining")).not.toBeNull();
      expect(query("note-import-plan")).toBeNull();
      await click("note-import-end-close");
      expect(store.get(noteImportOpenAtom)).toBe(false);
    },
    BOUND_TEST_TIMEOUT_MS,
  );

  test(
    "a failed save keeps the review with its error and offers nothing",
    async () => {
      mocks.notebookImportSave.mockRejectedValue(new NotebookCommandError("full"));
      await readUntilTheBound();
      await click("note-import-save");
      expect(query("note-import-save-error")?.textContent).toBe("Coach.Notebook.Error.Full");
      expect(query("note-import-review")).not.toBeNull();
      expect(query("note-import-end")).toBeNull();
      expect(query("note-import-continue")).toBeNull();
    },
    BOUND_TEST_TIMEOUT_MS,
  );

  test(
    "when the connection no longer has the accepted notice, the end view shows the gate's text and the notice instead",
    async () => {
      await readUntilTheBound();
      await click("note-import-save");
      expect(query("note-import-continue")).not.toBeNull();
      await act(async () => store.set(personalCoachNoticeAcceptedAtom, []));
      expect(query("note-import-continue")).toBeNull();
      expect(query("note-import-end-gate")?.textContent).toBe(
        'Coach.Import.CoachOff:{"provider":"OpenAI"}PersonalCoach.ShowNotice',
      );
      // A removed connection shows the text for no connection.
      await act(async () => store.set(coachConnectionHandlesAtom, []));
      expect(query("note-import-end-gate")?.textContent).toBe("Coach.Import.NoConnection");
      expect(calls).toHaveLength(3);
    },
    BOUND_TEST_TIMEOUT_MS,
  );

  test("parts skipped after a failure are listed as not read but never offered", async () => {
    mocks.coachPickDocument.mockResolvedValue({
      text: threeParts,
      name: "notes.txt",
      cut: false,
      pictures: [],
      picturesLeftOut: 0,
    });
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
    await answer(0, reply(notes(3, 0)));
    await act(async () => calls[1].reject(new CoachCommandError("network")));
    await act(async () => {});
    await click("note-import-skip");
    await answer(2, reply(notes(1, 3)));
    expect(query("note-import-not-read")?.textContent).toBe(
      'Coach.Import.Review.NotRead:{"count":1,"parts":"2"}',
    );
    expect(query("note-import-not-read-limit")).toBeNull();
    await click("note-import-save");
    // Nothing was left by the bound: the save closes the dialog as before.
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });
});

describe("saving beside an open editor or an unopened plan (f-20261229-23)", () => {
  const plan = (goal: string) => ({
    proposal: { goal, note: "", areas: [], weeklyQuestions: [], monthlyQuestions: [] },
    shortened: false,
  });

  /** One part answered with two notes and the given plan: the review is open. */
  async function review(proposed: unknown = null, titles = ["First", "Second"]) {
    mocks.coachImportPart.mockResolvedValue({
      entries: titles.map((title) => ({
        kind: "note",
        title,
        body: `${title} body`,
        group: null,
        shortened: false,
        picture: null,
      })),
      plan: proposed,
      leftOut: [],
      unusable: 0,
      beyondLimit: 0,
    });
    mocks.notebookImportSave.mockResolvedValue(2);
    await show();
    await click("note-import-paste-text");
    await type("note-import-paste-field", "First idea.");
    await click("note-import-read");
    for (let tick = 0; tick < 4; tick += 1) await act(async () => {});
    expect(query("note-import-review")).not.toBeNull();
  }

  const savedEntries = () => mocks.notebookImportSave.mock.calls[0][0] as { title: string }[];
  const closeDialog = () =>
    act(async () => document.querySelector<HTMLButtonElement>(".mantine-Modal-close")!.click());

  test("the text of an open editor is saved without Done", async () => {
    await review();
    await click("note-import-edit");
    await type("note-import-editor-title", " Corrected ");
    await type("note-import-editor-body", "Corrected body");
    await type("note-import-editor-group", "Plans");
    await click("note-import-save");
    expect(savedEntries()).toEqual([
      { kind: "note", title: "Corrected", body: "Corrected body", group: "Plans" },
      { kind: "note", title: "Second", body: "Second body", group: null },
    ]);
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  test("leaving the Coach page and coming back keeps the review with its edits (f-20261229-24)", async () => {
    await review();
    await click("note-import-edit");
    await type("note-import-editor-title", "Taken");
    await click("note-import-editor-done");
    await click("note-import-edit");
    await type("note-import-editor-body", "Half typed");
    await leaveCoachPage();
    expect(dialogShown()).toBe(false);
    expect(store.get(noteImportOpenAtom)).toBe(true);
    await returnToCoachPage();
    expect((query("note-import-editor-body") as HTMLTextAreaElement).value).toBe("Half typed");
    await click("note-import-save");
    expect(savedEntries().slice(0, 1)).toEqual([
      { kind: "note", title: "Taken", body: "Half typed", group: null },
    ]);
  });

  test("Done and then save sends the edit; Cancel and then save sends the text from before", async () => {
    await review();
    await click("note-import-edit");
    await type("note-import-editor-title", "Taken");
    await click("note-import-editor-done");
    await click("note-import-edit");
    await type("note-import-editor-title", "Dropped");
    const cancel = [...query("note-import-editor")!.querySelectorAll("button")].find(
      (button) => button.textContent === "Common.Cancel",
    )!;
    await act(async () => cancel.click());
    await click("note-import-save");
    expect(savedEntries().map(({ title }) => title)).toEqual(["Taken", "Second"]);
  });

  test("an open editor that breaks a bound holds the save and its field is shown", async () => {
    const scrolled = vi.fn();
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      await review();
      await click("note-import-edit");
      await type("note-import-editor-title", "");
      await click("note-import-save");
      expect(mocks.notebookImportSave).not.toHaveBeenCalled();
      const field = query("note-import-editor-title");
      expect(scrolled.mock.contexts).toEqual([field]);
      expect(document.activeElement).toBe(field);
      expect(query("note-import-editor")?.textContent).toContain(
        "Coach.Notebook.Validation.TitleRequired",
      );
      // Switched off, the proposal is not saved, so its editor holds nothing.
      const include = document.querySelector<HTMLInputElement>(
        '[data-testid="note-import-include"]',
      )!;
      await act(async () => include.click());
      await click("note-import-save");
      expect(savedEntries().map(({ title }) => title)).toEqual(["Second"]);
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  });

  test("a refused save keeps the review with the taken text", async () => {
    await review();
    mocks.notebookImportSave.mockRejectedValue(new NotebookCommandError("storage"));
    await click("note-import-edit");
    await type("note-import-editor-title", "Corrected");
    await click("note-import-save");
    expect(query("note-import-save-error")).not.toBeNull();
    expect(query("note-import-proposal")?.textContent).toContain("Corrected");
  });

  test("leaving the Coach page keeps the end view with its unopened plan and hides its question", async () => {
    await review(plan("Reach 1800"));
    await click("note-import-save");
    onShow.mockClear();
    await click("note-import-end-close");
    expect(onShow).not.toHaveBeenCalled();
    expect(query("note-import-discard-plan-confirm")).not.toBeNull();
    await leaveCoachPage();
    expect(dialogShown()).toBe(false);
    expect(store.get(noteImportOpenAtom)).toBe(true);
    await returnToCoachPage();
    expect(query("note-import-plan")?.textContent).toContain("Reach 1800");
    await click("note-import-discard-plan-confirm");
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  test("a quit over an unopened plan asks its question", async () => {
    await review(plan("Reach 1800"));
    await click("note-import-save");
    await leaveCoachPage();
    onShow.mockClear();
    const quit = vi.fn();
    await act(async () => void askChangedForm(quit));
    expect(onShow).toHaveBeenCalledOnce();
    await returnToCoachPage();
    await click("note-import-discard-plan-confirm");
    expect(quit).toHaveBeenCalledOnce();
    expect(hasChangedForm()).toBe(false);
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  test("a save with an unopened plan keeps the plan reachable, and closing asks", async () => {
    await review(plan("Reach 1800"));
    await click("note-import-save");
    expect(store.get(noteImportOpenAtom)).toBe(true);
    expect(query("note-import-end-saved")?.textContent).toBe('Coach.Import.End.Saved:{"count":2}');
    expect(query("note-import-end-remaining")).toBeNull();
    expect(query("note-import-continue")).toBeNull();
    expect(query("note-import-plan")?.textContent).toContain("Reach 1800");

    await closeDialog();
    await click("note-import-discard-plan-keep");
    expect(query("note-import-plan")).not.toBeNull();
    await click("note-import-end-close");
    await click("note-import-discard-plan-confirm");
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  test("a plan opened on the end view closes without a question", async () => {
    await review(plan("Reach 1800"));
    await click("note-import-save");
    await click("personal-coach-proposal-review");
    expect(store.get(planProposalReviewRequestAtom)).not.toBeNull();
    await click("note-import-end-close");
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  test("a plan opened while the save runs closes the dialog with the save", async () => {
    await review(plan("Reach 1800"));
    let finish: (value: number) => void = () => {};
    mocks.notebookImportSave.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await click("note-import-save");
    await click("personal-coach-proposal-review");
    await act(async () => finish(2));
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  test("a review of a plan alone asks on closing until the plan was opened", async () => {
    await review(plan("Reach 1800"), []);
    await closeDialog();
    await click("note-import-discard-keep");
    await click("personal-coach-proposal-review");
    await closeDialog();
    expect(query("note-import-discard-keep")).toBeNull();
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  test("a plan opened before the save closes the dialog with the save", async () => {
    await review(plan("Reach 1800"));
    await click("personal-coach-proposal-review");
    await click("note-import-save");
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });
});
