import { notifications } from "@mantine/notifications";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTreeStore, type TreeStore } from "@/state/store/tree";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/errors")>()),
  logFailureSafely: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./PrintGame", () => ({
  default: ({ session }: { session: number | null }) => (
    <div data-print-game data-session={String(session)} />
  ),
}));

import { PrintGameLoader, printGameLoader } from "./PrintGameLoader";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let tree: TreeStore;
const realLoad = printGameLoader.load;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  tree = createTreeStore();
  vi.mocked(notifications.show).mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  printGameLoader.load = realLoad;
});

async function render(session: number | null, onClose: () => void = () => {}) {
  await act(async () =>
    root.render(<PrintGameLoader store={tree} session={session} onClose={onClose} />),
  );
  for (let attempt = 0; attempt < 50 && session !== null; attempt++) {
    if (host.querySelector("[data-print-game]")) break;
    if (vi.mocked(notifications.show).mock.calls.length > 0) break;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

const printGame = () => host.querySelector<HTMLElement>("[data-print-game]");

test("nothing of printing loads until Print first opens, then it stays mounted", async () => {
  const load = vi.fn(realLoad);
  printGameLoader.load = load;
  await render(null);
  expect(load).not.toHaveBeenCalled();
  expect(printGame()).toBeNull();

  await render(1);
  expect(load).toHaveBeenCalledOnce();
  expect(printGame()?.dataset.session).toBe("1");

  // A closed dialog keeps the controller, which may still hold a printed document.
  await render(null);
  expect(printGame()?.dataset.session).toBe("null");
});

test("a chunk that fails to load closes the dialog, notifies, and loads afresh on the next opening", async () => {
  const onClose = vi.fn();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  printGameLoader.load = () => Promise.reject(new Error("chunk failed"));
  await render(1, onClose);
  consoleError.mockRestore();
  expect(onClose).toHaveBeenCalledOnce();
  expect(notifications.show).toHaveBeenCalledWith(
    expect.objectContaining({ color: "danger", message: "Print.Error.DialogFailed" }),
  );
  expect(printGame()).toBeNull();

  printGameLoader.load = realLoad;
  await render(null, onClose);
  await render(2, onClose);
  expect(printGame()?.dataset.session).toBe("2");
});
