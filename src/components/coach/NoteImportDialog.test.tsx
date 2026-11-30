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
  coachImportPart: vi.fn(),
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
          if (command === "coachImportPart") return mocks.coachImportPart(...args);
          if (command === "notebookGetTrainingPlan")
            return Promise.resolve({ plan: mocks.trainingPlan.current });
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
const { MAX_IMPORT_TEXT_BYTES, splitIntoParts } = await import("@/utils/coach/importParts");
const { coachSectionAtom, coachTrainingViewAtom, planProposalReviewRequestAtom } =
  await import("./coachPageState");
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
  mocks.trainingPlan.current = null;
  mocks.coachPickDocument.mockReset();
  mocks.coachImportPart.mockReset();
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
    mocks.coachPickDocument.mockResolvedValue({ text, name: "notes.txt", cut: false });
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
  }

  async function answer(index: number, value: unknown) {
    await act(async () => calls[index].resolve(value));
    await act(async () => {});
  }

  const reply = (entries: unknown[], fields: Record<string, unknown> = {}) => ({
    entries,
    plan: null,
    leftOut: [],
    dropped: 0,
    ...fields,
  });

  test("each part is asked in order with its number, heading and the interface language", async () => {
    await startReading();
    expect(query("note-import-progress")?.textContent).toBe(
      'Coach.Import.Progress:{"number":1,"total":2}',
    );
    expect(calls).toHaveLength(1);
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
    await answer(0, reply([{ kind: "note", title: "A", body: "", group: null, shortened: false }]));
    expect(calls).toHaveLength(2);
    expect(calls[1].input).toMatchObject({ number: 2, total: 2, heading: "Openings" });
    expect(calls[1].input.part).toBe(parts[1].text);
    expect(query("note-import-found")?.textContent).toBe('Coach.Import.Found:{"count":1}');
  });

  test("a failed part shows its error with both choices; try again asks the part once more", async () => {
    await startReading();
    await act(async () => calls[0].reject(new CoachCommandError("rateLimited")));
    await act(async () => {});
    const failed = query("note-import-part-failed");
    expect(failed?.textContent).toContain('Coach.Import.PartFailed:{"number":1}');
    expect(failed?.textContent).toContain("Coach.Error.RateLimited");
    await click("note-import-retry");
    expect(calls).toHaveLength(2);
    expect(calls[1].input.number).toBe(1);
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

  test("cancel ends the running call through its reservation and asks once before discarding", async () => {
    await startReading();
    await click("note-import-cancel");
    expect(calls[0].signal.aborted).toBe(true);
    expect(query("note-import-discard")).not.toBeNull();
    // Keep importing asks the part again.
    await click("note-import-discard-keep");
    expect(calls).toHaveLength(2);
    expect(calls[1].input.number).toBe(1);
    // A late answer of the ended call changes nothing.
    await answer(
      0,
      reply([{ kind: "note", title: "late", body: "", group: null, shortened: false }]),
    );
    expect(query("note-import-found")?.textContent).toBe('Coach.Import.Found:{"count":0}');

    await click("note-import-cancel");
    expect(calls[1].signal.aborted).toBe(true);
    await click("note-import-discard-confirm");
    expect(store.get(noteImportOpenAtom)).toBe(false);
  });

  test("closing the dialog during a call ends it, and its late answer changes nothing", async () => {
    await startReading();
    await act(async () => store.set(noteImportOpenAtom, false));
    expect(calls[0].signal.aborted).toBe(true);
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
          dropped: 3,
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
    expect(query("note-import-dropped")?.textContent).toBe(
      'Coach.Import.Review.Dropped:{"count":3}',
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
    const answer = { entries: [], plan, leftOut: [], dropped: 0 };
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
    mocks.coachPickDocument.mockResolvedValue({ text: "notes", name: "n.txt", cut: false });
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
        dropped: 0,
      }),
    );
    await act(async () => {});
    expect(query("note-import-plan-shortened")).not.toBeNull();
  });

  test("after cancel, the part is asked again only once the ended call has settled", async () => {
    const pending: Array<{ reject: (cause: unknown) => void }> = [];
    // The ended command keeps the window's native slot until it returns, whatever the abort did.
    mocks.coachImportPart.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          pending.push({ reject });
        }),
    );
    mocks.coachPickDocument.mockResolvedValue({ text: "notes", name: "n.txt", cut: false });
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
    expect(pending).toHaveLength(1);
    await click("note-import-cancel");
    await click("note-import-discard-keep");
    expect(pending).toHaveLength(1);
    await act(async () => pending[0].reject(new CoachCommandError("cancelled")));
    await act(async () => {});
    expect(pending).toHaveLength(2);
    // Closing ends the second call; a dialog opened again waits for it too.
    await act(async () => store.set(noteImportOpenAtom, false));
    await show();
    await click("note-import-choose-file");
    await click("note-import-read");
    expect(pending).toHaveLength(2);
    await act(async () => pending[1].reject(new CoachCommandError("cancelled")));
    await act(async () => {});
    expect(pending).toHaveLength(3);
    await act(async () => pending[2].reject(new CoachCommandError("cancelled")));
  });
});
