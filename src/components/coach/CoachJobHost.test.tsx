import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CoachJob } from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import type { CoachJobActivity } from "@/state/coachJobs";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  coachJob: vi.fn(),
  coachJobChange: vi.fn(),
  coachJobUndo: vi.fn(),
  listen: vi.fn(),
  stopListening: vi.fn(),
  refreshAfterCoachUndo: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (key: string, values?: object) => (values ? `${key}:${JSON.stringify(values)}` : key),
  }),
}));
vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      coachJob: mocks.coachJob,
      coachJobChange: mocks.coachJobChange,
      coachJobUndo: mocks.coachJobUndo,
    },
    tauriSubscriptions: { ...actual.tauriSubscriptions, coachJobChanged: mocks.listen },
  };
});
vi.mock("@/utils/coach/lookupDatabases", () => ({
  loadTurnDatabases: async () => ({ reviewSources: [{ sourceId: "src" }] }),
}));
vi.mock("@/state/personalCoachTurns", () => ({
  refreshAfterCoachUndo: mocks.refreshAfterCoachUndo,
}));

const { coachJobActivityAtom, coachJobAtom, readCoachJob, showCoachJob } =
  await import("@/state/coachJobs");
const { coachNotebookRevisionAtom } = await import("@/state/coachNotebookRevision");
const { CoachJobHost } = await import("./CoachJobHost");
const { CoachJobLine } = await import("./CoachJobLine");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const running: CoachJob = {
  id: "job",
  title: "Translate",
  status: "running",
  connection: "conn",
  total: 5,
  done: 2,
  pending: [2, 3, 4],
  exceptions: [],
  changes: 3,
};

type Run = {
  id: string;
  show: (activity: CoachJobActivity) => void;
  signal: AbortSignal;
  end: () => void;
  fail: (cause: Error) => void;
};
let runs: Run[];
let changed: () => void;
let host: HTMLDivElement;
let root: Root;
let atoms: ReturnType<typeof createStore>;

const loadRunner = (async () => ({
  runCoachJobHere: (_atoms: unknown, id: string, show: Run["show"], signal: AbortSignal) =>
    new Promise<void>((end, fail) => {
      runs.push({ id, show, signal, end, fail });
    }),
})) as never;

async function render(ui: ReactNode) {
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={atoms}>{ui}</Provider>
      </MantineProvider>,
    ),
  );
}
const both = (
  <>
    <CoachJobHost loadRunner={loadRunner} />
    <CoachJobLine />
  </>
);
const line = () => host.querySelector('[data-testid="coach-job-line"]')?.textContent ?? "";
const buttons = () => [...host.querySelectorAll("button")].map((button) => button.textContent);
const click = (label: string) =>
  act(async () =>
    [...host.querySelectorAll("button")].find((button) => button.textContent === label)!.click(),
  );
async function show(job: CoachJob) {
  mocks.coachJob.mockResolvedValue(job);
  await act(async () => atoms.set(coachJobAtom, job));
}

beforeEach(() => {
  installMatchMediaStub();
  vi.clearAllMocks();
  runs = [];
  mocks.listen.mockImplementation(async (callback: () => void) => {
    changed = callback;
    return mocks.stopListening;
  });
  mocks.coachJob.mockResolvedValue(running);
  atoms = createStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("a running job goes on when Studio starts, and a pause from anywhere ends the run", async () => {
  await render(both);
  expect(runs.map(({ id }) => id)).toEqual(["job"]);
  expect(line()).toContain("RepertoireCheck.Starting");
  await act(async () => runs[0].show("working"));
  expect(line()).toContain("CoachJob.Working");
  expect(line()).toContain('CoachJob.Progress:{"done":2,"total":5}');

  // The Coach paused it in the chat.
  mocks.coachJob.mockResolvedValue({ ...running, status: "paused", pause: "player" });
  await act(async () => changed());
  expect(runs[0].signal.aborted).toBe(true);
  expect(line()).toContain("RepertoireCheck.Paused");
  expect(atoms.get(coachJobActivityAtom)).toBeNull();
  // The Coach page shows what the run wrote.
  expect(atoms.get(coachNotebookRevisionAtom)).toBe(1);

  mocks.coachJob.mockResolvedValue(running);
  await act(async () => changed());
  expect(runs).toHaveLength(2);
  // A step's progress is no new run.
  mocks.coachJob.mockResolvedValue({ ...running, done: 3, pending: [3, 4] });
  await act(async () => changed());
  expect(runs).toHaveLength(2);
  expect(line()).toContain('"done":3');
});

test("closing the window ends the run and the listening", async () => {
  await render(both);
  await render(null);
  expect(runs[0].signal.aborted).toBe(true);
  expect(mocks.stopListening).toHaveBeenCalledOnce();
});

test("a listener that arrives after the window closed is ended, and without one the job still shows", async () => {
  let arrive: (stop: () => void) => void = () => undefined;
  mocks.listen.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)));
  await render(both);
  await render(null);
  await act(async () => arrive(mocks.stopListening));
  expect(mocks.stopListening).toHaveBeenCalledOnce();
  expect(mocks.coachJob).not.toHaveBeenCalled();

  mocks.listen.mockRejectedValueOnce(new Error("no listener"));
  await render(both);
  expect(runs).toHaveLength(1);
});

test("without a job nothing shows and nothing runs", async () => {
  mocks.coachJob.mockResolvedValue(null);
  await render(both);
  expect(host.querySelector('[data-testid="coach-job-line"]')).toBeNull();
  expect(runs).toHaveLength(0);
});

test("a run that could not read or store the job says so and starts again with Resume", async () => {
  await render(both);
  await act(async () => runs[0].fail(new Error("damaged")));
  expect(line()).toContain("CoachJob.NotStored");
  await click("Coach.Status.Resume");
  expect(runs).toHaveLength(2);
  expect(mocks.coachJobChange).not.toHaveBeenCalled();
});

test("each state offers what can be done with the job, and nothing else", async () => {
  await render(<CoachJobLine />);
  const exceptions: CoachJob["exceptions"] = [
    { label: "Najdorf 3", reason: "coach", note: "The comments are English already." },
    { label: "Najdorf 4", reason: "gone", note: "" },
    { label: "Najdorf 5", reason: "changed", note: "" },
    { label: "Najdorf 6", reason: "notEditable", note: "" },
    { label: "Najdorf 7", reason: "gaveUp", note: "" },
  ];
  const cases: [Partial<CoachJob>, string[]][] = [
    [{}, ["Coach.Status.Pause", "Common.Stop"]],
    [
      { status: "paused", pause: "usageLimit" },
      ["Coach.Status.Resume", "Coach.Notebook.Changes.Action.UndoAll", "Common.Stop"],
    ],
    [{ status: "paused", pause: "player", changes: 0 }, ["Coach.Status.Resume", "Common.Stop"]],
    [{ status: "stopped" }, ["Coach.Notebook.Changes.Action.UndoAll", "RepertoireCheck.Dismiss"]],
    [
      { status: "finished", exceptions },
      [
        'CoachJob.LeftOut:{"number":5}',
        "CoachJob.TryAgain",
        "Coach.Notebook.Changes.Action.UndoAll",
        "RepertoireCheck.Dismiss",
      ],
    ],
  ];
  for (const [change, expected] of cases) {
    await show({ ...running, ...change });
    expect({ change, buttons: buttons() }).toEqual({ change, buttons: expected });
  }
  expect(line()).not.toContain("Najdorf");
  await click('CoachJob.LeftOut:{"number":5}');
  expect(line()).toContain("Najdorf 3 The comments are English already.");
  expect(line()).toContain("Najdorf 4 CoachJob.Exception.Gone");
  expect(line()).toContain("Najdorf 5 CoachJob.Exception.Changed");
  expect(line()).toContain("Najdorf 6 CoachJob.Exception.NotEditable");
  expect(line()).toContain("Najdorf 7 CoachJob.Exception.GaveUp");
});

test("every reason for a pause has its own words", async () => {
  await render(<CoachJobLine />);
  const reasons = [
    "player",
    "notice",
    "otherLibrary",
    "writesOff",
    "usageLimit",
    "signIn",
    "connection",
    "provider",
    "failures",
    "undoFull",
    "restored",
    "other",
  ] as const;
  const words = new Set<string>();
  for (const pause of reasons) {
    await show({ ...running, status: "paused", pause });
    words.add(line());
  }
  expect(words.size).toBe(reasons.length);
  // The Coach could not open its connections at all.
  await show({ ...running, status: "paused", pause: "coachOff" });
  expect(line()).toContain("CoachJob.Pause.Connection");
});

test("the line says what the runner of this window does, and nothing of another job", async () => {
  await render(<CoachJobLine />);
  await show(running);
  const words: Record<CoachJobActivity, string> = {
    working: "CoachJob.Working",
    retrying: "CoachJob.Retrying",
    waiting: "CoachJob.Waiting",
    otherWindow: "CoachJob.OtherWindow",
    failed: "CoachJob.NotStored",
  };
  for (const [activity, text] of Object.entries(words) as [CoachJobActivity, string][]) {
    await act(async () => atoms.set(coachJobActivityAtom, { job: "job", activity }));
    expect(line()).toContain(text);
  }
  await act(async () => atoms.set(coachJobActivityAtom, { job: "earlier", activity: "waiting" }));
  expect(line()).not.toContain("CoachJob.Waiting");
});

test("a late read never replaces a newer state of the job", async () => {
  const answers: ((job: CoachJob) => void)[] = [];
  mocks.coachJob.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  const older = readCoachJob(atoms);
  const newer = readCoachJob(atoms);
  answers[1]({ ...running, done: 4 });
  await newer;
  answers[0]({ ...running, done: 1 });
  await older;
  expect(atoms.get(coachJobAtom)?.done).toBe(4);

  const read = readCoachJob(atoms);
  showCoachJob(atoms, { ...running, done: 5 });
  answers[2]({ ...running, done: 4 });
  await read;
  expect(atoms.get(coachJobAtom)?.done).toBe(5);
});

test("the buttons take their action, and a state that moved on meanwhile is simply shown", async () => {
  await render(<CoachJobLine />);
  const act_ = async (change: Partial<CoachJob>, label: string, action: object) => {
    await show({ ...running, ...change });
    await click(label);
    expect(mocks.coachJobChange).toHaveBeenLastCalledWith("job", action);
  };
  await act_({}, "Coach.Status.Pause", { kind: "pause", reason: "player" });
  await act_({}, "Common.Stop", { kind: "stop" });
  await act_({ status: "paused" }, "Coach.Status.Resume", { kind: "resume" });
  const left: CoachJob["exceptions"] = [{ label: "A", reason: "gaveUp", note: "" }];
  await act_({ status: "finished", exceptions: left }, "CoachJob.TryAgain", {
    kind: "retryExceptions",
  });
  await act_({ status: "finished" }, "RepertoireCheck.Dismiss", { kind: "dismiss" });

  mocks.coachJobChange.mockRejectedValueOnce(new NotebookCommandError("conflict"));
  await show(running);
  mocks.coachJob.mockResolvedValue({ ...running, status: "finished" });
  await click("Coach.Status.Pause");
  expect(line()).toContain("CoachJob.Finished");
  expect(line()).not.toContain("CoachJob.ActionFailed");

  mocks.coachJobChange.mockRejectedValueOnce(new NotebookCommandError("storage"));
  await click("RepertoireCheck.Dismiss");
  expect(line()).toContain("CoachJob.ActionFailed");
});

test("the undo of a job says what it left and refreshes what is on show", async () => {
  await render(<CoachJobLine />);
  await show({ ...running, status: "finished" });
  mocks.coachJobUndo.mockResolvedValue({ undone: 1, skipped: 2, failed: 1 });
  mocks.coachJob.mockResolvedValue({ ...running, status: "finished", changes: 2 });
  await click("Coach.Notebook.Changes.Action.UndoAll");
  expect(mocks.coachJobUndo).toHaveBeenCalledWith("job", [{ sourceId: "src" }]);
  expect(line()).toContain('Coach.Notebook.Changes.UndoAllSkipped:{"skipped":2}');
  expect(line()).toContain('Coach.Notebook.Changes.UndoAllGamesFailed:{"failed":1}');
  expect(mocks.refreshAfterCoachUndo).toHaveBeenCalledOnce();
  // The event of the undo itself arrives after its answer and takes nothing away.
  await render(both);
  await act(async () => changed());
  expect(line()).toContain('Coach.Notebook.Changes.UndoAllSkipped:{"skipped":2}');
  // It can be repeated for what was left.
  expect(buttons()).toContain("Coach.Notebook.Changes.Action.UndoAll");

  mocks.coachJobUndo.mockRejectedValueOnce(new NotebookCommandError("conflict"));
  await click("Coach.Notebook.Changes.Action.UndoAll");
  expect(line()).toContain("CoachJob.ActionFailed");
  expect(mocks.refreshAfterCoachUndo).toHaveBeenCalledTimes(2);

  // The undo worked, only the job could not be read after it.
  mocks.coachJob.mockRejectedValueOnce(new NotebookCommandError("storage"));
  await click("Coach.Notebook.Changes.Action.UndoAll");
  expect(line()).toContain("UndoAllSkipped");
  expect(line()).not.toContain("CoachJob.ActionFailed");

  // Another job shows neither the failure nor the numbers of this one.
  mocks.coachJobUndo.mockRejectedValueOnce(new NotebookCommandError("storage"));
  await click("Coach.Notebook.Changes.Action.UndoAll");
  expect(line()).toContain("CoachJob.ActionFailed");
  await show({ ...running, id: "next", status: "finished" });
  expect(line()).not.toContain("CoachJob.ActionFailed");
  expect(line()).not.toContain("UndoAllSkipped");
  // Nor does the same job once it has run again.
  await show({ ...running, status: "finished" });
  expect(line()).toContain("UndoAllSkipped");
  await show(running);
  await show({ ...running, status: "finished" });
  expect(line()).not.toContain("UndoAllSkipped");
});
