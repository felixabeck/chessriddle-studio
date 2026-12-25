import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle, Player } from "@/bindings";
import { opponentLinksAtom } from "@/state/atoms";
import {
  defaultOpponentFilter,
  opponentDatabaseFilename,
  type OpponentLink,
} from "@/state/opponentLinks";
import { savedPreparationsAtom } from "@/state/preparationPreferences";
import {
  defaultPreparationSettings,
  type PreparationOwner,
  withStartedPreparation,
} from "@/state/savedPreparations";

const mocks = vi.hoisted(() => ({ listing: undefined as unknown, players: vi.fn() }));
vi.mock("@/hooks/useDatabaseList", async (original) => ({
  ...(await original<typeof import("@/hooks/useDatabaseList")>()),
  useDatabaseList: () => ({ data: mocks.listing, error: undefined }),
}));
vi.mock("./opponentLookup", async (original) => ({
  ...(await original<typeof import("./opponentLookup")>()),
  opponentPlayers: mocks.players,
}));

import { type OnlineGames, useOnlineGames } from "./useOnlineGames";
import { usePreparationSettings } from "./usePreparationSettings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "11111111-1111-4111-8111-111111111111";
const NAMESAKE_ID = "22222222-2222-4222-8222-222222222222";
const OWN_FILE = opponentDatabaseFilename(ID, "0a1b2c3d");
const NAMESAKE_FILE = opponentDatabaseFilename(NAMESAKE_ID, "0a1b2c3d");
const handle = (id: string): DatabaseHandle => ({ id: { id }, kind: "database" });
const row = (filename: string) => ({
  type: "success",
  file: handle(filename),
  filename,
  game_count: 5,
});
const account = (username: string) => ({ provider: "lichess", username }) as const;
const link = (overrides: Partial<OpponentLink>): OpponentLink => ({
  id: ID,
  playerName: "Müller, Thomas",
  accounts: [account("foo")],
  filter: defaultOpponentFilter(),
  database: OWN_FILE,
  ...overrides,
});
const player = (name: string): Player => ({ id: 1, name, elo: null, game_count: 5 });

let store: ReturnType<typeof createStore>;
let root: Root;
let online: OnlineGames | undefined;
let preparation: ReturnType<typeof usePreparationSettings>;

function Card({ name, file }: { name: string; file: string }) {
  online = useOnlineGames(player(name), handle(file));
  preparation = usePreparationSettings(player(name), handle(file), "white");
  return null;
}

async function show(name: string, file: string) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SWRConfig value={{ provider: () => new Map() }}>
          <Card name={name} file={file} />
        </SWRConfig>
      </Provider>,
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.listing = {
    databases: [row("mega.db3"), row(OWN_FILE), row(NAMESAKE_FILE)],
    folders: [],
    unread: [],
  };
  mocks.players.mockResolvedValue([{ id: 7, name: "foo" }]);
  store = createStore();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => act(async () => root.unmount()));

test("the opponent's own file is no second source of his games, although another link has his name", async () => {
  store.set(opponentLinksAtom, [
    link({}),
    link({ id: NAMESAKE_ID, playerName: "foo", database: NAMESAKE_FILE }),
  ]);

  await show("Müller, Thomas", "mega.db3");
  expect(online).toMatchObject({
    file: handle(OWN_FILE),
    lookup: { kind: "found", player: 7 },
  });

  await show("foo", OWN_FILE);
  expect(online).toBeUndefined();
});

test("a preparation saved under a removed account's name keeps its settings on the opponent's card", async () => {
  const save = (owner: PreparationOwner, minGames: 2 | 3) =>
    store.set(savedPreparationsAtom, (entries) =>
      withStartedPreparation(
        entries,
        { ...owner, ...defaultPreparationSettings({}, 30), minGames, positions: [] },
        Date.now(),
        crypto.randomUUID(),
      ),
    );
  const saved = {
    playerName: "foo",
    database: opponentDatabaseFilename(ID, "aaaaaaaa"),
    opponentColor: "white",
  } as const;
  store.set(opponentLinksAtom, [link({ playerName: "foo", accounts: [account("bar")] })]);
  save(saved, 3);

  await show("bar", OWN_FILE);
  expect(preparation.settings.minGames).toBe(3);
  expect(preparation.owner).toEqual({ ...saved, database: OWN_FILE });
  await act(async () => preparation.change({ minGames: 5 }));
  expect(store.get(savedPreparationsAtom)).toEqual([
    expect.objectContaining({ playerName: "foo", minGames: 5 }),
  ]);

  // Another player of that file has nothing of it, and an entry of the player's own name comes first.
  await act(async () => root.unmount());
  root = createRoot(document.createElement("div"));
  await show("rival", OWN_FILE);
  expect(preparation.owner?.playerName).toBe("rival");
  save({ ...saved, playerName: "bar" }, 2);
  await act(async () => root.unmount());
  root = createRoot(document.createElement("div"));
  await show("bar", OWN_FILE);
  expect(preparation.settings.minGames).toBe(2);
});
