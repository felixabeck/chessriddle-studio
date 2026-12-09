import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { databaseConversionStateAtom, type DatabaseConversionEntry } from "@/state/atoms";
import { useLibraryConversion } from "./newDatabase";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/files/notifyError", () => ({ notifyUnlessCancelled: vi.fn() }));
vi.mock("@/platform/tauri", async () => {
  const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
  return {
    ...actual,
    withConversionTicket: (run: (ticket: string) => Promise<unknown>) => run("ticket"),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function rowWhileRunning(target: Parameters<ReturnType<typeof useLibraryConversion>>[0]) {
  const store = createStore();
  let run: ReturnType<typeof useLibraryConversion> | undefined;
  function Probe() {
    run = useLibraryConversion(async () => undefined);
    return null;
  }
  await act(async () => {
    root.render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );
  });
  let seen: DatabaseConversionEntry[] = [];
  await act(async () => {
    await run!(target, async () => {
      seen = store.get(databaseConversionStateAtom);
    });
  });
  return seen;
}

test("a reference build's row carries the build and its expected game total", async () => {
  const [row] = await rowWhileRunning({
    title: "Reference",
    sourceFileName: "Base",
    build: { expectedGames: 1234 },
  });
  expect(row).toMatchObject({
    targetDatabaseTitle: "Reference",
    build: { expectedGames: 1234 },
  });
});

test("a PGN conversion's row has no build", async () => {
  const [row] = await rowWhileRunning({ title: "Games", sourceFileName: "games.pgn" });
  expect(row?.sourceFileName).toBe("games.pgn");
  expect(row && "build" in row).toBe(false);
});
