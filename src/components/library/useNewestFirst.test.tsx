import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CollectionDescriptor } from "@/bindings";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  notify: vi.fn(),
  show: vi.fn(),
}));
vi.mock("@/platform/tauri", async (original) => ({
  ...(await original<typeof import("@/platform/tauri")>()),
  tauri: { linkedGamesNewestFirst: mocks.read },
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.show } }));
const t = (key: string) => key;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));
vi.mock("@/components/files/notifyError", () => ({ notifyUnlessCancelled: mocks.notify }));

import { type NewestFirst, orderOfGames, useNewestFirst } from "./useNewestFirst";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Linked = NonNullable<Parameters<typeof useNewestFirst>[0]>;
/** A collection's state at one content of its file. */
const at = (generation: string, state: Partial<Linked> = {}): Linked => ({
  current: {
    generation,
    database: { id: { id: "index" }, kind: "database" },
  } as CollectionDescriptor,
  ready: true,
  unavailable: false,
  ...state,
});
let root: Root;
let shown: NewestFirst;

function Probe({ linked }: { linked: Linked | null }) {
  shown = useNewestFirst(linked, "My games");
  return null;
}
const render = (linked: Linked | null) =>
  act(async () =>
    root.render(
      <SWRConfig value={cache}>
        <Probe linked={linked} />
      </SWRConfig>,
    ),
  );
let cache: { provider: () => Map<string, never> };

beforeEach(() => {
  vi.clearAllMocks();
  const map = new Map<string, never>();
  cache = { provider: () => map };
  root = createRoot(document.createElement("div"));
});
afterEach(async () => act(async () => root.unmount()));

test("the order is null while it is read, and the one before stays during a new read", async () => {
  let settle!: (order: number[]) => void;
  const pending = () => new Promise<number[]>((resolve) => (settle = resolve));
  await render(at("g1", { ready: false }));
  expect(shown).toBeNull();
  expect(mocks.read).not.toHaveBeenCalled();

  mocks.read.mockImplementation(pending);
  await render(at("g1"));
  expect(shown).toBeNull();
  await act(async () => settle([1, 0]));
  expect(shown).toEqual([1, 0]);

  // The file got another game.
  await render(at("g2"));
  expect(mocks.read).toHaveBeenCalledTimes(2);
  expect(shown).toEqual([1, 0]);
  await act(async () => settle([2, 1, 0]));
  expect(shown).toEqual([2, 1, 0]);
});

test("without a usable index there is no order", async () => {
  await render(null);
  expect(shown).toBeUndefined();
  await render(at("g1", { ready: false, unavailable: true }));
  expect(shown).toBeUndefined();
  expect(mocks.read).not.toHaveBeenCalled();
});

test("a failed read is reported with the file's name and leaves the file's order", async () => {
  const error = new Error("disk");
  mocks.read.mockRejectedValue(error);
  await render(at("g1"));
  expect(shown).toBeUndefined();
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("My games", error);
  expect(mocks.read).toHaveBeenCalledOnce();
});

test("a file that changed during the read is read once more, then reported", async () => {
  const stale = { tag: "backend-error", category: "stale-game", message: "stale" };
  mocks.read.mockRejectedValueOnce(stale).mockResolvedValueOnce([1, 0]);
  await render(at("g1"));
  expect(shown).toEqual([1, 0]);
  expect(mocks.notify).not.toHaveBeenCalled();

  // The order before does not stand in for the one that could not be read.
  mocks.read.mockRejectedValue(stale);
  await render(at("g2"));
  expect(mocks.read).toHaveBeenCalledTimes(4);
  expect(shown).toBeUndefined();
  expect(mocks.show).toHaveBeenCalledExactlyOnceWith({
    color: "danger",
    title: "My games",
    message: "Files.LineSection.Stale",
  });
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("a read given up while the file changed is not repeated", async () => {
  mocks.read.mockImplementation(
    (_index: unknown, { signal }: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () =>
          reject({ tag: "backend-error", category: "stale-game", message: "stale" }),
        ),
      ),
  );
  await render(at("g1"));
  await render(null);
  expect(mocks.read).toHaveBeenCalledOnce();
});

test("orderOfGames puts unknown games first and drops games the file no longer has", () => {
  const order = [1, 2, 0];
  expect(orderOfGames(order, 3)).toBe(order);
  expect(orderOfGames(order, 5)).toEqual([4, 3, 1, 2, 0]);
  expect(orderOfGames(order, 2)).toEqual([1, 0]);
});
