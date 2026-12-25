import { MantineProvider } from "@mantine/core";
import { createStore, getDefaultStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, ErrorPayload } from "@/bindings";
import { opponentImportsAtom, opponentLinksAtom } from "@/state/atoms";
import { defaultOpponentFilter, type OpponentLink } from "@/state/opponentLinks";
import { commitPageTabsAtom } from "@/state/pageTabs";
import { databaseTabStore, resetDatabaseTabStoresForTests } from "@/state/store/database";
import { catalogueI18n } from "@/tests/catalogues";
import { installInlineComputedStyleStub } from "@/tests/computedStyle";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { chooseSelectOption } from "@/tests/select";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import type { OpponentImportResult } from "./opponentImport";

/** A run's ending as the tests give it; no copy was left behind unless a test says so. */
type Ending = OpponentImportResult extends infer Result
  ? Result extends { leftovers: number }
    ? Omit<Result, "leftovers"> & { leftovers?: number }
    : never
  : never;

const mocks = vi.hoisted(() => ({
  listing: undefined as unknown,
  listingError: undefined as unknown,
  run: vi.fn(),
  cancel: vi.fn(),
  removeGames: vi.fn(),
  unlink: vi.fn(),
  lookup: vi.fn(),
  players: vi.fn(),
  notify: vi.fn(),
  notifyError: vi.fn(),
  warn: vi.fn(),
  navigate: vi.fn(),
  pathname: "/databases/other-db",
  openOpponentCard: vi.fn(),
}));

const progressMock = await vi.hoisted(async () => {
  const { createProgressMock } = await import("@/tests/progressMock");
  return createProgressMock();
});
vi.mock("@/platform/errors", async (original) => ({
  ...(await original<typeof import("@/platform/errors")>()),
  warnSafely: mocks.warn,
}));

vi.mock("@/hooks/useDatabaseList", () => ({
  DATABASE_LIST_KEY: "databases",
  useDatabaseList: () => ({ data: mocks.listing, error: mocks.listingError }),
}));
vi.mock("@/hooks/useProgress", () => ({
  useProgress: (id: string | null | undefined) => progressMock.useProgress(id),
}));
vi.mock("./opponentImport", () => ({
  runOpponentImport: mocks.run,
  cancelOpponentImport: mocks.cancel,
  removeOpponentGames: mocks.removeGames,
  unlinkOpponent: mocks.unlink,
}));
vi.mock("./opponentLookup", async (original) => ({
  ...(await original<typeof import("./opponentLookup")>()),
  lookupOpponentAccount: mocks.lookup,
  opponentPlayers: mocks.players,
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useRouter: () => ({
    state: {
      location: {
        get pathname() {
          return mocks.pathname;
        },
      },
    },
  }),
}));
vi.mock("./openOpponentCard", () => ({
  openOpponentCard: mocks.openOpponentCard,
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/components/files/notifyError", async (original) => ({
  ...(await original<typeof import("@/components/files/notifyError")>()),
  notifyUnlessCancelled: mocks.notifyError,
}));

let translate: (key: string, options?: Record<string, unknown>) => string;
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => translate(key, options),
    i18n: { language: "en-US" },
  }),
}));

import OpponentAccounts, {
  OpponentAccountAdd,
  opponentGames,
  useOpponentAccounts,
} from "./OpponentAccounts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub({ matches: () => false });
installResizeObserverStub();
installInlineComputedStyleStub();
const restoreScrollIntoView = stubScrollIntoView();

const ID = "11111111-1111-4111-8111-111111111111";
const DATABASE = `opponent-${ID}-0a1b2c3d.db3`;
const NAME = "Carlsen, Magnus";
const lichess = { provider: "lichess", username: "DrNykterstein" } as const;
const chesscom = { provider: "chesscom", username: "MagnusCarlsen" } as const;
const file: DatabaseHandle = { id: { id: "opponent-db" }, kind: "database" };
/** The database a card is opened from unless a test says so. */
const otbFile: DatabaseHandle = { id: { id: "otb-db" }, kind: "database" };

function link(overrides: Partial<OpponentLink> = {}): OpponentLink {
  return {
    id: ID,
    playerName: NAME,
    accounts: [lichess],
    filter: defaultOpponentFilter(),
    ...overrides,
  };
}

function listed(type: "success" | "error", gameCount = 0) {
  return {
    databases: [
      type === "success"
        ? { type, file, filename: DATABASE, title: "online", game_count: gameCount }
        : { type, file, filename: DATABASE, error: "unreadable" },
      otbRow,
    ],
    folders: [],
    unread: [],
  };
}

const otbRow = { type: "success", file: otbFile, filename: "otb.db3", title: "OTB", game_count: 3 };

/** Both pieces as the player card places them: the header button and the strip under the name. */
function PlayerAccounts({
  playerName,
  cardFile,
}: {
  playerName: string;
  cardFile: DatabaseHandle;
}) {
  const accounts = useOpponentAccounts(playerName, cardFile);
  return (
    <>
      <div data-test-name-line>
        <OpponentAccountAdd accounts={accounts} />
      </div>
      <OpponentAccounts accounts={accounts} />
    </>
  );
}

let root: Root;
let container: HTMLDivElement;
let store: ReturnType<typeof createStore>;

async function render(playerName = NAME, cardFile = otbFile) {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={store}>
          <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <PlayerAccounts playerName={playerName} cardFile={cardFile} />
          </SWRConfig>
        </Provider>
      </MantineProvider>,
    ),
  );
}

function buttons(name: string) {
  return [...document.body.querySelectorAll("button")].filter(
    (candidate) =>
      candidate.textContent?.trim() === name || candidate.getAttribute("aria-label") === name,
  );
}

function button(name: string) {
  const [found] = buttons(name);
  if (!found) throw new Error(`no button named ${name}`);
  return found;
}

async function click(name: string) {
  await act(async () => button(name).click());
}

/** The confirming button of the open dialog; the strip has a button of the same name. */
async function confirm(name: string) {
  const inDialog = [...document.body.querySelectorAll('[role="dialog"] button')].find(
    (candidate) => candidate.textContent?.trim() === name,
  ) as HTMLButtonElement;
  await act(async () => inDialog.click());
}

function sinceInput() {
  const input = document.body.querySelector<HTMLInputElement>(
    "[data-opponent-details] input.mantine-Select-input",
  );
  if (!input) throw new Error("Since select is not rendered");
  return input;
}

function status() {
  return document.body.querySelector("[data-opponent-status]")!;
}

function storedLink() {
  return store.get(opponentLinksAtom).find((entry) => entry.id === ID);
}

function checkbox(label: string) {
  const found = [
    ...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
  ].find((input) => input.closest("label, div")?.parentElement?.textContent?.trim() === label);
  if (!found) throw new Error(`no checkbox named ${label}`);
  return found;
}

async function settle(result: Ending) {
  mocks.run.mockResolvedValueOnce({ leftovers: 0, ...result });
  await click("Download games");
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.listing = { databases: [otbRow], folders: [], unread: [] };
  mocks.listingError = undefined;
  progressMock.reset();
  mocks.pathname = "/databases/other-db";
  mocks.openOpponentCard.mockResolvedValue(true);
  mocks.players.mockResolvedValue([{ id: 1, name: "DrNykterstein" }]);
  mocks.removeGames.mockResolvedValue(0);
  mocks.unlink.mockResolvedValue(0);
  mocks.cancel.mockResolvedValue(undefined);
  const i18n = await catalogueI18n("en-US");
  translate = (key, options) => i18n.t(key, options);
  localStorage.clear();
  sessionStorage.clear();
  resetDatabaseTabStoresForTests();
  getDefaultStore().set(commitPageTabsAtom, () => ({ pages: [], databases: [] }), "failOpen");
  store = createStore();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  resetDatabaseTabStoresForTests();
  getDefaultStore().set(commitPageTabsAtom, () => ({ pages: [], databases: [] }), "failOpen");
});
afterAll(() => restoreScrollIntoView());

describe("opponentGames", () => {
  test("a link without a database has no games, whatever the listing says", () => {
    expect(opponentGames(undefined, undefined, undefined)).toEqual({ kind: "none" });
    expect(opponentGames(link(), listed("success", 5) as never, undefined)).toEqual({
      kind: "none",
    });
  });

  test("the listed database decides between games, unreadable and gone", () => {
    const withDatabase = link({ database: DATABASE });

    expect(opponentGames(withDatabase, listed("success", 5) as never, undefined)).toEqual({
      kind: "games",
      count: 5,
      file,
    });
    expect(opponentGames(withDatabase, listed("error") as never, undefined)).toEqual({
      kind: "unreadable",
    });
    expect(
      opponentGames(withDatabase, { databases: [], folders: [], unread: [] } as never, undefined),
    ).toEqual({
      kind: "none",
    });
  });

  test("without a listing the state is pending, or failed once the listing failed", () => {
    const withDatabase = link({ database: DATABASE });
    const cancelled: ErrorPayload = {
      tag: "backend-error",
      category: "cancellation",
      message: "Cancellation",
    };

    expect(opponentGames(withDatabase, undefined, undefined)).toEqual({ kind: "pending" });
    expect(opponentGames(withDatabase, undefined, cancelled)).toEqual({ kind: "pending" });
    expect(opponentGames(withDatabase, undefined, new Error("disk"))).toEqual({ kind: "failed" });
  });

  test("a listing that failed is a failure although an earlier answer is still cached", () => {
    const withDatabase = link({ database: DATABASE });
    const stale = listed("success", 5) as never;

    expect(opponentGames(withDatabase, stale, new Error("disk"))).toEqual({ kind: "failed" });
    expect(
      opponentGames(
        withDatabase,
        { databases: [], folders: [], unread: [] } as never,
        new Error("disk"),
      ),
    ).toEqual({
      kind: "failed",
    });
  });
});

describe("a player without online accounts", () => {
  test("offers one quiet button in the name line and no strip", async () => {
    await render();

    const add = document.body.querySelector<HTMLButtonElement>("[data-test-name-line] button")!;
    expect(add.textContent).toBe("Online account");
    expect(add.getAttribute("aria-label")).toBe("Add online account");
    expect(buttons("Add online account")).toEqual([add]);
    expect(document.body.textContent).not.toContain("Online accounts");
    expect(document.body.querySelector("[data-opponent-accounts]")).toBeNull();
    expect(document.body.querySelector("[data-opponent-status]")).toBeNull();
    expect(document.body.querySelector("[data-opponent-details]")).toBeNull();
  });

  test("the confirmed account creates the link under the player's name with the default filter", async () => {
    mocks.lookup.mockResolvedValue({
      kind: "found",
      profile: { ...lichess, closed: false },
    });
    await render();
    await click("Add online account");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const input = document.body.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    await act(async () => {
      setter.call(input, "drnykterstein");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Look up");
    await click("Link account");

    // The header button gives way to the strip, which opens on the new link's settings.
    expect(document.body.querySelector("[data-test-name-line] button")).toBeNull();
    expect(document.body.querySelector("[data-opponent-accounts]")).not.toBeNull();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    const [created] = store.get(opponentLinksAtom);
    expect(created).toMatchObject({
      playerName: NAME,
      accounts: [lichess],
      filter: { years: 3, timeControls: ["blitz", "rapid", "classical", "correspondence"] },
    });
    expect(created.database).toBeUndefined();
    // The new link opens on its settings: last three years, every time control but bullet.
    expect(sinceInput().value).toBe("3 years");
    expect(sinceInput().closest(".mantine-Select-root")).not.toBeNull();
    expect(document.body.querySelector("select")).toBeNull();
    expect(checkbox("Bullet").checked).toBe(false);
    for (const control of ["Blitz", "Rapid", "Classical", "Correspondence"]) {
      expect(checkbox(control).checked).toBe(true);
    }
    expect(status().textContent).toBe("No games downloaded");
  });

  test.each(["", "   ", "x".repeat(201)])(
    "a player whose name cannot carry a link is offered nothing (%j)",
    async (name) => {
      await render(name);

      expect(document.body.querySelector("[data-opponent-accounts]")).toBeNull();
      expect(buttons("Add online account")).toHaveLength(0);
    },
  );

  test("a link is found by the player's name in any case", async () => {
    store.set(opponentLinksAtom, [link()]);
    await render("  CARLSEN, magnus ");

    expect(document.body.textContent).toContain("DrNykterstein");
  });
});

describe("downloading", () => {
  beforeEach(() => store.set(opponentLinksAtom, [link()]));

  test("starts the import of this link under the player's name and reports the games", async () => {
    await render();
    await settle({ kind: "imported", games: 2, merged: true });

    expect(mocks.run).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ store }),
      ID,
      "Carlsen, Magnus (online)",
    );
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ color: "success", message: "Downloaded 2 online games." }),
    );
  });

  test("one downloaded game is reported in the singular, a leftover copy in a second message", async () => {
    await render();
    await settle({ kind: "imported", games: 1, merged: true, leftovers: 1 });

    expect(mocks.notify.mock.calls.map(([shown]) => shown.message)).toEqual([
      "Downloaded 1 online game.",
      "An older copy of the online games could not be deleted. You can delete it in the Library.",
    ]);
  });

  test.each([
    [{ kind: "noGames" }, "warning", "No game matches the period and time controls."],
    [
      { kind: "accountFailed", account: lichess, reason: "notFound" },
      "danger",
      "Lichess has no account named DrNykterstein.",
    ],
    [
      { kind: "accountFailed", account: chesscom, reason: "rateLimited" },
      "danger",
      "Chess.com is limiting requests. Try again in a minute.",
    ],
    [
      { kind: "accountFailed", account: lichess, reason: "signIn" },
      "danger",
      "Lichess rejected your sign-in. Sign in again on the Accounts page.",
    ],
    [
      { kind: "accountFailed", account: chesscom, reason: "tooMany" },
      "danger",
      "MagnusCarlsen has too many games on Chess.com for one download. Choose a shorter period or fewer time controls.",
    ],
    [
      { kind: "accountFailed", account: chesscom, reason: "other" },
      "danger",
      "The games of MagnusCarlsen on Chess.com could not be downloaded.",
    ],
  ] satisfies [Ending, string, string][])(
    "a run ending in %o says so",
    async (result, color, message) => {
      await render();
      await settle(result);

      expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ color, message }),
      );
    },
  );

  test("a cancelled run says nothing and an unexpected failure goes to the error notice", async () => {
    await render();
    await settle({ kind: "cancelled" });
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.notifyError).not.toHaveBeenCalled();

    const error = new Error("disk full");
    await settle({ kind: "failed", error });
    expect(mocks.notify).not.toHaveBeenCalled();
    // The database folder's own guidance applies to a failure of this flow.
    expect(mocks.notifyError).toHaveBeenCalledExactlyOnceWith("Error", error, "database");
  });

  test.each([
    [{ kind: "noGames" }, 2],
    [{ kind: "accountFailed", account: lichess, reason: "notFound" }, 2],
    [{ kind: "cancelled" }, 1],
    [{ kind: "failed", error: new Error("disk full") }, 1],
  ] satisfies [Ending, number][])(
    "a copy that could not be deleted is named although the run ended in %o",
    async (result, notices) => {
      await render();
      await settle({ ...result, leftovers: 1 });

      const shown = mocks.notify.mock.calls.map(([notice]) => notice);
      expect(shown).toHaveLength(notices);
      expect(shown.at(-1)).toMatchObject({
        color: "warning",
        message:
          "An older copy of the online games could not be deleted. You can delete it in the Library.",
      });
    },
  );

  test("a running import shows its progress and can be cancelled, and nothing else can change", async () => {
    store.set(opponentImportsAtom, new Map([[ID, "ticket-1"]]));
    await render();
    await click("Manage online accounts");

    expect(status().textContent).toBe("Downloading online games");
    expect(buttons("Download games")).toHaveLength(0);
    expect(document.body.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(button("Remove online games").disabled).toBe(true);
    expect(button("Unlink accounts").disabled).toBe(true);
    expect(button("Remove DrNykterstein").disabled).toBe(true);
    expect(button("Add online account").disabled).toBe(true);
    expect(sinceInput().disabled).toBe(true);
    expect(checkbox("Blitz").disabled).toBe(true);

    await click("Cancel");

    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith(store, ID);
  });

  test("a cancel request that fails is reported with the database folder's guidance", async () => {
    const failure = new Error("the database folder is gone");
    mocks.cancel.mockRejectedValue(failure);
    store.set(opponentImportsAtom, new Map([[ID, "ticket-1"]]));
    await render();
    await click("Cancel");

    await vi.waitFor(() =>
      expect(mocks.notifyError).toHaveBeenCalledExactlyOnceWith("Error", failure, "database"),
    );
  });

  test("before the import has its ticket there is nothing to cancel yet", async () => {
    store.set(opponentImportsAtom, new Map([[ID, null]]));
    await render();

    expect(button("Cancel").disabled).toBe(true);
    expect(document.body.querySelector('[role="progressbar"]')).toBeNull();
  });

  test("renders the live count line from the ticket and the final count on success", async () => {
    progressMock.setItem({
      id: "ticket-1",
      generation: 1n,
      progress: 40,
      finished: false,
      state: "running",
      count: 1234,
    });
    store.set(opponentImportsAtom, new Map([[ID, "ticket-1"]]));
    await render();

    expect(document.body.textContent).toContain("1,234 games loaded");
    const runningBar = document.body.querySelector<HTMLElement>('[role="progressbar"]')!;
    expect(runningBar.dataset.animated).toBe("true");

    await act(async () => {
      progressMock.setItem({
        id: "ticket-1",
        generation: 1n,
        progress: 100,
        finished: true,
        state: "succeeded",
        count: 1500,
      });
    });

    expect(document.body.textContent).toContain("1,500 games loaded");
    const doneBar = document.body.querySelector<HTMLElement>('[role="progressbar"]')!;
    expect(doneBar.getAttribute("aria-valuenow")).toBe("100");
    expect(doneBar.dataset.animated).toBeUndefined();
  });
});

describe("downloaded games", () => {
  beforeEach(() => store.set(opponentLinksAtom, [link({ database: DATABASE })]));

  test("shows how many there are and offers to update them", async () => {
    mocks.listing = listed("success", 1234);
    await render();

    expect(status().textContent).toBe("1234 online games");
    expect(status().getAttribute("role")).toBe("status");
    expect(buttons("Update games")).toHaveLength(1);
    expect(buttons("Download games")).toHaveLength(0);
  });

  test("one game is counted in the singular", async () => {
    mocks.listing = listed("success", 1);
    await render();

    expect(status().textContent).toBe("1 online game");
  });

  test("an unreadable database and a failed listing are shown as problems", async () => {
    mocks.listing = listed("error");
    await render();
    expect(status().textContent).toBe("The online games cannot be read");
    expect(status().getAttribute("role")).toBe("alert");

    mocks.listing = undefined;
    mocks.listingError = new Error("disk");
    await render();
    expect(status().textContent).toBe("The databases could not be listed");
    expect(status().getAttribute("role")).toBe("alert");
  });

  test("a database that is no longer listed reads as no games, and the link is left alone", async () => {
    await render();

    expect(status().textContent).toBe("No games downloaded");
    expect(storedLink()?.database).toBe(DATABASE);
    expect(mocks.players).not.toHaveBeenCalled();
  });

  test("usernames that stayed separate players are named, one merged player is not", async () => {
    store.set(opponentLinksAtom, [link({ database: DATABASE, accounts: [lichess, chesscom] })]);
    mocks.listing = listed("success", 10);
    // The lookup answers in the order of the link's accounts, so the board follows the first
    // linked account even though the second account's player has the lower id.
    mocks.players.mockResolvedValue([
      { id: 8, name: "DrNykterstein" },
      { id: 3, name: "MagnusCarlsen" },
    ]);
    await render();

    expect(mocks.players).toHaveBeenCalledWith(file, [lichess, chesscom]);
    expect(document.body.querySelector("[data-opponent-separate]")?.textContent).toBe(
      "The linked usernames played each other, so they stay separate players. The board shows the games of DrNykterstein.",
    );
  });

  test("a failed player lookup shows no note and is logged without its raw message", async () => {
    mocks.listing = listed("success", 10);
    mocks.players.mockRejectedValue(new Error("unable to open /home/someone/opponent.db3"));
    await render();

    await vi.waitFor(() => expect(mocks.warn).toHaveBeenCalledOnce());
    expect(mocks.warn.mock.calls[0][0]).toMatch(
      /^The players of an opponent's online games could not be read: /,
    );
    expect(mocks.warn.mock.calls[0][0]).not.toContain("/home/someone");
    expect(document.body.querySelector("[data-opponent-separate]")).toBeNull();
    expect(status().textContent).toBe("10 online games");
  });

  test("a player lookup that was cancelled is no failure and is not logged", async () => {
    mocks.listing = listed("success", 10);
    mocks.players.mockRejectedValue({
      tag: "backend-error",
      category: "cancellation",
      message: "Cancellation",
    } satisfies ErrorPayload);
    await render();

    await vi.waitFor(() => expect(mocks.players).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(mocks.warn).not.toHaveBeenCalled();
    expect(document.body.querySelector("[data-opponent-separate]")).toBeNull();
  });

  test("one merged player needs no note", async () => {
    mocks.listing = listed("success", 10);
    await render();

    expect(mocks.players).toHaveBeenCalledOnce();
    expect(document.body.querySelector("[data-opponent-separate]")).toBeNull();
  });
});

describe("managing a link", () => {
  beforeEach(() => {
    store.set(opponentLinksAtom, [link({ database: DATABASE, accounts: [lichess, chesscom] })]);
    mocks.listing = listed("success", 10);
  });

  test("the settings stay closed until asked for", async () => {
    await render();
    // The accounts are chips with an add action at the end; the name line offers nothing.
    const chips = [...document.body.querySelectorAll("[data-opponent-chip]")];
    expect(chips).toHaveLength(2);
    expect(chips[0].textContent).toContain("DrNykterstein");
    expect(chips[1].textContent).toContain("MagnusCarlsen");
    const add = button("Add online account");
    expect(add.closest("[data-opponent-accounts]")).not.toBeNull();
    expect(add.textContent).toBe("");
    expect(document.body.querySelector("[data-test-name-line] button")).toBeNull();
    expect(document.body.querySelector("[data-opponent-details]")).toBeNull();
    expect(buttons("Remove DrNykterstein")).toHaveLength(0);
    expect(button("Manage online accounts").getAttribute("aria-pressed")).toBe("false");

    await click("Manage online accounts");
    expect(document.body.querySelector("[data-opponent-details]")).not.toBeNull();
    expect(button("Manage online accounts").getAttribute("aria-pressed")).toBe("true");
  });

  test("period and time controls are stored on the link", async () => {
    await render();
    await click("Manage online accounts");
    expect(sinceInput().closest(".mantine-Select-root")).not.toBeNull();
    await act(async () => sinceInput().click());
    expect(
      [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent),
    ).toEqual(["1 year", "3 years", "5 years", "All games"]);
    await chooseSelectOption(sinceInput(), "all");
    expect(storedLink()?.filter.years).toBeNull();

    await act(async () => checkbox("Bullet").click());
    await act(async () => checkbox("Rapid").click());
    expect(storedLink()?.filter.timeControls).toEqual([
      "bullet",
      "blitz",
      "classical",
      "correspondence",
    ]);
    expect(storedLink()?.database).toBe(DATABASE);
  });

  test("re-clicking the selected Since period keeps it", async () => {
    await render();
    await click("Manage online accounts");
    expect(sinceInput().value).toBe("3 years");
    expect(storedLink()?.filter.years).toBe(3);

    await chooseSelectOption(sinceInput(), "3 years");

    expect(sinceInput().value).toBe("3 years");
    expect(storedLink()?.filter.years).toBe(3);
  });

  test("removing one of several accounts needs no confirmation", async () => {
    await render();
    await click("Manage online accounts");
    await click("Remove DrNykterstein");

    expect(storedLink()?.accounts).toEqual([chesscom]);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.unlink).not.toHaveBeenCalled();
  });

  test("accounts changed since the download are said to apply with the update", async () => {
    const notice = () => document.body.querySelector("[data-opponent-accounts-changed]");
    await render();
    await click("Manage online accounts");
    expect(notice()).toBeNull();
    mocks.players.mockClear();

    await click("Remove DrNykterstein");

    expect(storedLink()?.accounts).toEqual([chesscom]);
    expect(notice()?.textContent).toBe(
      "You changed the linked accounts. This takes effect with “Update games”.",
    );
    // The games are still those of both accounts, so their player is not asked for anew.
    expect(mocks.players).not.toHaveBeenCalled();
  });

  test("removing the last account asks to unlink instead", async () => {
    store.set(opponentLinksAtom, [link({ database: DATABASE })]);
    await render();
    await click("Manage online accounts");
    await click("Remove DrNykterstein");

    expect(storedLink()?.accounts).toEqual([lichess]);
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
      "The linked accounts of Carlsen, Magnus and their downloaded games are removed.",
    );
  });

  test("removing the online games asks first and names what stays", async () => {
    mocks.removeGames.mockResolvedValue(1);
    await render();
    await click("Manage online accounts");
    await click("Remove online games");

    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
      "The downloaded online games of Carlsen, Magnus are deleted. The linked accounts stay.",
    );
    expect(mocks.removeGames).not.toHaveBeenCalled();

    await confirm("Remove online games");

    expect(mocks.removeGames).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ store }),
      ID,
    );
    expect(mocks.unlink).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ color: "warning" }),
    );
  });

  test("games that could not be deleted keep the dialog open with the failure", async () => {
    mocks.removeGames.mockRejectedValue(new Error("locked at /private/path"));
    await render();
    await click("Manage online accounts");
    await click("Remove online games");
    await confirm("Remove online games");

    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(
      "The action could not be completed. Please try again.",
    );
    expect(dialog.textContent).not.toContain("/private/path");
    expect(storedLink()?.database).toBe(DATABASE);
  });

  test("unlinking asks first, and a failed deletion keeps the link", async () => {
    mocks.unlink.mockRejectedValueOnce(new Error("locked"));
    await render();
    await click("Manage online accounts");
    await click("Unlink accounts");
    expect(mocks.unlink).not.toHaveBeenCalled();

    await confirm("Unlink accounts");

    expect(mocks.unlink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ store }), ID);
    expect(document.body.querySelector('[role="dialog"] [role="alert"]')).not.toBeNull();
    expect(storedLink()?.accounts).toEqual([lichess, chesscom]);

    await confirm("Unlink accounts");

    expect(mocks.unlink).toHaveBeenCalledTimes(2);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  test("without downloaded games there is nothing to remove", async () => {
    store.set(opponentLinksAtom, [link()]);
    await render();
    await click("Manage online accounts");

    expect(button("Remove online games").disabled).toBe(true);
    expect(button("Unlink accounts").disabled).toBe(false);
  });

  test("the add action at the end of the chips opens the dialog", async () => {
    await render();
    await click("Add online account");
    expect(
      document.body.querySelector('[role="dialog"]')?.textContent?.includes("Add online account"),
    ).toBe(true);
  });

  test("a full link offers no further account", async () => {
    store.set(opponentLinksAtom, [
      link({
        accounts: Array.from({ length: 8 }, (_, index) => ({
          provider: "lichess" as const,
          username: `account${index}`,
        })),
      }),
    ]);
    await render();
    await click("Manage online accounts");

    expect(buttons("Add online account")).toHaveLength(0);
  });
});

async function addAccountViaDialog(username: string) {
  await click("Add online account");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  const input = document.body.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  await act(async () => {
    setter.call(input, username);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Look up");
  await click("Link account");
}

describe("taking over an online-only opponent", () => {
  const OTHER_ID = "22222222-2222-4222-8222-222222222222";
  const OTHER_DB = `opponent-${OTHER_ID}-12345678.db3`;

  beforeEach(() => {
    mocks.lookup.mockResolvedValue({
      kind: "found",
      profile: { ...lichess, closed: false },
    });
  });

  test("renames an online-only link when this player has no link, keeping accounts, filter and database", async () => {
    const customFilter = {
      years: 5 as const,
      timeControls: ["rapid" as const, "classical" as const],
    };
    store.set(opponentLinksAtom, [
      link({
        id: OTHER_ID,
        playerName: "drnykterstein",
        accounts: [lichess, chesscom],
        filter: customFilter,
        database: OTHER_DB,
      }),
    ]);
    await render();
    await addAccountViaDialog("drnykterstein");

    expect(store.get(opponentLinksAtom)).toEqual([
      {
        id: OTHER_ID,
        playerName: NAME,
        accounts: [lichess, chesscom],
        filter: customFilter,
        database: OTHER_DB,
      },
    ]);
  });

  test("takes over an online-only link through its second account, whose name differs", async () => {
    mocks.lookup.mockResolvedValue({
      kind: "found",
      profile: { ...chesscom, closed: false },
    });
    store.set(opponentLinksAtom, [
      link({
        id: OTHER_ID,
        playerName: "DrNykterstein",
        accounts: [lichess, chesscom],
        database: OTHER_DB,
      }),
    ]);
    await render();
    await addAccountViaDialog("MagnusCarlsen");

    expect(store.get(opponentLinksAtom)).toEqual([
      expect.objectContaining({
        id: OTHER_ID,
        playerName: NAME,
        accounts: [lichess, chesscom],
        database: OTHER_DB,
      }),
    ]);
  });

  test("does not take over a link that belongs to another database player", async () => {
    const otherLink = link({
      id: OTHER_ID,
      playerName: "Nakamura, Hikaru",
      accounts: [lichess],
      database: OTHER_DB,
    });
    store.set(opponentLinksAtom, [otherLink]);
    await render();
    await addAccountViaDialog("drnykterstein");

    const links = store.get(opponentLinksAtom);
    expect(links).toHaveLength(2);
    expect(links[0]).toEqual(otherLink);
    expect(links[1]).toMatchObject({
      playerName: NAME,
      accounts: [lichess],
    });
    expect(links[1].id).not.toBe(OTHER_ID);
    expect(links[1].database).toBeUndefined();
  });

  test("does not take over an online-only link when this player already has a link", async () => {
    const onlineOnly = link({
      id: OTHER_ID,
      playerName: "DrNykterstein",
      accounts: [lichess],
      database: OTHER_DB,
    });
    const ownLink = link({
      id: ID,
      playerName: NAME,
      accounts: [chesscom],
    });
    store.set(opponentLinksAtom, [onlineOnly, ownLink]);
    await render();
    await click("Manage online accounts");
    await addAccountViaDialog("drnykterstein");

    const links = store.get(opponentLinksAtom);
    expect(links).toHaveLength(2);
    expect(links.find((entry) => entry.id === OTHER_ID)).toEqual(onlineOnly);
    expect(links.find((entry) => entry.id === ID)?.accounts).toEqual([chesscom, lichess]);
  });
});

describe("a card in the file of an opponent's downloaded games", () => {
  beforeEach(() => {
    mocks.listing = listed("success", 10);
    mocks.lookup.mockResolvedValue({ kind: "found", profile: { ...chesscom, closed: false } });
  });

  test("the opponent, called like his account there, has his accounts, and a further one joins them", async () => {
    store.set(opponentLinksAtom, [link({ database: DATABASE })]);
    await render("drnykterstein", file);

    expect(document.body.querySelector("[data-test-name-line] button")).toBeNull();
    expect(buttons("Update games")).toHaveLength(1);

    await addAccountViaDialog("MagnusCarlsen");

    expect(store.get(opponentLinksAtom)).toEqual([
      link({ database: DATABASE, accounts: [lichess, chesscom], downloadedAccounts: [lichess] }),
    ]);
  });

  test("the same name in another database and another player in the file show no accounts", async () => {
    store.set(opponentLinksAtom, [link({ database: DATABASE })]);
    for (const [name, cardFile] of [
      ["DrNykterstein", otbFile],
      ["Rival", file],
    ] as const) {
      await render(name, cardFile);
      expect(document.body.querySelector("[data-opponent-accounts]")).toBeNull();
      expect(buttons("Add online account")).toHaveLength(1);
    }
  });

  test("while the file of the card is not known, no account is offered", async () => {
    store.set(opponentLinksAtom, [link({ database: DATABASE })]);
    mocks.listing = undefined;
    mocks.listingError = new Error("disk");
    await render("DrNykterstein", file);

    expect(buttons("Add online account")).toHaveLength(0);
    expect(document.body.querySelector("[data-opponent-accounts]")).toBeNull();
  });

  test("an account removed since is still the opponent's until the next download", async () => {
    store.set(opponentLinksAtom, [
      link({ database: DATABASE, accounts: [chesscom], downloadedAccounts: [lichess, chesscom] }),
    ]);
    await render("DrNykterstein", file);

    expect(document.body.querySelectorAll("[data-opponent-chip]")).toHaveLength(1);
  });

  test("an online-only link whose naming account was removed can still be taken over", async () => {
    store.set(opponentLinksAtom, [
      link({ playerName: "DrNykterstein", accounts: [lichess, chesscom], database: DATABASE }),
    ]);
    await render("DrNykterstein", file);
    await click("Manage online accounts");
    await click("Remove DrNykterstein");
    await render(NAME, otbFile);
    await addAccountViaDialog("MagnusCarlsen");

    expect(store.get(opponentLinksAtom)).toEqual([
      link({ database: DATABASE, accounts: [chesscom], downloadedAccounts: [lichess, chesscom] }),
    ]);
  });
});

/** Shows `database` in a database tab, as the route the card was opened from. */
const SHOWN_TAB = "8b0c8f0e-5f3a-4f0e-9d3e-222222222222";
function showDatabaseTab(database: import("@/utils/db").SuccessDatabaseInfo) {
  getDefaultStore().set(
    commitPageTabsAtom,
    () => ({ pages: [], databases: [{ id: SHOWN_TAB, database: database.file }] }),
    "failOpen",
  );
  databaseTabStore(SHOWN_TAB)!.getState().hydrateDatabase(database);
  mocks.pathname = `/database-tabs/${SHOWN_TAB}`;
}

describe("reopening after updating from the online-only card", () => {
  const ownDatabase = {
    type: "success" as const,
    file,
    filename: DATABASE,
    title: "DrNykterstein (online)",
    description: "",
    player_count: 1,
    event_count: 1,
    game_count: 10,
    storage_size: "1024",
    indexed: false,
  };
  const otherDatabase = {
    ...ownDatabase,
    file: otbFile,
    filename: "otb.db3",
    title: "OTB Games",
  };

  beforeEach(() => {
    store.set(opponentLinksAtom, [link({ playerName: "DrNykterstein", database: DATABASE })]);
    mocks.listing = listed("success", 10);
  });

  test("reopens the card on imported when viewing the link's own database and still on its route", async () => {
    showDatabaseTab(ownDatabase);
    let finish!: (value: OpponentImportResult) => void;
    mocks.run.mockReturnValueOnce(
      new Promise<OpponentImportResult>((resolve) => (finish = resolve)),
    );

    await render("DrNykterstein");
    await click("Update games");

    // The old database is deleted once the new one is in place: its tab follows the new one
    // and the card unmounts, so the decision to reopen must have been taken at the start.
    await act(async () => {
      databaseTabStore(SHOWN_TAB)!
        .getState()
        .retargetDatabase({ id: { id: "opponent-db-2" }, kind: "database" });
    });
    await act(async () => root.unmount());
    await act(async () => finish({ kind: "imported", games: 12, merged: true, leftovers: 0 }));

    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ color: "success", message: "Downloaded 12 online games." }),
    );
    expect(mocks.openOpponentCard).toHaveBeenCalledExactlyOnceWith(
      store,
      mocks.navigate,
      expect.any(Function),
      ID,
      { intoTab: SHOWN_TAB },
    );
  });

  test.each([
    { kind: "noGames" },
    { kind: "accountFailed", account: lichess, reason: "notFound" },
    { kind: "cancelled" },
    { kind: "failed", error: new Error("disk") },
  ] satisfies Ending[])("does not reopen on outcome %o", async (result) => {
    showDatabaseTab(ownDatabase);
    mocks.run.mockResolvedValueOnce({ leftovers: 0, ...result });

    await render("DrNykterstein");
    await click("Update games");

    expect(mocks.openOpponentCard).not.toHaveBeenCalled();
  });

  test("does not reopen on a database player's card (different database)", async () => {
    showDatabaseTab(otherDatabase);
    mocks.run.mockResolvedValueOnce({ kind: "imported", games: 12, merged: true, leftovers: 0 });

    await render("DrNykterstein");
    await click("Update games");

    expect(mocks.openOpponentCard).not.toHaveBeenCalled();
  });

  test("does not reopen after the user navigated to another route while updating", async () => {
    showDatabaseTab(ownDatabase);
    let finish!: (value: OpponentImportResult) => void;
    mocks.run.mockReturnValueOnce(
      new Promise<OpponentImportResult>((resolve) => (finish = resolve)),
    );

    await render("DrNykterstein");
    await click("Update games");

    mocks.pathname = "/library";
    await act(async () => finish({ kind: "imported", games: 12, merged: true, leftovers: 0 }));

    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ color: "success", message: "Downloaded 12 online games." }),
    );
    expect(mocks.openOpponentCard).not.toHaveBeenCalled();
  });
});
