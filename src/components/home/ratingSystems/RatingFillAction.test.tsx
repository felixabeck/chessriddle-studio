import { MantineProvider } from "@mantine/core";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle, EloFill, PlayerEloGame } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { fideKindsForGame } from "./fide";
import type { RatingHistory, RatingSystem } from "./index";
import {
  RatingFillAction,
  RATING_FILL_BATCH,
  type RatingFillMode,
  type RatingFillSource,
  ratingFillBatches,
  ratingFillsFor,
} from "./RatingFillAction";

const mocks = vi.hoisted(() => ({
  linkedId: vi.fn<(playerName: string) => string | undefined>(),
  getPlayerEloGames: vi.fn(),
  fillPlayerElos: vi.fn(),
  notify: vi.fn(),
  show: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("./useRatings", () => ({
  useLinkedRatingId: (_system: unknown, playerName: string) => mocks.linkedId(playerName),
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    getPlayerEloGames: mocks.getPlayerEloGames,
    fillPlayerElos: mocks.fillPlayerElos,
  },
}));
vi.mock("@/components/files/notifyError", () => ({ notifyUnlessCancelled: mocks.notify }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.show } }));
vi.mock("@/components/databases/databaseMutation", () => ({
  refreshDatabaseGameQueriesOrNotify: mocks.refresh,
}));
vi.mock("@/components/common/AppModal", () => ({
  default: ({ children, opened }: { children?: ReactNode; opened: boolean }) =>
    opened ? <div role="dialog">{children}</div> : null,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts
        ? `${key}(${Object.entries(opts)
            .map(([k, v]) => `${k}=${v}`)
            .join(",")})`
        : key,
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const history: RatingHistory = {
  standard: [{ month: "2025-01", rating: 1900 }],
  blitz: [],
};
const historyFn = vi.fn<(id: string) => Promise<RatingHistory>>();
const system = {
  id: "fide",
  label: "FIDE",
  kinds: [],
  history: historyFn,
  kindsForGame: fideKindsForGame,
} as unknown as RatingSystem;

const fileA: DatabaseHandle = { id: { id: "a" }, kind: "database" };
const fileB: DatabaseHandle = { id: { id: "b" }, kind: "database" };
const sourceA: RatingFillSource = { file: fileA, playerIds: [7], databaseTitle: "Club" };
const sourceB: RatingFillSource = { file: fileB, playerIds: [3], databaseTitle: "Online" };

function entry(game_id: number, overrides: Partial<PlayerEloGame> = {}): PlayerEloGame {
  return {
    game_id,
    side: "white",
    elo: null,
    online: false,
    date: "2025.03.01",
    time_control: null,
    event_classes: [],
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.linkedId.mockImplementation((name) => (name === "Me" ? "1503014" : undefined));
  historyFn.mockResolvedValue(history);
  mocks.getPlayerEloGames.mockResolvedValue({ entries: [], next_after: null, numbering: "0" });
  mocks.fillPlayerElos.mockImplementation(
    async (_file, _id, _numbering, fills: EloFill[]) => fills.length,
  );
  mocks.refresh.mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(
  sources: RatingFillSource[],
  playerName = "Me",
  mode: RatingFillMode = "missing",
) {
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <RatingFillAction system={system} playerName={playerName} sources={sources} mode={mode} />
      </MantineProvider>,
    );
  });
}

const button = () =>
  host.querySelector<HTMLButtonElement>("[data-fill-missing-ratings], [data-replace-ratings]");
const dialog = () => host.querySelector('[role="dialog"]');

async function clickFill() {
  await act(async () => button()!.click());
}

async function confirm(label = "Databases.FIDE.Fill") {
  const fill = [...dialog()!.querySelectorAll("button")].find(
    (element) => element.textContent === label,
  )!;
  await act(async () => fill.click());
}

test("ratingFillsFor uses the game's date and time control and counts games without a rating", () => {
  const result = ratingFillsFor(system, history, [
    entry(1),
    entry(2, { side: "black", date: "2024.12.31" }),
    entry(3, { time_control: "180+2" }),
    entry(4, { date: null }),
    entry(5, { side: "black" }),
  ]);
  expect(result.fills).toEqual([
    { game_id: 1, side: "white", expected: null, elo: 1900 },
    { game_id: 5, side: "black", expected: null, elo: 1900 },
  ]);
  expect(result.skipped).toBe(3);
});

test("a replacement rates a game without a time control by its event's name", () => {
  const full: RatingHistory = {
    standard: [{ month: "2023-01", rating: 2830 }],
    rapid: [{ month: "2023-01", rating: 2750 }],
    blitz: [{ month: "2023-01", rating: 2880 }],
  };
  const game = (game_id: number, elo: number, overrides: Partial<PlayerEloGame>) =>
    entry(game_id, { date: "2023.12.27", elo, ...overrides });
  const result = ratingFillsFor(
    system,
    full,
    [
      // Already the rapid rating: the standard one must not replace it.
      game(1, 2750, { event_classes: ["rapid"] }),
      // Written wrongly before: repaired.
      game(2, 2830, { event_classes: ["rapid"] }),
      // "Rapid & Blitz": nothing tells which.
      game(3, 2700, { event_classes: ["blitz", "rapid"] }),
      game(4, 2700, { event_classes: [] }),
      game(5, 2700, { event_classes: ["blitz"], time_control: "5400+30" }),
      game(6, 2700, { event_classes: ["blitz"], online: true }),
    ],
    "replace",
  );
  expect(result).toEqual({
    fills: [
      { game_id: 2, side: "white", expected: 2830, elo: 2750 },
      { game_id: 4, side: "white", expected: 2700, elo: 2830 },
      { game_id: 5, side: "white", expected: 2700, elo: 2830 },
    ],
    skipped: 1,
    online: 1,
  });
});

test("ratingFillBatches splits into native calls of at most the batch size", () => {
  const fills = Array.from({ length: RATING_FILL_BATCH + 1 }, (_, index) => ({
    game_id: index,
    side: "white" as const,
    expected: null,
    elo: 1500,
  }));
  expect(ratingFillBatches(fills).map((batch) => batch.length)).toEqual([RATING_FILL_BATCH, 1]);
  expect(ratingFillBatches([])).toEqual([]);
});

test("nothing is offered without a link or without a writable database", async () => {
  await render([sourceA], "Someone Else");
  expect(button()).toBeNull();
  await render([], "Me");
  expect(button()).toBeNull();
});

test("the whole flow pages through each source, confirms the count and writes in batches", async () => {
  const many = Array.from({ length: RATING_FILL_BATCH + 2 }, (_, index) => entry(index + 1));
  mocks.getPlayerEloGames.mockImplementation(
    async (file: DatabaseHandle, _id: number, _scope: string, after: number | null) => {
      if (file === fileA)
        return after === null
          ? {
              entries: many.slice(0, RATING_FILL_BATCH),
              next_after: RATING_FILL_BATCH,
              numbering: "0",
            }
          : { entries: many.slice(RATING_FILL_BATCH), next_after: null, numbering: "0" };
      return { entries: [entry(1, { time_control: "180+2" })], next_after: null, numbering: "0" };
    },
  );
  await render([sourceA, sourceB]);
  await clickFill();

  expect(historyFn).toHaveBeenCalledWith("1503014");
  expect(mocks.getPlayerEloGames).toHaveBeenCalledWith(
    fileA,
    7,
    "missing",
    null,
    expect.anything(),
  );
  expect(mocks.getPlayerEloGames).toHaveBeenCalledWith(
    fileA,
    7,
    "missing",
    RATING_FILL_BATCH,
    expect.anything(),
  );
  expect(dialog()!.textContent).toContain(
    `Databases.FIDE.FillConfirm(system=FIDE,count=${RATING_FILL_BATCH + 2})`,
  );
  expect(dialog()!.textContent).toContain("Databases.FIDE.FillSkipped(system=FIDE,count=1)");

  await confirm();
  expect(
    mocks.fillPlayerElos.mock.calls.map(([file, id, _numbering, fills]) => [
      file,
      id,
      fills.length,
    ]),
  ).toEqual([
    [fileA, 7, RATING_FILL_BATCH],
    [fileA, 7, 2],
  ]);
  expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ file: fileA }));
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({
      color: "success",
      message: `Databases.FIDE.Filled(system=FIDE,count=${RATING_FILL_BATCH + 2})`,
    }),
  );
  expect(dialog()).toBeNull();
  expect(button()!.disabled).toBe(false);
});

test("a failed history lookup is reported and the button can be used again", async () => {
  const failure = new Error("rate limited");
  historyFn.mockRejectedValueOnce(failure);
  await render([sourceA]);
  await clickFill();
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("Databases.FIDE.HistoryFailed", failure);
  expect(mocks.getPlayerEloGames).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
  expect(button()!.disabled).toBe(false);

  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  await clickFill();
  expect(historyFn).toHaveBeenCalledTimes(2);
  expect(dialog()).not.toBeNull();
});

test("a failed source is reported by name and the others continue", async () => {
  const failure = new Error("database is locked");
  mocks.getPlayerEloGames.mockImplementation(async (file: DatabaseHandle) => {
    if (file === fileA) throw failure;
    return { entries: [entry(9)], next_after: null, numbering: "0" };
  });
  await render([sourceA, sourceB]);
  await clickFill();
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    "Databases.FIDE.FillSourceFailed(database=Club)",
    failure,
    "database",
  );
  expect(dialog()!.textContent).toContain("Databases.FIDE.FillConfirm(system=FIDE,count=1)");
});

test("when every source fails only the errors show, no count", async () => {
  mocks.getPlayerEloGames.mockRejectedValue(new Error("gone"));
  await render([sourceA, sourceB]);
  await clickFill();
  expect(mocks.notify).toHaveBeenCalledTimes(2);
  expect(mocks.show).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
  expect(button()!.disabled).toBe(false);
});

test("nothing to fill shows an information instead of a confirmation", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1, { date: null })],
    next_after: null,
    numbering: "0",
  });
  await render([sourceA]);
  await clickFill();
  expect(dialog()).toBeNull();
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ message: "Databases.FIDE.NothingToFill(system=FIDE,count=1)" }),
  );

  mocks.getPlayerEloGames.mockResolvedValue({ entries: [], next_after: null, numbering: "0" });
  await clickFill();
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ message: "Databases.FIDE.NoMissingRatings" }),
  );
});

test("a failed second batch stops that source, names the games already filled and refreshes", async () => {
  const many = Array.from({ length: RATING_FILL_BATCH + 1 }, (_, index) => entry(index + 1));
  mocks.getPlayerEloGames.mockResolvedValue({ entries: many, next_after: null, numbering: "0" });
  const failure = new Error("disk full");
  mocks.fillPlayerElos.mockResolvedValueOnce(RATING_FILL_BATCH).mockRejectedValueOnce(failure);
  await render([sourceA]);
  await clickFill();
  await confirm();
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    `Databases.FIDE.FillStoppedAfter(database=Club,count=${RATING_FILL_BATCH})`,
    failure,
    "database",
  );
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({
      message: `Databases.FIDE.Filled(system=FIDE,count=${RATING_FILL_BATCH})`,
    }),
  );
});

test("a durability-uncertain write warns not to retry and still refreshes", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  mocks.fillPlayerElos.mockRejectedValueOnce({
    tag: "backend-error",
    category: "durability",
    message: "fsync failed",
  });
  await render([sourceA]);
  await clickFill();
  await confirm();
  expect(mocks.show).toHaveBeenCalledWith(
    expect.objectContaining({
      color: "warning",
      message: expect.stringContaining("Common.DurabilityUncertain"),
    }),
  );
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(mocks.show).not.toHaveBeenCalledWith(expect.objectContaining({ color: "success" }));
  expect(mocks.show).not.toHaveBeenCalledWith(
    expect.objectContaining({ message: "Databases.FIDE.NothingLeftToFill" }),
  );
});

test("a fill that finds every rating filled meanwhile says so instead of a success", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  mocks.fillPlayerElos.mockResolvedValueOnce(0);
  await render([sourceA]);
  await clickFill();
  await confirm();
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ message: "Databases.FIDE.NothingLeftToFill" }),
  );
});

test("closing the card while it reads aborts the read and reports nothing", async () => {
  let signal: AbortSignal | undefined;
  mocks.getPlayerEloGames.mockImplementation(
    (_file, _id, _scope, _after, options: { signal: AbortSignal }) => {
      signal = options.signal;
      return new Promise(() => undefined);
    },
  );
  await render([sourceA]);
  await clickFill();
  expect(button()!.disabled).toBe(true);
  await act(async () => root.unmount());
  expect(signal?.aborted).toBe(true);
  expect(mocks.notify).not.toHaveBeenCalled();
  root = createRoot(host);
});

test("a history answer after the card closed starts no read", async () => {
  let resolveHistory!: (value: RatingHistory) => void;
  historyFn.mockReturnValueOnce(new Promise((resolve) => (resolveHistory = resolve)));
  await render([sourceA]);
  await clickFill();
  await act(async () => root.unmount());
  await act(async () => resolveHistory(history));
  expect(mocks.getPlayerEloGames).not.toHaveBeenCalled();
  root = createRoot(host);
});

test.each([
  ["switching to another player", () => render([sourceA], "Other")],
  [
    "a changed link",
    async () => {
      mocks.linkedId.mockImplementation((name) => (name === "Me" ? "999" : undefined));
      await render([sourceA]);
    },
  ],
  ["other databases", () => render([sourceB])],
])("%s while the confirmation is open closes it", async (_case, change) => {
  mocks.linkedId.mockImplementation((name) =>
    name === "Me" || name === "Other" ? "1503014" : undefined,
  );
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  await render([sourceA]);
  await clickFill();
  expect(dialog()).not.toBeNull();
  await change();
  expect(dialog()).toBeNull();
  expect(mocks.fillPlayerElos).not.toHaveBeenCalled();
});

test("switching player while reading aborts that read", async () => {
  mocks.linkedId.mockImplementation((name) =>
    name === "Me" || name === "Other" ? "1503014" : undefined,
  );
  let signal: AbortSignal | undefined;
  mocks.getPlayerEloGames.mockImplementationOnce(
    (_file, _id, _scope, _after, options: { signal: AbortSignal }) => {
      signal = options.signal;
      return new Promise(() => undefined);
    },
  );
  await render([sourceA]);
  await clickFill();
  await render([sourceA], "Other");
  expect(signal?.aborted).toBe(true);
  expect(button()!.disabled).toBe(false);
});

test("a write keeps going and reports its result after the card closed mid-write", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  let release!: (count: number) => void;
  mocks.fillPlayerElos.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
  await render([sourceA]);
  await clickFill();
  await confirm();
  await act(async () => root.unmount());
  await act(async () => release(1));
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({
      color: "success",
      message: "Databases.FIDE.Filled(system=FIDE,count=1)",
    }),
  );
  root = createRoot(host);
});

test("a failed first batch reports its database and shows no count and no all-done information", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  const failure = new Error("database is locked");
  mocks.fillPlayerElos.mockRejectedValueOnce(failure);
  await render([sourceA]);
  await clickFill();
  await confirm();
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    "Databases.FIDE.FillSourceFailed(database=Club)",
    failure,
    "database",
  );
  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(mocks.show).not.toHaveBeenCalled();
});

test("every database with fills is written and refreshed, and the sum is reported", async () => {
  mocks.getPlayerEloGames.mockImplementation(async (file: DatabaseHandle) =>
    file === fileA
      ? { entries: [entry(1), entry(2)], next_after: null, numbering: "0" }
      : { entries: [entry(5, { side: "black" })], next_after: null, numbering: "0" },
  );
  await render([sourceA, sourceB]);
  await clickFill();
  await confirm();
  expect(
    mocks.fillPlayerElos.mock.calls.map(([file, id, _numbering, fills]) => [
      file,
      id,
      fills.length,
    ]),
  ).toEqual([
    [fileA, 7, 2],
    [fileB, 3, 1],
  ]);
  expect(mocks.refresh.mock.calls.map(([args]) => args.file)).toEqual([fileA, fileB]);
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ message: "Databases.FIDE.Filled(system=FIDE,count=3)" }),
  );
});

test("a card remounted while its write runs stays busy until the write ends", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  let release!: (count: number) => void;
  mocks.fillPlayerElos.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
  await render([sourceA]);
  await clickFill();
  await confirm();
  expect(dialog()).toBeNull();
  expect(button()!.disabled).toBe(true);
  // The write's revision bump reloads the card: a fresh mount with the same identity.
  await act(async () => root.unmount());
  root = createRoot(host);
  await render([sourceA]);
  expect(button()!.disabled).toBe(true);
  expect(button()!.getAttribute("aria-busy")).toBe("true");
  await clickFill();
  expect(historyFn).toHaveBeenCalledTimes(1);
  await act(async () => release(1));
  expect(button()!.disabled).toBe(false);
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ message: "Databases.FIDE.Filled(system=FIDE,count=1)" }),
  );
});

test("two clicks before the next render start one run", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  await render([sourceA]);
  await act(async () => {
    button()!.click();
    button()!.click();
  });
  expect(historyFn).toHaveBeenCalledTimes(1);
  expect(mocks.getPlayerEloGames).toHaveBeenCalledTimes(1);
});

test("a database whose write fails does not stop the next one", async () => {
  mocks.getPlayerEloGames.mockImplementation(async (file: DatabaseHandle) =>
    file === fileA
      ? { entries: [entry(1)], next_after: null, numbering: "0" }
      : { entries: [entry(5, { side: "black" })], next_after: null, numbering: "0" },
  );
  const failure = new Error("database is locked");
  mocks.fillPlayerElos.mockImplementation(
    async (file: DatabaseHandle, _id, _numbering, fills: EloFill[]) => {
      if (file === fileA) throw failure;
      return fills.length;
    },
  );
  await render([sourceA, sourceB]);
  await clickFill();
  await confirm();
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    "Databases.FIDE.FillSourceFailed(database=Club)",
    failure,
    "database",
  );
  expect(mocks.fillPlayerElos.mock.calls.map(([file]) => file)).toEqual([fileA, fileB]);
  expect(mocks.refresh.mock.calls.map(([args]) => args.file)).toEqual([fileB]);
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ message: "Databases.FIDE.Filled(system=FIDE,count=1)" }),
  );
});

test("after Cancel the button starts a new run", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  await render([sourceA]);
  await clickFill();
  const cancel = [...dialog()!.querySelectorAll("button")].find(
    (element) => element.textContent === "Common.Cancel",
  )!;
  await act(async () => cancel.click());
  expect(dialog()).toBeNull();
  expect(button()!.disabled).toBe(false);
  await clickFill();
  expect(historyFn).toHaveBeenCalledTimes(2);
  expect(dialog()).not.toBeNull();
});

test("after a finished write the same card starts a new run", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  await render([sourceA]);
  await clickFill();
  await confirm();
  expect(mocks.fillPlayerElos).toHaveBeenCalledOnce();
  await clickFill();
  expect(historyFn).toHaveBeenCalledTimes(2);
  expect(dialog()).not.toBeNull();
});

test("a replacement writes over other ratings, skips online games and keeps games without a rating", () => {
  const result = ratingFillsFor(
    system,
    history,
    [
      entry(1, { elo: 1750 }),
      entry(2, { elo: 0, side: "black" }),
      entry(3, { elo: 1900 }),
      entry(4, { elo: 1600, online: true }),
      entry(5, { elo: 1600, time_control: "180+2" }),
      entry(6),
    ],
    "replace",
  );
  expect(result.fills).toEqual([
    { game_id: 1, side: "white", expected: 1750, elo: 1900 },
    { game_id: 2, side: "black", expected: 0, elo: 1900 },
    { game_id: 6, side: "white", expected: null, elo: 1900 },
  ]);
  expect(result.skipped).toBe(1);
  expect(result.online).toBe(1);
});

test("the missing mode fills online games like any other", () => {
  const result = ratingFillsFor(system, history, [entry(1, { online: true })]);
  expect(result.fills).toHaveLength(1);
  expect(result.online).toBe(0);
});

test("Replace reads every rated game, names the changes and both skip reasons, and writes", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [
      entry(1, { elo: 1750 }),
      entry(2, { elo: 1900 }),
      entry(3, { elo: 1600, online: true }),
      entry(4, { elo: 1500, online: true }),
      entry(5, { elo: 1600, date: null }),
    ],
    next_after: null,
    numbering: "0",
  });
  await render([sourceA], "Me", "replace");
  expect(button()!.textContent).toBe("Databases.FIDE.ReplaceAll(system=FIDE)");
  await clickFill();
  expect(mocks.getPlayerEloGames).toHaveBeenCalledWith(fileA, 7, "all", null, expect.anything());
  const text = dialog()!.textContent;
  expect(text).toContain("Databases.FIDE.ReplaceConfirm(system=FIDE,count=1)");
  expect(text).toContain("Databases.FIDE.ReplaceSkipped(system=FIDE,count=1)");
  expect(text).toContain("Databases.FIDE.ReplaceSkippedOnline(count=2)");
  await confirm("Databases.FIDE.Replace");
  expect(mocks.fillPlayerElos).toHaveBeenCalledExactlyOnceWith(fileA, 7, "0", [
    { game_id: 1, side: "white", expected: 1750, elo: 1900 },
  ]);
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({
      color: "success",
      title: "Databases.FIDE.ReplaceAll(system=FIDE)",
      message: "Databases.FIDE.Replaced(system=FIDE,count=1)",
    }),
  );
});

test("Replace with nothing to change shows an information instead of a confirmation", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1, { elo: 1900 }), entry(2, { elo: 1500, online: true })],
    next_after: null,
    numbering: "0",
  });
  await render([sourceA], "Me", "replace");
  await clickFill();
  expect(dialog()).toBeNull();
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ message: "Databases.FIDE.NothingToReplace(system=FIDE)" }),
  );
});

test("a replacement that finds every rating changed meanwhile says so", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1, { elo: 1750 })],
    next_after: null,
    numbering: "0",
  });
  mocks.fillPlayerElos.mockResolvedValueOnce(0);
  await render([sourceA], "Me", "replace");
  await clickFill();
  await confirm("Databases.FIDE.Replace");
  expect(mocks.show).toHaveBeenLastCalledWith(
    expect.objectContaining({ message: "Databases.FIDE.NothingLeftToReplace" }),
  );
});

test("while a fill writes, the Replace action of the same card is busy too", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  let release!: (count: number) => void;
  mocks.fillPlayerElos.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
  await render([sourceA]);
  await clickFill();
  await confirm();
  await render([sourceA], "Me", "replace");
  expect(button()!.disabled).toBe(true);
  await act(async () => release(1));
  expect(button()!.disabled).toBe(false);
});

test("a confirmation stays open and cannot be confirmed while the card's other action writes", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "0",
  });
  let release!: (count: number) => void;
  mocks.fillPlayerElos.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <RatingFillAction system={system} playerName="Me" sources={[sourceA]} mode="missing" />
        <RatingFillAction system={system} playerName="Me" sources={[sourceA]} mode="replace" />
      </MantineProvider>,
    );
  });
  const [fillButton, replaceButton] = [
    host.querySelector<HTMLButtonElement>("[data-fill-missing-ratings]")!,
    host.querySelector<HTMLButtonElement>("[data-replace-ratings]")!,
  ];
  // Both readings finish before either write starts: two confirmations are open.
  await act(async () => {
    fillButton.click();
    replaceButton.click();
  });
  const dialogs = () => [...host.querySelectorAll('[role="dialog"]')];
  expect(dialogs()).toHaveLength(2);
  const confirmIn = (index: number, label: string) =>
    [...dialogs()[index]!.querySelectorAll("button")].find((b) => b.textContent === label)!;
  await act(async () => confirmIn(0, "Databases.FIDE.Fill").click());
  expect(dialogs()).toHaveLength(1);
  const replace = confirmIn(0, "Databases.FIDE.Replace");
  expect(replace.disabled).toBe(true);
  await act(async () => release(1));
  expect(replace.disabled).toBe(false);
  await act(async () => replace.click());
  expect(mocks.fillPlayerElos).toHaveBeenCalledTimes(2);
});

test("pages read under different game numberings stop that database as renumbered", async () => {
  mocks.getPlayerEloGames.mockImplementation(
    async (file: DatabaseHandle, _id: number, _scope: string, after: number | null) => {
      if (file === fileA)
        return after === null
          ? { entries: [entry(1)], next_after: 1, numbering: "0" }
          : { entries: [entry(2)], next_after: null, numbering: "1" };
      return { entries: [entry(3)], next_after: null, numbering: "4" };
    },
  );
  await render([sourceA, sourceB]);
  await clickFill();
  expect(mocks.show).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Databases.FIDE.FillSourceFailed(database=Club)",
      message: "Databases.FIDE.Renumbered",
    }),
  );
  await confirm();
  expect(mocks.fillPlayerElos.mock.calls.map(([file, , numbering]) => [file, numbering])).toEqual([
    [fileB, "4"],
  ]);
});

test("a write refused because the database was renumbered says so", async () => {
  mocks.getPlayerEloGames.mockResolvedValue({
    entries: [entry(1)],
    next_after: null,
    numbering: "2",
  });
  mocks.fillPlayerElos.mockRejectedValueOnce({
    tag: "backend-error",
    category: "stale-game",
    message: "The game changed on disk",
  });
  await render([sourceA]);
  await clickFill();
  await confirm();
  expect(mocks.fillPlayerElos).toHaveBeenCalledWith(fileA, 7, "2", expect.any(Array));
  expect(mocks.show).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Databases.FIDE.Renumbered" }),
  );
});
