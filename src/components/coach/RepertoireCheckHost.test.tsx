import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RepertoireCheck } from "@/state/repertoireCheck";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type {
  RepertoireCheckOutcome,
  RepertoireCheckerDeps,
} from "@/utils/coach/repertoireChecker";

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (key: string, values?: object) => (values ? `${key}:${JSON.stringify(values)}` : key),
  }),
}));

const {
  chessDbNoticeAcceptedAtom,
  repertoireCheckAtom,
  repertoireCheckProgressAtom,
  wantedRepertoireCheckAtom,
} = await import("@/state/atoms/repertoireCheck");
const { fileWorkspaceAtom } = await import("@/state/atoms");
const { default: RepertoireCheckHost } = await import("./RepertoireCheckHost");
const { RepertoireCheckLine } = await import("./RepertoireCheckLine");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const check: RepertoireCheck = {
  version: 1,
  id: "c1",
  workspace: "library",
  scope: { files: ["Openings / Najdorf"], chapters: null, color: null },
  startedAt: 1,
  reuseSince: 0,
  status: "running",
  failed: 0,
  partial: false,
};

type Run = {
  check: RepertoireCheck;
  deps: Pick<RepertoireCheckerDeps, "mayAsk" | "onProgress">;
  signal: AbortSignal;
  end: (outcome: RepertoireCheckOutcome) => void;
};
let runs: Run[];
let host: HTMLDivElement;
let root: Root;
let atoms: ReturnType<typeof createStore>;

const loadChecker = (async () => ({
  windowCheckerDeps: (_check: unknown, _workspace: unknown, rest: Run["deps"]) => rest,
  runRepertoireCheck: (started: RepertoireCheck, deps: Run["deps"], signal: AbortSignal) =>
    new Promise<RepertoireCheckOutcome>((end) => {
      runs.push({ check: started, deps, signal, end });
    }),
})) as never;

async function render(ui: ReactNode = <RepertoireCheckHost loadChecker={loadChecker} />) {
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={atoms}>{ui}</Provider>
      </MantineProvider>,
    ),
  );
}
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === label);
const click = (label: string) => act(async () => button(label)!.click());
const line = () => host.querySelector('[data-testid="repertoire-check-line"]');

beforeEach(() => {
  installMatchMediaStub();
  localStorage.clear();
  runs = [];
  atoms = createStore();
  atoms.set(chessDbNoticeAcceptedAtom, false);
  atoms.set(repertoireCheckAtom, null);
  atoms.set(fileWorkspaceAtom, null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("nothing runs before the notice is accepted; Accept keeps the check and starts it", async () => {
  await render();
  await act(async () => atoms.set(wantedRepertoireCheckAtom, check));
  await vi.waitFor(() => expect(button("RepertoireCheck.Notice.Accept")).toBeDefined());
  expect(runs).toHaveLength(0);
  expect(atoms.get(repertoireCheckAtom)).toBeNull();

  await click("RepertoireCheck.Notice.Accept");
  expect(atoms.get(chessDbNoticeAcceptedAtom)).toBe(true);
  expect(atoms.get(repertoireCheckAtom)).toEqual(check);
  expect(atoms.get(wantedRepertoireCheckAtom)).toBeNull();
  expect(runs).toHaveLength(1);
  expect(runs[0].deps.mayAsk()).toBe(true);
});

test("Cancel forgets the check, and nothing ever ran", async () => {
  await render();
  await act(async () => atoms.set(wantedRepertoireCheckAtom, check));
  await vi.waitFor(() => expect(button("Common.Cancel")).toBeDefined());
  await click("Common.Cancel");
  expect(atoms.get(wantedRepertoireCheckAtom)).toBeNull();
  expect(atoms.get(repertoireCheckAtom)).toBeNull();
  expect(atoms.get(chessDbNoticeAcceptedAtom)).toBe(false);
  expect(runs).toHaveLength(0);
});

test("a stored check without an accepted notice does not run", async () => {
  atoms.set(repertoireCheckAtom, check);
  await render();
  expect(runs).toHaveLength(0);
});

test("a stored running check goes on when Studio starts, and closing the window ends it", async () => {
  atoms.set(chessDbNoticeAcceptedAtom, true);
  atoms.set(repertoireCheckAtom, check);
  await render();
  expect(runs).toHaveLength(1);
  await render(null);
  expect(runs[0].signal.aborted).toBe(true);
  expect(atoms.get(repertoireCheckAtom)?.status).toBe("running");
});

test("Pause ends the run, Resume starts another, Stop forgets the check", async () => {
  atoms.set(chessDbNoticeAcceptedAtom, true);
  atoms.set(repertoireCheckAtom, check);
  await render(
    <>
      <RepertoireCheckHost loadChecker={loadChecker} />
      <RepertoireCheckLine />
    </>,
  );
  await act(async () =>
    runs[0].deps.onProgress({ id: "c1", phase: "asking", done: 12, total: 80 }),
  );
  expect(line()?.textContent).toContain('RepertoireCheck.Title:{"name":"Najdorf"}');
  expect(line()?.textContent).toContain('RepertoireCheck.Positions:{"done":12,"total":80}');

  await click("Coach.Status.Pause");
  expect(runs[0].signal.aborted).toBe(true);
  expect(runs[0].deps.mayAsk()).toBe(false);
  expect(line()?.textContent).toContain("RepertoireCheck.Paused");
  // A late report of the ended run changes nothing.
  await act(async () => runs[0].deps.onProgress({ id: "c1", phase: "offline", done: 1, total: 2 }));
  expect(atoms.get(repertoireCheckProgressAtom)?.done).toBe(12);

  await click("Coach.Status.Resume");
  expect(runs).toHaveLength(2);
  await click("Common.Stop");
  expect(runs[1].signal.aborted).toBe(true);
  expect(atoms.get(repertoireCheckAtom)).toBeNull();
  expect(line()).toBeNull();
});

test("a stopped run waits for Resume; one that needs a restart offers none", async () => {
  atoms.set(chessDbNoticeAcceptedAtom, true);
  atoms.set(repertoireCheckAtom, check);
  await render(
    <>
      <RepertoireCheckHost loadChecker={loadChecker} />
      <RepertoireCheckLine />
    </>,
  );
  await act(async () => runs[0].deps.onProgress({ id: "c1", phase: "asking", done: 7, total: 80 }));
  await act(async () => runs[0].end({ kind: "stopped", phase: "unreadableAnswers" }));
  expect(line()?.textContent).toContain('RepertoireCheck.Positions:{"done":7,"total":80}');
  expect(line()?.textContent).toContain("RepertoireCheck.UnreadableAnswers");
  expect(button("Coach.Status.Pause")).toBeUndefined();
  await click("Coach.Status.Resume");
  expect(runs).toHaveLength(2);

  await act(async () => runs[1].end({ kind: "stopped", phase: "storeClosed" }));
  expect(line()?.textContent).toContain("RepertoireCheck.StoreClosed");
  expect(button("Coach.Status.Resume")).toBeUndefined();
  expect(button("Common.Stop")).toBeDefined();
});

test("a check that stops before its first report does not show the counts of the one before", async () => {
  atoms.set(chessDbNoticeAcceptedAtom, true);
  atoms.set(repertoireCheckAtom, check);
  await render(
    <>
      <RepertoireCheckHost loadChecker={loadChecker} />
      <RepertoireCheckLine />
    </>,
  );
  await act(async () =>
    runs[0].deps.onProgress({ id: "c1", phase: "asking", done: 12, total: 80 }),
  );
  await act(async () => atoms.set(repertoireCheckAtom, { ...check, id: "c2" }));
  expect(runs[0].signal.aborted).toBe(true);
  await act(async () => runs[1].end({ kind: "stopped", phase: "repertoireUnavailable" }));
  expect(line()?.textContent).toContain("RepertoireCheck.RepertoireUnavailable");
  expect(line()?.textContent).not.toContain("RepertoireCheck.Positions");
});

test("another Library folder ends the run and starts it again", async () => {
  atoms.set(chessDbNoticeAcceptedAtom, true);
  atoms.set(repertoireCheckAtom, check);
  await render();
  await act(async () =>
    atoms.set(fileWorkspaceAtom, { id: { id: "other" }, kind: "fileWorkspace" }),
  );
  expect(runs[0].signal.aborted).toBe(true);
  expect(runs).toHaveLength(2);
});

test("a finished check says what it could not tell and stays until it is hidden", async () => {
  atoms.set(chessDbNoticeAcceptedAtom, true);
  atoms.set(repertoireCheckAtom, check);
  await render(
    <>
      <RepertoireCheckHost loadChecker={loadChecker} />
      <RepertoireCheckLine />
    </>,
  );
  await act(async () => runs[0].end({ kind: "finished", failed: 3, partial: true }));
  expect(atoms.get(repertoireCheckAtom)).toMatchObject({
    status: "finished",
    failed: 3,
    partial: true,
  });
  expect(line()?.textContent).toContain("RepertoireCheck.Finished");
  expect(line()?.textContent).toContain('RepertoireCheck.Failed:{"number":3}');
  expect(line()?.textContent).toContain("RepertoireCheck.Partial");
  expect(runs).toHaveLength(1);
  await click("RepertoireCheck.Dismiss");
  expect(atoms.get(repertoireCheckAtom)).toBeNull();
});

test("a runner that cannot be loaded says so and can be tried again", async () => {
  atoms.set(chessDbNoticeAcceptedAtom, true);
  atoms.set(repertoireCheckAtom, check);
  let tries = 0;
  const load = (() => {
    tries += 1;
    return Promise.reject(new Error("chunk"));
  }) as never;
  await render(
    <>
      <RepertoireCheckHost loadChecker={load} />
      <RepertoireCheckLine />
    </>,
  );
  expect(line()?.textContent).toContain("RepertoireCheck.StartFailed");
  await click("Coach.Status.Resume");
  expect(tries).toBe(2);
});
