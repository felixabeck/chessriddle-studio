import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { DatabaseConversionEntry } from "@/state/atoms";
import { createStore, Provider } from "jotai";
import { databaseConversionStateAtom } from "@/state/atoms";
import { DatabaseConversionProgress, DatabaseLibraryProgress } from "./DatabaseLibraryStatus";
import type { DatabaseLibrary } from "./useDatabaseLibrary";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${JSON.stringify(options)}` : key,
    i18n: { language: "en-US" },
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  installMatchMediaStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function entry(overrides: Partial<DatabaseConversionEntry>): DatabaseConversionEntry {
  return {
    id: "conversion:1",
    totalGames: 0,
    elapsedSeconds: 0,
    targetDatabase: null,
    targetDatabaseTitle: null,
    sourceFileName: null,
    ...overrides,
  };
}

async function render(conversionState: DatabaseConversionEntry[]) {
  const library = { importRefreshFailed: false, conversionState } as unknown as DatabaseLibrary;
  await act(async () => {
    root.render(
      <MantineProvider>
        <DatabaseLibraryProgress library={library} />
      </MantineProvider>,
    );
  });
}

test("a reference build names the database it builds and counts towards its sources' games", async () => {
  // The merge reports the source it reads as `sourceFileName`; the row must not present that
  // source as the thing being converted.
  await render([
    entry({
      totalGames: 10_548_000,
      elapsedSeconds: 340,
      targetDatabaseTitle: "Reference database",
      sourceFileName: "Lumbra's Gigabase",
      build: { expectedGames: 13_479_096 },
    }),
  ]);
  const text = host.textContent ?? "";
  expect(text).toContain('Databases.Reference.BuildingTitle:{"title":"Reference database"}');
  expect(text).not.toContain("Databases.Add.Convert");
  expect(text).toContain(
    'Databases.Preparation.GamesOfTotal:{"games":"10,548,000","total":"13,479,096"}',
  );
  const bar = host.querySelector('[role="progressbar"]');
  expect(bar?.getAttribute("aria-valuenow")).toBe(String((10_548_000 / 13_479_096) * 100));
});

test("a PGN conversion keeps its source-file label and has no total", async () => {
  await render([entry({ totalGames: 42, elapsedSeconds: 3, sourceFileName: "games.pgn" })]);
  const text = host.textContent ?? "";
  expect(text).toContain("Databases.Add.Convert: games.pgn");
  expect(text).not.toContain("BuildingTitle");
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
});

test("while the search index is built the row says so, runs its bar and offers no Cancel", async () => {
  const cancel = vi.fn();
  await render([
    entry({
      totalGames: 13_808_131,
      elapsedSeconds: 600,
      targetDatabaseTitle: "Reference database",
      build: { expectedGames: 14_000_000 },
      phase: "searchIndex",
      cancel,
    }),
    entry({
      id: "conversion:2",
      totalGames: 42,
      sourceFileName: "games.pgn",
      phase: "searchIndex",
    }),
  ]);
  const text = host.textContent ?? "";
  expect(text.match(/Databases\.SearchIndex\.Building/g)).toHaveLength(2);
  expect(text).not.toContain("GamesOfTotal");
  expect(text).not.toContain("GameCountSuffix");
  expect(text).not.toContain("Common.Cancel");
  const bars = host.querySelectorAll('[role="progressbar"]');
  expect(bars).toHaveLength(1);
  expect(bars[0]?.getAttribute("aria-valuenow")).toBe("100");
});

test("while copies are removed the row shows that progress, keeps Cancel and drops the game count", async () => {
  const cancel = vi.fn();
  await render([
    entry({
      totalGames: 14_000_000,
      elapsedSeconds: 600,
      targetDatabaseTitle: "Reference database",
      build: { expectedGames: 14_000_000 },
      phase: "cleaning",
      cleaning: { done: 14_700_000, total: 56_000_000 },
      cancel,
    }),
    // Without a known total there is no bar, only the line.
    entry({ id: "conversion:2", totalGames: 42, sourceFileName: "games.pgn", phase: "cleaning" }),
  ]);
  const text = host.textContent ?? "";
  expect(text).toContain('Databases.Reference.RemovingDuplicates:{"percent":"26"}');
  expect(text).toContain('Databases.Reference.RemovingDuplicates:{"percent":"0"}');
  expect(text).not.toContain("GamesOfTotal");
  expect(text).not.toContain("GameCountSuffix");
  const bars = host.querySelectorAll('[role="progressbar"]');
  expect(bars).toHaveLength(1);
  expect(bars[0]?.getAttribute("aria-valuenow")).toBe("26.25");
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(cancel).toHaveBeenCalledTimes(1);
});

test("a duplicate removal names its database and shows its steps, also before the first frame", async () => {
  const removal = entry({ targetDatabaseTitle: "My games", removesDuplicates: true });
  await render([removal]);
  const heading = "Databases.Settings.RemoveDup: My games";
  expect(host.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe(heading);
  expect(host.textContent).toContain(heading);
  expect(host.textContent).toContain('Databases.Reference.RemovingDuplicates:{"percent":"0"}');
  expect(host.textContent).not.toContain("Databases.Add.Convert");

  await render([{ ...removal, phase: "cleaning", cleaning: { done: 30, total: 40 } }]);
  expect(host.textContent).toContain('Databases.Reference.RemovingDuplicates:{"percent":"75"}');
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("75");
});

test("while a ChessBase file is staged the row says so instead of a game count", async () => {
  await render([entry({ totalGames: 0, sourceFileName: "Mega.cbh", phase: "preparing" })]);
  const text = host.textContent ?? "";
  expect(text).toContain("Databases.Add.Convert: Mega.cbh");
  expect(text).toContain("Databases.Add.PreparingDatabase");
  expect(text).not.toContain("GameCountSuffix");
  expect(text).not.toContain("Databases.SearchIndex.Building");
});

test("nothing is rendered while no conversion runs", async () => {
  await render([]);
  expect(host.querySelector(".mantine-Stack-root")).toBeNull();
  expect(host.querySelector('[role="group"]')).toBeNull();
});

test("an open database shows only the imports into itself, with their Cancel", async () => {
  const shown = { id: { id: "db-1" }, kind: "database" } as const;
  const other = { id: { id: "db-2" }, kind: "database" } as const;
  const cancel = vi.fn(async () => undefined);
  const store = createStore();
  store.set(databaseConversionStateAtom, [
    entry({ id: "conversion:mine", targetDatabase: shown, sourceFileName: "mine.pgn", cancel }),
    entry({ id: "conversion:other", targetDatabase: other, sourceFileName: "other.pgn" }),
  ]);
  await act(async () => {
    root.render(
      <Provider store={store}>
        <MantineProvider>
          <DatabaseConversionProgress database={shown} />
        </MantineProvider>
      </Provider>,
    );
  });
  const text = host.textContent ?? "";
  expect(text).toContain("mine.pgn");
  expect(text).not.toContain("other.pgn");
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(cancel).toHaveBeenCalledTimes(1);

  store.set(databaseConversionStateAtom, []);
  await act(async () => undefined);
  expect(host.querySelector('[role="group"]')).toBeNull();
});
