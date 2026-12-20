import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { getDefaultStore } from "jotai";
import { SWRConfig } from "swr";
import { afterEach, expect, test, vi } from "vitest";
import { createMemoryDatabaseViewStore } from "@/state/store/database";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { DatabaseViewStateContext } from "../databases/DatabaseViewStateContext";
import type { PlayerGameInfo } from "@/bindings";
import type { TournamentsTabView } from "../databases/usePlayerTournamentRows";
import PersonalPlayerCard, { type OnlineStatistics } from "./PersonalCard";
import { playerRatingLinksAtom } from "@/state/playerRatingLinks";

/** This test's database tab view, kept in memory. */
const viewStore = createMemoryDatabaseViewStore("test-view");

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const fide = vi.hoisted(() => ({
  dialog: vi.fn(),
  getFidePlayerById: vi.fn(),
}));
vi.mock("../common/FideInfo", () => ({
  default: (props: { opened: boolean; name: string }) => {
    fide.dialog(props);
    return null;
  },
}));
vi.mock("@/platform/native", () => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock("@/utils/lichess/fide", async () => {
  const actual =
    await vi.importActual<typeof import("@/utils/lichess/fide")>("@/utils/lichess/fide");
  return { ...actual, getFidePlayerById: fide.getFidePlayerById };
});
vi.mock("./PersonalCardPanels/OpeningsPanel", () => ({
  default: () => <div data-accounts-openings />,
}));
const panels = vi.hoisted(() => ({ overview: vi.fn(), ratings: vi.fn(), openingTree: vi.fn() }));
vi.mock("./PersonalCardPanels/OverviewPanel", () => ({
  default: (props: unknown) => {
    panels.overview(props);
    return <div data-overview />;
  },
}));
vi.mock("./PersonalCardPanels/RatingsPanel", () => ({
  default: (props: unknown) => {
    panels.ratings(props);
    return <div data-ratings />;
  },
}));
vi.mock("../databases/PlayerOpeningTree", () => ({
  default: (props: unknown) => {
    panels.openingTree(props);
    return <div data-database-openings />;
  },
}));
vi.mock("../databases/PlayerTournamentsTable", () => ({
  PlayerTournamentsTable: ({
    sources,
    notices = [],
  }: {
    sources: { playerIds: number[] }[];
    notices?: string[];
  }) => (
    <div data-player-tournaments-panel>
      {[sources.map((source) => source.playerIds.join(",")).join(";"), ...notices].join("|")}
    </div>
  ),
}));
vi.mock("../databases/PlayerPreparation", () => ({
  default: () => <div data-database-preparation />,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

test("Accounts retains OpeningsPanel while only the database caller renders the player opening tree", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  viewStore.getState().setPlayersActiveTab("openings");
  try {
    for (const database of [false, true]) {
      await act(async () =>
        root.render(
          <MantineProvider>
            <DatabaseViewStateContext.Provider value={viewStore}>
              <PersonalPlayerCard
                name="Player"
                playerKey="lichess:player"
                setPlayerKey={vi.fn()}
                info={{ fide_id: null, site_stats_data: [] }}
                isDatabase={database}
                databasePlayer={
                  database
                    ? {
                        player: { id: 1, name: "Player", elo: null, game_count: 1 },
                        file: { kind: "database", id: { id: "A" } },
                      }
                    : undefined
                }
              />
            </DatabaseViewStateContext.Provider>
          </MantineProvider>,
        ),
      );
      expect(container.querySelector("[data-accounts-openings]") !== null).toBe(!database);
      expect(
        container.querySelector('input[aria-label="Home.Accounts.PlayerName"]'),
      ).not.toBeNull();
      expect(container.querySelector("[data-database-openings]") !== null).toBe(database);
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    viewStore.getState().setPlayersActiveTab("overview");
  }
});

const daily = (date: string, timeControl: string, won: number, elo: number | null) => ({
  date,
  time_control: timeControl,
  won,
  drawn: 0,
  lost: 0,
  event_classes: [],
  online: false,
  max_player_elo: elo,
});
const colors = (won: number) => [
  {
    time_control: "180+0",
    is_player_white: true,
    won,
    drawn: 0,
    lost: 0,
    rated_won: 0,
    rated_drawn: 0,
    rated_lost: 0,
    opponent_elo_sum: 0,
  },
];
const boardInfo: PlayerGameInfo = {
  fide_id: null,
  site_stats_data: [
    {
      site: "Bundesliga",
      player: "Bergmann, Thomas",
      daily: [],
      openings: [],
      colors: colors(3),
      latest: [],
    },
  ],
};
const onlineInfo: PlayerGameInfo = {
  fide_id: null,
  site_stats_data: [
    {
      site: "Lichess",
      player: "Thomzilla",
      daily: [daily("2026.11.20", "180+0", 4, 2140), daily("2026.11.21", "600+0", 1, 2050)],
      openings: [],
      colors: colors(5),
      latest: [],
    },
  ],
};
const databasePlayer = {
  player: { id: 1, name: "Bergmann, Thomas", elo: 2026, game_count: 3 },
  file: { kind: "database" as const, id: { id: "mega" } },
};
const onlineFile = { kind: "database" as const, id: { id: "online" } };

async function renderCard(
  root: ReturnType<typeof createRoot>,
  tab: "overview" | "ratings" | "openings",
  online?: OnlineStatistics,
  cardKey = "first",
) {
  viewStore.getState().setPlayersActiveTab(tab);
  await act(async () =>
    root.render(
      <MantineProvider>
        <DatabaseViewStateContext.Provider value={viewStore}>
          <PersonalPlayerCard
            key={cardKey}
            name="Bergmann, Thomas"
            info={boardInfo}
            isDatabase
            databasePlayer={databasePlayer}
            online={online}
          />
        </DatabaseViewStateContext.Provider>
      </MantineProvider>,
    ),
  );
}

async function withCard(
  run: (container: HTMLDivElement, root: ReturnType<typeof createRoot>) => Promise<void>,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  panels.overview.mockClear();
  panels.ratings.mockClear();
  try {
    await run(container, root);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    viewStore.getState().setPlayersActiveTab("overview");
  }
}

const sourceSwitch = (container: HTMLElement) =>
  container.querySelector("[data-statistics-source]");
async function choose(container: HTMLElement, source: "overTheBoard" | "online") {
  const input = container.querySelector<HTMLInputElement>(
    `[data-statistics-source] input[value="${source}"]`,
  )!;
  await act(async () => input.click());
}

test("a player without downloaded online games has no source switch", async () => {
  await withCard(async (container, root) => {
    await renderCard(root, "overview");
    expect(sourceSwitch(container)).toBeNull();
    expect(panels.overview.mock.calls.at(-1)?.[0]).toMatchObject({
      info: boardInfo,
      databasePlayer,
    });
  });
});

test("the opening tree gets the statistics of both the over-the-board and the online games", async () => {
  const online: OnlineStatistics = {
    kind: "ready",
    info: onlineInfo,
    databasePlayer: { player: { id: 9 }, file: onlineFile },
  };
  await withCard(async (_container, root) => {
    await renderCard(root, "openings", online);
    expect(panels.openingTree.mock.calls.at(-1)?.[0]).toEqual({
      ...databasePlayer,
      info: boardInfo,
      onlineInfo: online,
    });
  });
});

test("a header action shares the name line with the info button; without one the line is unchanged", async () => {
  await withCard(async (container, root) => {
    viewStore.getState().setPlayersActiveTab("overview");
    await act(async () =>
      root.render(
        <MantineProvider>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <PersonalPlayerCard
              name="Bergmann, Thomas"
              info={boardInfo}
              isDatabase
              databasePlayer={databasePlayer}
              headerAction={<button data-header-action>add</button>}
            />
          </DatabaseViewStateContext.Provider>
        </MantineProvider>,
      ),
    );
    const line = container.querySelector("[data-card-name-line]")!;
    expect(line.textContent).toContain("Bergmann, Thomas");
    const actions = [...line.querySelectorAll("button")];
    // The action comes first, the info button last.
    expect(actions[0].hasAttribute("data-header-action")).toBe(true);
    expect(actions.at(-1)?.getAttribute("aria-label")).toBe("Databases.FIDE.Info");

    await renderCard(root, "overview");
    expect(container.querySelector("[data-card-name-line]")).toBeNull();
    expect(container.querySelector('[aria-label="Databases.FIDE.Info"]')).not.toBeNull();
  });
});

test("the Overview switches between the over-the-board and the online games, each with its count", async () => {
  const online: OnlineStatistics = {
    kind: "ready",
    info: onlineInfo,
    databasePlayer: { player: { id: 9 }, file: onlineFile },
  };
  await withCard(async (container, root) => {
    await renderCard(root, "overview", online);
    expect(sourceSwitch(container)?.textContent).toContain(
      "Databases.OpeningTree.OverTheBoard · 3",
    );
    expect(sourceSwitch(container)?.textContent).toContain("Databases.OpeningTree.Online · 5");
    // The over-the-board games come first.
    expect(panels.overview.mock.calls.at(-1)?.[0]).toMatchObject({
      info: boardInfo,
      databasePlayer,
    });

    await choose(container, "online");
    expect(panels.overview.mock.calls.at(-1)?.[0]).toEqual({
      playerKey: "",
      info: onlineInfo,
      isDatabase: true,
      databasePlayer: { player: { id: 9 }, file: onlineFile },
      onlineSites: ["lichess"],
    });

    await choose(container, "overTheBoard");
    expect(panels.overview.mock.calls.at(-1)?.[0]).toMatchObject({ info: boardInfo });
  });
});

test("the online ratings start on the site and time control with the most rated games", async () => {
  const online: OnlineStatistics = {
    kind: "ready",
    info: onlineInfo,
    databasePlayer: { player: { id: 9 }, file: onlineFile },
  };
  await withCard(async (container, root) => {
    await renderCard(root, "ratings", online);
    expect(panels.ratings.mock.calls.at(-1)?.[0]).toMatchObject({ info: boardInfo });
    expect(panels.ratings.mock.calls.at(-1)?.[0].onlineFilters).toBeUndefined();

    await choose(container, "online");
    expect(panels.ratings.mock.calls.at(-1)?.[0]).toEqual({
      playerKey: "",
      info: onlineInfo,
      isDatabase: true,
      onlineFilters: { sites: ["lichess"], initial: { website: "Lichess", timeControl: "blitz" } },
    });
  });
});

test("online games still being read show a loader, unreadable ones say so", async () => {
  await withCard(async (container, root) => {
    await renderCard(root, "overview", { kind: "pending" });
    const labels = [...container.querySelectorAll("[data-statistics-source] label")].map(
      (label) => label.textContent,
    );
    expect(labels).toEqual([
      "Databases.OpeningTree.OverTheBoard · 3",
      "Databases.OpeningTree.Online",
    ]);
    // The over-the-board games stay readable while the online ones are not.
    expect(container.querySelector("[data-overview]")).not.toBeNull();
    expect(panels.overview.mock.calls.at(-1)?.[0]).toMatchObject({ info: boardInfo });
    await choose(container, "online");
    expect(container.textContent).toContain("Databases.Player.ProcessingData");
    expect(container.querySelector("[data-overview]")).toBeNull();

    await choose(container, "overTheBoard");
    await renderCard(root, "overview", { kind: "unavailable" });
    expect(container.querySelector("[data-overview]")).not.toBeNull();
    await choose(container, "online");
    expect(container.textContent).toContain("Databases.OpeningTree.OnlineUnavailable");
    expect(container.querySelector("[data-overview]")).toBeNull();
  });
});

test("a new card, as another player gets, starts on the over-the-board games again", async () => {
  const online: OnlineStatistics = {
    kind: "ready",
    info: onlineInfo,
    databasePlayer: { player: { id: 9 }, file: onlineFile },
  };
  await withCard(async (container, root) => {
    await renderCard(root, "overview", online);
    await choose(container, "online");
    expect(panels.overview.mock.calls.at(-1)?.[0]).toMatchObject({ info: onlineInfo });
    // The same card keeps the choice on a re-render.
    await renderCard(root, "overview", online);
    expect(panels.overview.mock.calls.at(-1)?.[0]).toMatchObject({ info: onlineInfo });

    await renderCard(root, "overview", online, "second");
    expect(panels.overview.mock.calls.at(-1)?.[0]).toMatchObject({ info: boardInfo });
    expect(
      container.querySelector<HTMLInputElement>(
        '[data-statistics-source] input[value="overTheBoard"]',
      )?.checked,
    ).toBe(true);
  });
});

test("the Openings tab has no source switch", async () => {
  await withCard(async (container, root) => {
    viewStore.getState().setPlayersActiveTab("openings");
    await act(async () =>
      root.render(
        <MantineProvider>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <PersonalPlayerCard
              name="Bergmann, Thomas"
              info={boardInfo}
              isDatabase
              databasePlayer={databasePlayer}
              online={{
                kind: "ready",
                info: onlineInfo,
                databasePlayer: { player: { id: 9 }, file: onlineFile },
              }}
            />
          </DatabaseViewStateContext.Provider>
        </MantineProvider>,
      ),
    );
    expect(container.querySelector("[data-database-openings]")).not.toBeNull();
    expect(sourceSwitch(container)).toBeNull();
  });
});

test("the Ratings tab shows the same loading and unavailable states for the online games", async () => {
  await withCard(async (container, root) => {
    await renderCard(root, "ratings", { kind: "pending" });
    expect(container.querySelector("[data-ratings]")).not.toBeNull();
    await choose(container, "online");
    expect(container.textContent).toContain("Databases.Player.ProcessingData");
    expect(container.querySelector("[data-ratings]")).toBeNull();

    await renderCard(root, "ratings", { kind: "unavailable" });
    expect(container.textContent).toContain("Databases.OpeningTree.OnlineUnavailable");
    expect(container.querySelector("[data-ratings]")).toBeNull();
  });
});

test("database player card renders Preparation tab while account card falls back to Overview without resetting stored activeTab", async () => {
  await withCard(async (container, root) => {
    viewStore.getState().setPlayersActiveTab("preparation");
    // Database player card shows the Preparation tab and panel.
    await act(async () =>
      root.render(
        <MantineProvider>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <PersonalPlayerCard
              name="Bergmann, Thomas"
              info={boardInfo}
              isDatabase
              databasePlayer={databasePlayer}
            />
          </DatabaseViewStateContext.Provider>
        </MantineProvider>,
      ),
    );
    expect(container.querySelector("[data-database-preparation]")).not.toBeNull();
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
      "Home.Personal.Preparation",
    );

    // Account card has no Preparation tab: shows Overview while stored activeTab stays "preparation".
    await act(async () =>
      root.render(
        <MantineProvider>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <PersonalPlayerCard
              name="Account Player"
              playerKey="lichess:account"
              setPlayerKey={vi.fn()}
              info={boardInfo}
            />
          </DatabaseViewStateContext.Provider>
        </MantineProvider>,
      ),
    );
    expect(container.querySelector("[data-database-preparation]")).toBeNull();
    expect(container.querySelector("[data-overview]")).not.toBeNull();
    expect(viewStore.getState().players.activeTab).toBe("preparation");
  });
});

test("database player card renders the Tournaments tab for that player while account card falls back to Overview", async () => {
  await withCard(async (container, root) => {
    viewStore.getState().setPlayersActiveTab("tournaments");
    await act(async () =>
      root.render(
        <MantineProvider>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <PersonalPlayerCard
              name="Bergmann, Thomas"
              info={boardInfo}
              isDatabase
              databasePlayer={databasePlayer}
            />
          </DatabaseViewStateContext.Provider>
        </MantineProvider>,
      ),
    );
    expect(container.querySelector("[data-player-tournaments-panel]")?.textContent).toBe(
      String(databasePlayer.player.id),
    );
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
      "Databases.PlayerTournaments.Tab",
    );

    await act(async () =>
      root.render(
        <MantineProvider>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <PersonalPlayerCard
              name="Account Player"
              playerKey="lichess:account"
              setPlayerKey={vi.fn()}
              info={boardInfo}
            />
          </DatabaseViewStateContext.Provider>
        </MantineProvider>,
      ),
    );
    expect(container.querySelector("[data-player-tournaments-panel]")).toBeNull();
    expect(container.querySelector("[data-overview]")).not.toBeNull();
    expect(viewStore.getState().players.activeTab).toBe("tournaments");
  });
});

test("the Personal card shows the user's own tournaments, the Coach hint without any, and a loader while looking up", async () => {
  await withCard(async (container, root) => {
    viewStore.getState().setPlayersActiveTab("tournaments");
    const render = (ownTournaments: TournamentsTabView) =>
      act(async () =>
        root.render(
          <MantineProvider>
            <DatabaseViewStateContext.Provider value={viewStore}>
              <PersonalPlayerCard
                name="Account Player"
                playerKey="lichess:account"
                setPlayerKey={vi.fn()}
                info={boardInfo}
                ownTournaments={ownTournaments}
              />
            </DatabaseViewStateContext.Provider>
          </MantineProvider>,
        ),
      );
    await render({
      kind: "ready",
      sources: [{ file: databasePlayer.file, playerIds: [4, 5] }],
      notices: ["Locked: busy"],
    });
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
      "Databases.PlayerTournaments.Tab",
    );
    expect(container.querySelector("[data-player-tournaments-panel]")?.textContent).toBe(
      "4,5|Locked: busy",
    );

    await render({ kind: "none" });
    expect(container.querySelector("[data-player-tournaments-panel]")).toBeNull();
    expect(container.querySelector("[data-own-tournaments-hint]")?.textContent).toBe(
      "Databases.PlayerTournaments.NoOwnGames",
    );

    await render({ kind: "loading" });
    expect(container.querySelector("[data-player-tournaments-panel]")).toBeNull();
    expect(container.querySelector("[data-own-tournaments-hint]")).toBeNull();
    expect(container.querySelector("[data-own-tournaments-loading]")).not.toBeNull();

    await render({ kind: "failed", notices: ["Listing failed"] });
    expect(container.querySelector("[data-player-tournaments-panel]")?.textContent).toBe(
      "|Listing failed",
    );
    expect(container.querySelector("[data-own-tournaments-loading]")).toBeNull();
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
      "Databases.PlayerTournaments.Tab",
    );
  });
});

test("database cards offer no Prepare on board on Overview or Ratings", async () => {
  const onlineStats: OnlineStatistics = {
    kind: "ready",
    info: onlineInfo,
    databasePlayer: { player: { id: 9 }, file: onlineFile },
  };

  await withCard(async (container, root) => {
    // Prepare on board lives on Openings and Preparation only (Felix 2026-11-28): neither
    // statistics tab offers it, with the over-the-board or the online source shown.
    for (const tab of ["overview", "ratings"] as const) {
      await renderCard(root, tab, onlineStats);
      expect(container.querySelector('[role="tabpanel"] [data-prepare-on-board]')).toBeNull();
      await choose(container, "online");
      expect(container.querySelector('[role="tabpanel"] [data-prepare-on-board]')).toBeNull();
    }
  });
});

afterEach(() => {
  getDefaultStore().set(playerRatingLinksAtom, []);
  localStorage.clear();
  fide.dialog.mockReset();
  fide.getFidePlayerById.mockReset();
});

async function renderCardFor(name: string) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <MantineProvider>
        <SWRConfig value={{ provider: () => new Map() }}>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <PersonalPlayerCard
              name={name}
              info={{ fide_id: null, site_stats_data: [] }}
              isDatabase={false}
            />
          </DatabaseViewStateContext.Provider>
        </SWRConfig>
      </MantineProvider>,
    ),
  );
  return {
    line: () => container.querySelector<HTMLButtonElement>("[data-linked-ratings]"),
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

function linkFide(name: string, id: string) {
  getDefaultStore().set(playerRatingLinksAtom, [
    { playerName: name, ids: [{ system: "fide", id }] },
  ]);
}

test("a linked player's card shows the current FIDE ratings and opens the dialog", async () => {
  linkFide("Carlsen, Magnus", "1503014");
  fide.getFidePlayerById.mockResolvedValue({
    id: 1503014,
    name: "Carlsen, Magnus",
    standard: 2823,
    rapid: 2801,
    blitz: null,
  });
  const card = await renderCardFor("Carlsen, Magnus");
  try {
    await vi.waitFor(() =>
      expect(card.line()?.textContent).toBe("FIDE 2823 · Databases.FIDE.Rapid 2801"),
    );
    expect(fide.getFidePlayerById).toHaveBeenCalledExactlyOnceWith("1503014");
    expect(fide.dialog).toHaveBeenLastCalledWith(expect.objectContaining({ opened: false }));
    await act(async () => card.line()!.click());
    expect(fide.dialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ opened: true, name: "Carlsen, Magnus" }),
    );
  } finally {
    await card.cleanup();
  }
});

test("the ratings line stays while loading and after a failed lookup", async () => {
  linkFide("Player", "7");
  let reject!: (error: Error) => void;
  fide.getFidePlayerById.mockReturnValue(
    new Promise((_resolve, rejectLookup) => {
      reject = rejectLookup;
    }),
  );
  const card = await renderCardFor("Player");
  try {
    expect(card.line()?.textContent).toBe("FIDE 7");
    await act(async () => reject(new Error("offline")));
    await vi.waitFor(() =>
      expect(card.line()?.textContent).toBe("FIDE 7 · Databases.FIDE.Unavailable"),
    );
    await act(async () => card.line()!.click());
    expect(fide.dialog).toHaveBeenLastCalledWith(expect.objectContaining({ opened: true }));
  } finally {
    await card.cleanup();
  }
});

test("a linked player without FIDE ratings reads as not rated", async () => {
  linkFide("Player", "7");
  fide.getFidePlayerById.mockResolvedValue({ id: 7, name: "Player" });
  const card = await renderCardFor("Player");
  try {
    await vi.waitFor(() => expect(card.line()?.textContent).toBe("FIDE: Databases.FIDE.NotRated"));
  } finally {
    await card.cleanup();
  }
});

test("an unlinked player and the Stats card show no ratings line and send no lookup", async () => {
  linkFide("Stats", "7");
  for (const name of ["Unlinked Player", "Stats"]) {
    const card = await renderCardFor(name);
    try {
      expect(card.line()).toBeNull();
    } finally {
      await card.cleanup();
    }
  }
  expect(fide.getFidePlayerById).not.toHaveBeenCalled();
});
