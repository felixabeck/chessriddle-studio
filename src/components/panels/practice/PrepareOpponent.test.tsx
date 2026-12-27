import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, FileWorkspaceHandle } from "@/bindings";
import { fileWorkspaceAtom, practiceTrainMinutesAtom, referenceDbAtom } from "@/state/atoms";
import { preparationDefencesAtom, savedPreparationsAtom } from "@/state/preparationPreferences";
import type { PracticeDeckValue } from "@/state/practiceStorage";
import {
  defaultPreparationSettings,
  type SavedPreparation,
  savedSettings,
} from "@/state/savedPreparations";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { chooseSelectOption } from "@/tests/select";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { tickKey } from "@/utils/preparationGraph";
import type { QuickPreparationResult } from "@/utils/quickPreparation";
import { getBoardState } from "@/utils/treeReducer";
import PrepareOpponentModal from "./PrepareOpponentModal";
import SavedPreparations from "./SavedPreparations";

const mocks = vi.hoisted(() => ({
  quickPreparation: vi.fn(),
  openSaved: vi.fn(),
  queryPlayers: vi.fn(),
  notify: vi.fn(),
  listing: undefined as { databases: unknown[] } | undefined,
  listingState: {} as { error?: unknown; mutate?: () => void },
}));
vi.mock("react-i18next", () => {
  // One function for all renders, like the real one: the name search starts anew for another.
  const t = (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${Object.values(values).join(",")})` : key;
  return { useTranslation: () => ({ i18n: { language: "en-US" }, t }) };
});
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/utils/quickPreparation", () => ({ quickPreparation: mocks.quickPreparation }));
vi.mock("./openSavedPreparation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./openSavedPreparation")>()),
  openSavedPreparation: mocks.openSaved,
}));
vi.mock("@/components/panels/database/DatabaseLoader", () => ({
  default: ({ label }: { label: string }) => <div>{label}</div>,
}));
vi.mock("@/hooks/useDatabaseList", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDatabaseList")>()),
  useDatabaseList: () => ({ data: mocks.listing, ...mocks.listingState }),
}));
vi.mock("@/utils/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/db")>()),
  query_players: mocks.queryPlayers,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();
const restoreScrollIntoView = stubScrollIntoView();
afterAll(() => restoreScrollIntoView());

const handle = (id: string): DatabaseHandle => ({ id: { id }, kind: "database" });
const row = (name: string) => ({
  type: "success",
  filename: `${name}.db3`,
  title: name,
  file: handle(name),
});
const countsSource = { file: handle("mega"), key: "mega:1" };
const E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const D4 = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";
const START = Date.UTC(2026, 11, 20);

function entry(change: Partial<SavedPreparation> = {}): SavedPreparation {
  return {
    id: "0123abcd-0000-4000-8000-000000000001",
    playerName: "Pressler, Paul",
    database: "mega.db3",
    opponentColor: "black",
    ...defaultPreparationSettings({}, 15),
    minGames: 2,
    startedAt: START,
    updatedAt: START,
    positions: [E4, D4].map((fen) => tickKey(getBoardState(fen))),
    ...change,
  };
}

const started = (
  change: Partial<Extract<QuickPreparationResult, { kind: "started" }>> = {},
): QuickPreparationResult => ({
  kind: "started",
  skippedChapters: 0,
  partial: false,
  onlineFailed: false,
  ...change,
});

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  mocks.listingState = {};
  mocks.listing = { databases: [row("club"), { type: "error", filename: "bad.db3" }, row("mega")] };
  mocks.queryPlayers.mockResolvedValue({ data: [{ id: 7, name: "Pressler, Paul" }], count: null });
  store = createStore();
  store.set(fileWorkspaceAtom, { id: { id: "ws" }, kind: "fileWorkspace" } as FileWorkspaceHandle);
  store.set(referenceDbAtom, handle("mega"));
  store.set(practiceTrainMinutesAtom, 10);
  store.set(preparationDefencesAtom, { board: "c5" });
  store.set(savedPreparationsAtom, []);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (element: React.ReactElement) =>
  act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={store}>{element}</Provider>
      </MantineProvider>,
    ),
  );
const click = (element: Element | null | undefined) =>
  act(async () => (element as HTMLElement).click());
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent === text);

describe("the dialog", () => {
  const onClose = vi.fn();
  const show = (saved: SavedPreparation | null) =>
    render(
      <PrepareOpponentModal
        entry={saved}
        newTabId="home"
        countsSource={countsSource}
        onClose={onClose}
      />,
    );
  const startButton = () => document.querySelector<HTMLButtonElement>("[data-prepare-start]")!;
  const type = async (text: string) => {
    const input = document.querySelector<HTMLInputElement>(
      "[data-prepare-opponent] [data-autofocus]",
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const offered = () =>
    [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent);
  const pickPlayer = async () => {
    await type("pressl");
    // The full name names a player only once the search's answer is on screen.
    await vi.waitFor(() => expect(offered()).toContain("Pressler, Paul"));
    await type("Pressler, Paul");
  };
  const asked = (call = 0) => mocks.quickPreparation.mock.calls[call][0];

  test("starts for a found player with the defaults, in the reference database", async () => {
    mocks.quickPreparation.mockResolvedValue(started());
    await show(null);
    expect(startButton().disabled).toBe(true);
    await pickPlayer();
    expect(mocks.queryPlayers.mock.calls[0][0]).toEqual(handle("mega"));
    await click(document.querySelector('input[type="radio"][value="20"]'));
    await click(startButton());
    expect(asked()).toMatchObject({
      owner: { playerName: "Pressler, Paul", database: "mega.db3", opponentColor: "white" },
      settings: defaultPreparationSettings({ board: "c5" }, 20),
      reference: countsSource,
      newTabId: "home",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(store.get(practiceTrainMinutesAtom)).toBe(10);
  });

  test("uses what was saved for that opponent in that colour", async () => {
    mocks.quickPreparation.mockResolvedValue(started());
    store.set(savedPreparationsAtom, [entry()]);
    await show(null);
    await pickPlayer();
    await click(document.querySelector('input[type="radio"][value="black"]'));
    await click(startButton());
    expect(asked().settings).toEqual(savedSettings(entry()));
  });

  test("a saved preparation goes on at once", async () => {
    mocks.quickPreparation.mockReturnValue(new Promise(() => undefined));
    await show(entry());
    expect(mocks.quickPreparation).toHaveBeenCalledTimes(1);
    expect(asked()).toMatchObject({
      owner: { playerName: "Pressler, Paul", database: "mega.db3", opponentColor: "black" },
      settings: savedSettings(entry()),
    });
    expect(asked().owner).not.toHaveProperty("positions");
    await act(async () => asked().onSearching("search-1"));
    expect(document.body.textContent).toContain("Databases.OpeningTree.Searching(Pressler)");
    expect(asked().signal.aborted).toBe(false);
    await act(async () => root.render(null));
    expect(asked().signal.aborted).toBe(true);
  });

  test.each<[QuickPreparationResult, string]>([
    [{ kind: "database-missing" }, "Home.Prepare.DatabaseMissing(mega.db3)"],
    [{ kind: "player-missing" }, "Home.Prepare.PlayerMissing(Pressler, Paul,mega.db3)"],
    [{ kind: "empty-repertoire", reason: "no-files" }, "Databases.Preparation.NoRepertoireFiles"],
    [
      { kind: "empty-repertoire", reason: "no-color-chapters" },
      "Databases.Preparation.NoColorChapters(Fen.White)",
    ],
    [{ kind: "repertoire-failed" }, "Databases.Preparation.RepertoireReadFailed"],
    [{ kind: "no-positions" }, "Home.Prepare.NothingToTrain(Pressler)"],
    [{ kind: "practice-unreadable" }, "Databases.Preparation.PracticeDataUnreadable"],
    [
      { kind: "empty-repertoire", reason: "paused" },
      "Databases.Preparation.ChaptersPaused(Fen.White)",
    ],
    [{ kind: "paused" }, "Databases.Preparation.TrainPaused"],
    [{ kind: "failed", error: undefined }, "Databases.LoadError.Title"],
  ])("%o says why and can be tried again or opened", async (result, text) => {
    mocks.quickPreparation.mockResolvedValue(result);
    await show(entry());
    expect(document.querySelector("[data-prepare-failure]")?.textContent).toBe(text);
    expect(onClose).not.toHaveBeenCalled();
    await click(button("Common.Retry"));
    expect(mocks.quickPreparation).toHaveBeenCalledTimes(2);
    await click(button("Home.Prepare.Open"));
    expect(mocks.openSaved.mock.calls[0][0].owner).toMatchObject({ playerName: "Pressler, Paul" });
  });

  test("goes on when development mounts it twice, and Cancel stops it", async () => {
    mocks.quickPreparation.mockReturnValue(new Promise(() => undefined));
    const modal = (
      <PrepareOpponentModal
        entry={entry()}
        newTabId="home"
        countsSource={countsSource}
        onClose={onClose}
      />
    );
    await act(async () =>
      root.render(
        <StrictMode>
          <MantineProvider env="test">
            <Provider store={store}>{modal}</Provider>
          </MantineProvider>
        </StrictMode>,
      ),
    );
    expect(mocks.quickPreparation).toHaveBeenCalledTimes(2);
    expect([asked(0).signal.aborted, asked(1).signal.aborted]).toEqual([true, false]);
    await click(button("Common.Cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("a start that breaks stays in the dialog and can be tried again", async () => {
    mocks.quickPreparation.mockRejectedValue(new Error("disk"));
    await show(entry());
    expect(document.querySelector("[data-prepare-failure]")).not.toBeNull();
    mocks.quickPreparation.mockResolvedValue(started());
    await click(button("Common.Retry"));
    expect(onClose).toHaveBeenCalledTimes(1);
    // Nothing was left out, so nothing is told.
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  test("does one thing at a time: what it did before stops", async () => {
    mocks.quickPreparation.mockResolvedValue({ kind: "player-missing" });
    mocks.openSaved.mockReturnValue(new Promise(() => undefined));
    await show(entry());
    await click(button("Home.Prepare.Open"));
    await click(button("Home.Prepare.Open"));
    const opening = (call: number) => mocks.openSaved.mock.calls[call][0].signal.aborted;
    expect([opening(0), opening(1)]).toEqual([true, false]);
    mocks.quickPreparation.mockReturnValue(new Promise(() => undefined));
    await click(button("Common.Retry"));
    expect(opening(1)).toBe(true);
    await act(async () => root.render(null));
    expect(asked(1).signal.aborted).toBe(true);
  });

  test("a card that cannot be opened is told, unless the dialog stopped it", async () => {
    mocks.quickPreparation.mockResolvedValue({ kind: "player-missing" });
    mocks.openSaved.mockRejectedValue(new Error("route"));
    await show(entry());
    await click(button("Home.Prepare.Open"));
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    let fail!: (error: Error) => void;
    mocks.openSaved.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
    await click(button("Home.Prepare.Open"));
    await act(async () => root.render(null));
    await act(async () => fail(new Error("route")));
    expect(mocks.notify).toHaveBeenCalledTimes(1);
  });

  test("a failure goes with the opponent it was about", async () => {
    mocks.quickPreparation.mockResolvedValue({ kind: "no-positions" });
    await show(null);
    await pickPlayer();
    await click(startButton());
    expect(document.querySelector("[data-prepare-failure]")).not.toBeNull();
    await click(document.querySelector('input[type="radio"][value="black"]'));
    expect(document.querySelector("[data-prepare-failure]")).toBeNull();
    expect(startButton().textContent).toBe("Home.TrainOpenings.Start");
  });

  test("offers what the database found, however the name was typed", async () => {
    mocks.queryPlayers.mockResolvedValue({ data: [{ id: 9, name: "Straße, Max" }], count: null });
    await show(null);
    await type("Strasse");
    await vi.waitFor(() => expect(offered()).toContain("Straße, Max"));
  });

  test("another database or other text needs a player anew", async () => {
    await show(null);
    await pickPlayer();
    expect(startButton().disabled).toBe(false);
    await type("Pressler, Pau");
    expect(startButton().disabled).toBe(true);
    await type("Pressler, Paul");
    expect(startButton().disabled).toBe(false);
    await chooseSelectOption(
      document.querySelector<HTMLInputElement>("[data-prepare-opponent] input[readonly]")!,
      "club.db3",
    );
    expect(startButton().disabled).toBe(true);
    expect(
      document.querySelector<HTMLInputElement>("[data-prepare-opponent] [data-autofocus]")!.value,
    ).toBe("");
  });

  test("a database list that cannot be read says so and can be read again", async () => {
    const mutate = vi.fn();
    mocks.listing = undefined;
    mocks.listingState = { error: new Error("disk"), mutate };
    await show(null);
    const failure = document.querySelector("[data-prepare-listing-failure]")!;
    expect(failure.textContent).toContain("Databases.LoadError.Title");
    await click(failure.querySelector("button"));
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  test("without a library folder it says so and searches nothing", async () => {
    store.set(fileWorkspaceAtom, null);
    await show(entry());
    expect(document.querySelector("[data-prepare-failure]")?.textContent).toBe(
      "Databases.Preparation.NoWorkspace",
    );
    expect(mocks.quickPreparation).not.toHaveBeenCalled();
  });

  test("a started training names what it had to leave out", async () => {
    mocks.quickPreparation.mockResolvedValue(
      started({ partial: true, skippedChapters: 2, onlineFailed: true }),
    );
    await show(entry());
    expect(mocks.notify.mock.calls.map(([note]) => note.message)).toEqual([
      "Databases.Preparation.PartialRepertoire",
      "Databases.Preparation.ChaptersSkipped(2)",
      "Databases.OpeningTree.OnlineUnavailable",
    ]);
  });
});

describe("the saved list", () => {
  const onContinue = vi.fn();
  const onOpen = vi.fn();
  const deck = (status: PracticeDeckValue["status"]): PracticeDeckValue =>
    ({
      status,
      positions: [{ fen: E4, answer: "e5", card: { last_review: new Date(START + 1) } }],
    }) as unknown as PracticeDeckValue;
  const show = (decks: ReadonlyMap<string, PracticeDeckValue> | null) =>
    render(<SavedPreparations decks={decks} onContinue={onContinue} onOpen={onOpen} />);
  const rows = () => [...document.querySelectorAll("[data-saved-preparation]")];

  test("shows nothing without one", async () => {
    await show(new Map());
    expect(document.querySelector("[data-saved-preparations]")).toBeNull();
  });

  test("names the newest first with their progress, continues, opens and removes", async () => {
    const id = (index: number) => `0123abcd-0000-4000-8000-00000000000${index}`;
    const many = Array.from({ length: 6 }, (_, index) =>
      entry({ id: id(index), playerName: `Player ${index}` }),
    );
    store.set(savedPreparationsAtom, many);
    await show(new Map([["a", deck("ready")]]));
    expect(rows()).toHaveLength(5);
    expect(rows()[0].textContent).toContain("Player 5");
    expect(rows()[0].textContent).toContain("Home.Prepare.PlaysBlackHome.Prepare.Progress(1,2)");
    const [go, open, remove] = rows()[0].querySelectorAll("button");
    await click(go);
    expect(onContinue).toHaveBeenCalledWith(many[5]);
    await click(open);
    expect(onOpen).toHaveBeenCalledWith(many[5]);
    await click(remove);
    expect(store.get(savedPreparationsAtom).map((item) => item.id)).not.toContain(id(5));
  });

  test("shows no number while practice data is read or cannot be read", async () => {
    store.set(savedPreparationsAtom, [entry()]);
    await show(null);
    expect(rows()[0].textContent).not.toContain("Progress");
    await show(
      new Map([
        ["a", deck("ready")],
        ["b", deck("read-failed")],
      ]),
    );
    expect(rows()[0].textContent).not.toContain("Progress");
  });
});
