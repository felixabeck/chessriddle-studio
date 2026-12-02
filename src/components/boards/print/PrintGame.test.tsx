import { MantineProvider } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { printIncludeEvaluationsAtom } from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";

const mocks = vi.hoisted(() => ({
  printWebview: vi.fn<() => Promise<null>>(),
  throwOnRender: false,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("@/platform/tauri", () => ({ tauri: { printWebview: mocks.printWebview } }));
vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/errors")>()),
  logFailureSafely: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./PrintDocument", () => ({
  PrintDocumentHost: ({ snapshot }: { snapshot: import("./PrintDocument").PrintSnapshot }) => {
    if (mocks.throwOnRender) throw new Error("render failed");
    return createPortal(
      <div
        data-print-document
        data-replies={snapshot.root.children[0]?.children.length ?? 0}
        data-evaluations={String(snapshot.includeEvaluations)}
      />,
      document.body,
    );
  },
}));

import PrintGame, { printDocumentLoader } from "./PrintGame";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

let host: HTMLDivElement;
let root: Root;
let tree: TreeStore;
let jotai: ReturnType<typeof createStore>;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
const realDocumentLoad = printDocumentLoader.load;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  tree = createTreeStore();
  tree.getState().makeMove({ payload: "e4" });
  jotai = createStore();
  frames = new Map();
  nextFrame = 1;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  mocks.printWebview.mockReset().mockResolvedValue(null);
  mocks.throwOnRender = false;
  vi.mocked(notifications.show).mockClear();
  localStorage.removeItem("print-include-evaluations");
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  printDocumentLoader.load = realDocumentLoad;
});

/** Runs every queued animation frame, including frames queued by those frames. */
async function flushFrames() {
  await act(async () => {
    while (frames.size > 0) {
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, callback] of pending) callback(0);
    }
  });
  await act(async () => {});
}

async function render(props: { session: number | null; store?: TreeStore; onClose?: () => void }) {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={jotai}>
          <PrintGame
            store={props.store ?? tree}
            session={props.session}
            onClose={props.onClose ?? (() => {})}
          />
        </Provider>
      </MantineProvider>,
    ),
  );
  // The dialog's portal mounts a little after the first commit.
  if (props.session !== null) await waitForDialog();
}

async function waitForDialog() {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (button("Print.Print") || vi.mocked(notifications.show).mock.calls.length > 0) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

const printHosts = () => document.body.querySelectorAll("[data-print-document]");
const button = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent === label,
  );
const checkbox = () => document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');

async function clickPrint() {
  await act(async () => button("Print.Print")!.click());
}

test("the evaluations box starts off and is disabled with a hint when the game has none", async () => {
  await render({ session: 1 });
  expect(checkbox()?.checked).toBe(false);
  expect(checkbox()?.disabled).toBe(true);
  expect(document.body.textContent).toContain("Print.NoEvaluations");
});

test("an evaluation of the starting position alone does not enable the box", async () => {
  const annotated = structuredClone(tree.getState().root);
  annotated.score = { value: { type: "cp", value: 30 }, wdl: null };
  tree.setState({ root: annotated });
  await render({ session: 1 });
  expect(checkbox()?.disabled).toBe(true);
});

test("with saved evaluations the box is enabled, and ticking it is remembered", async () => {
  const annotated = structuredClone(tree.getState().root);
  annotated.children[0].score = { value: { type: "cp", value: 30 }, wdl: null };
  tree.setState({ root: annotated });
  await render({ session: 1 });
  expect(checkbox()?.disabled).toBe(false);
  await act(async () => checkbox()!.click());
  expect(jotai.get(printIncludeEvaluationsAtom)).toBe(true);
  expect(localStorage.getItem("print-include-evaluations")).toBe("true");

  await clickPrint();
  expect(printHosts()[0].getAttribute("data-evaluations")).toBe("true");
});

test("Print mounts the snapshot first, then opens the platform dialog once and closes", async () => {
  const onClose = vi.fn();
  await render({ session: 1, onClose });
  await clickPrint();
  // The document is in the page before the platform reads it.
  expect(printHosts()).toHaveLength(1);
  expect(mocks.printWebview).not.toHaveBeenCalled();
  // A second click while the print is in flight does nothing.
  await act(async () => button("Print.Print")?.click());

  await flushFrames();
  expect(mocks.printWebview).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
  // The platform dialog may still be reading the page: the document stays, the dialog goes.
  await render({ session: null, onClose });
  expect(printHosts()).toHaveLength(1);
  expect(button("Print.Print")).toBeUndefined();
});

test("an edit after Print does not change what prints", async () => {
  await render({ session: 1 });
  await clickPrint();
  await act(async () => tree.getState().makeMove({ payload: "e5" }));
  await flushFrames();
  // The reply played after the click is not in the printed game.
  expect(printHosts()[0].getAttribute("data-replies")).toBe("0");
  expect(tree.getState().root.children[0].children).toHaveLength(1);
});

test("a failed print notifies, drops the document and leaves the dialog open for a retry", async () => {
  mocks.printWebview.mockRejectedValueOnce({ category: "platform", message: "platform failure" });
  const onClose = vi.fn();
  await render({ session: 1, onClose });
  await clickPrint();
  await flushFrames();

  expect(notifications.show).toHaveBeenCalledWith(
    expect.objectContaining({ color: "danger", message: "Print.Error.DialogFailed" }),
  );
  expect(printHosts()).toHaveLength(0);
  expect(onClose).not.toHaveBeenCalled();
  expect(button("Print.Print")?.disabled).toBe(false);

  await clickPrint();
  await flushFrames();
  expect(mocks.printWebview).toHaveBeenCalledTimes(2);
  expect(printHosts()).toHaveLength(1);
});

test("unmounting before the frames fire never opens the platform dialog", async () => {
  await render({ session: 1 });
  await clickPrint();
  await act(async () => root.unmount());
  root = createRoot(host);
  await flushFrames();
  expect(mocks.printWebview).not.toHaveBeenCalled();
  expect(printHosts()).toHaveLength(0);
});

test("a swapped tree store cancels the pending print and drops the document", async () => {
  await render({ session: 1 });
  await clickPrint();
  const other = createTreeStore();
  await render({ session: 1, store: other });
  await flushFrames();
  expect(mocks.printWebview).not.toHaveBeenCalled();
  expect(printHosts()).toHaveLength(0);
});

test("a render failure of the document cancels the print, closes the dialog and notifies", async () => {
  const onClose = vi.fn();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  await render({ session: 1, onClose });
  mocks.throwOnRender = true;
  await clickPrint();
  await flushFrames();
  consoleError.mockRestore();

  expect(mocks.printWebview).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
  expect(notifications.show).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Print.Error.DialogFailed" }),
  );
  expect(printHosts()).toHaveLength(0);

  // The next opening prints normally.
  mocks.throwOnRender = false;
  await render({ session: null, onClose });
  await render({ session: 2, onClose });
  await clickPrint();
  await flushFrames();
  expect(mocks.printWebview).toHaveBeenCalledOnce();
});

test("a print document chunk that fails to load notifies and leaves the dialog open for a retry", async () => {
  const onClose = vi.fn();
  await render({ session: 1, onClose });
  printDocumentLoader.load = () => Promise.reject(new Error("chunk failed"));
  await clickPrint();
  await flushFrames();
  expect(mocks.printWebview).not.toHaveBeenCalled();
  expect(notifications.show).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Print.Error.DialogFailed" }),
  );
  expect(printHosts()).toHaveLength(0);
  expect(onClose).not.toHaveBeenCalled();

  printDocumentLoader.load = realDocumentLoad;
  await clickPrint();
  await flushFrames();
  expect(mocks.printWebview).toHaveBeenCalledOnce();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("a platform dialog that settles after a store swap changes nothing for the new store", async () => {
  const pending = deferred<null>();
  mocks.printWebview.mockReturnValueOnce(pending.promise);
  const onClose = vi.fn();
  await render({ session: 1, onClose });
  await clickPrint();
  await flushFrames();
  expect(mocks.printWebview).toHaveBeenCalledOnce();

  const other = createTreeStore();
  await render({ session: 1, store: other, onClose });
  await act(async () => pending.reject({ category: "platform", message: "platform failure" }));
  expect(notifications.show).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  // The dialog for the new store is still usable.
  expect(button("Print.Print")?.disabled).toBe(false);
});

test("a platform dialog that resolves after the board unmounted closes nothing", async () => {
  const pending = deferred<null>();
  mocks.printWebview.mockReturnValueOnce(pending.promise);
  const onClose = vi.fn();
  await render({ session: 1, onClose });
  await clickPrint();
  await flushFrames();
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => pending.resolve(null));
  expect(onClose).not.toHaveBeenCalled();
});

test("a print document that loads after a store swap is never mounted or printed", async () => {
  const pending = deferred<typeof import("./PrintDocument")>();
  printDocumentLoader.load = () => pending.promise;
  await render({ session: 1 });
  await clickPrint();
  const other = createTreeStore();
  await render({ session: 1, store: other });
  printDocumentLoader.load = realDocumentLoad;
  await act(async () => pending.resolve(await realDocumentLoad()));
  await flushFrames();
  expect(printHosts()).toHaveLength(0);
  expect(mocks.printWebview).not.toHaveBeenCalled();
});

test("a print document load that fails after a store swap shows no failure for the new store", async () => {
  const pending = deferred<typeof import("./PrintDocument")>();
  printDocumentLoader.load = () => pending.promise;
  await render({ session: 1 });
  await clickPrint();
  const other = createTreeStore();
  await render({ session: 1, store: other });
  await act(async () => pending.reject(new Error("chunk failed")));
  expect(notifications.show).not.toHaveBeenCalled();
  expect(button("Print.Print")?.disabled).toBe(false);
});
