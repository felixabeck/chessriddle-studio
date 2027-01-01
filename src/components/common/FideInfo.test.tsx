import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { installMatchMediaStub } from "@/tests/matchMedia";
import "./FideInfo";
import "swr";

const mocks = vi.hoisted(() => ({
  searchFidePlayers: vi.fn(),
  getFidePlayerById: vi.fn(),
  getFideRatingHistory: vi.fn(),
}));
const translation = vi.hoisted(() => ({ language: "en-US" }));

type FideInfoProps = {
  opened: boolean;
  setOpened: (opened: boolean) => void;
  name: string;
  gamesId?: string;
  game?: import("./FideInfo").FideGameTarget;
};

type FideInfoComponent = (props: FideInfoProps) => ReactNode;
type SwrConfigComponent = (typeof import("swr"))["SWRConfig"];
type SwrConfigValue = Parameters<SwrConfigComponent>[0]["value"];
type Links = typeof import("@/state/playerRatingLinks");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = MockResizeObserver;

// `react-i18next` and the FIDE requests are mocked statically for the whole file; only
// `mantine-flagpack` varies per case, so only it is registered dynamically (see
// `mockFideInfoDependencies`). `AppModal` is replaced by a plain dialog element: the real Mantine
// `Modal` portals out of the container and runs a Transition, and nothing here asserts modal chrome.
vi.mock("./AppModal", () => ({
  default: ({
    children,
    opened,
    title,
  }: {
    children?: ReactNode;
    opened: boolean;
    title?: ReactNode;
  }) =>
    opened ? (
      <div role="dialog">
        <div>{title}</div>
        {children}
      </div>
    ) : null,
}));

vi.mock("@/platform/native", () => ({ warn: vi.fn(), error: vi.fn() }));
// The chart is replaced by the series it receives, so a case can tell which kind is drawn.
vi.mock("@/components/home/ratingSystems/RatingHistoryChart", () => ({
  default: ({ points }: { points: { month: string; rating: number }[] }) => (
    <div data-chart-points={points.map((point) => `${point.month}:${point.rating}`).join(",")} />
  ),
}));
vi.mock("@/utils/lichess/fide", async () => {
  const actual =
    await vi.importActual<typeof import("@/utils/lichess/fide")>("@/utils/lichess/fide");
  return { ...actual, ...mocks };
});
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { year?: number }) =>
      key === "Databases.FIDE.Born" ? `Born ${options?.year}` : key,
    i18n: translation,
  }),
}));

// Exactly one mock action for `mantine-flagpack` is queued per case — never a second one from a
// hook. Vitest applies queued actions for one specifier in resolution order, so a second action
// queued before the next import can win at random (measured: 1 in 50 iterations).
function mockFideInfoDependencies({ rejectFlagpack }: { rejectFlagpack: boolean }) {
  if (rejectFlagpack) {
    vi.doMock("mantine-flagpack", () => {
      throw new Error("flag pack unavailable");
    });
  } else {
    vi.doUnmock("mantine-flagpack");
  }
}

async function importFideInfo({ rejectFlagpack = false } = {}) {
  vi.resetModules();
  mockFideInfoDependencies({ rejectFlagpack });
  const flagpack = await import("./flagpack");
  const loadFlagpack = vi.spyOn(flagpack, "loadFlagpack");
  const [{ default: FideInfo }, { SWRConfig }, links] = await Promise.all([
    import("./FideInfo"),
    import("swr"),
    import("@/state/playerRatingLinks"),
  ]);
  return { FideInfo, SWRConfig, loadFlagpack, links };
}

function player(name: string, id = 1) {
  return {
    id,
    name,
    title: "GM",
    federation: "NOR",
    year: 1990,
    standard: 1500,
    rapid: 1600,
    blitz: 1700,
  };
}

const EMPTY_HISTORY = { standard: [], rapid: [], blitz: [] };

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

beforeEach(() => {
  vi.clearAllMocks();
  translation.language = "en-US";
  // The links atom is backed by localStorage; every case starts without links.
  localStorage.clear();
  mocks.getFideRatingHistory.mockResolvedValue(EMPTY_HISTORY);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  store = createStore();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function linkPlayer(links: Links, name: string, id: string) {
  const change = links.withRatingId(store.get(links.playerRatingLinksAtom), name, "fide", id);
  if (!change.ok) throw new Error(change.reason);
  store.set(links.playerRatingLinksAtom, change.links);
}

async function renderFideInfo(
  FideInfo: FideInfoComponent,
  SWRConfig: SwrConfigComponent,
  props: FideInfoProps,
  swrValue: SwrConfigValue = { provider: () => new Map() },
) {
  await act(async () => {
    root.render(
      <Provider store={store}>
        <MantineProvider>
          <SWRConfig value={swrValue}>
            <FideInfo {...props} />
          </SWRConfig>
        </MantineProvider>
      </Provider>,
    );
  });
}

// Scoped to this test's own root, never to `document`: the mutation gate's dry run executes every
// test file in one process, and a document-wide query picked up another file's flags.
function modalText() {
  return container.querySelector('[role="dialog"]')?.textContent || "";
}

function button(label: string, scope: ParentNode = container) {
  return [...scope.querySelectorAll("button")].find((b) => b.textContent === label);
}

async function click(element: Element | undefined) {
  if (!element) throw new Error("element not found");
  await act(async () => (element as HTMLElement).click());
}

// Below the 5 s default test timeout on purpose, so a missing flag names the wrong count. The
// slowest real `mantine-flagpack` import measured on this tree was 206 ms.
const FLAG_WAIT_MS = 4_000;

// SWR's own error-retry interval in these cases, and a pause covering several of them.
const RETRY_INTERVAL_MS = 10;
const RETRY_WINDOW_MS = 200;

function chartPoints() {
  return container.querySelector("[data-chart-points]")?.getAttribute("data-chart-points");
}

function federationLine() {
  return container.querySelector("[data-player-federation]");
}

function flagSvgs() {
  return container.querySelectorAll('svg[viewBox="0 0 32 24"]');
}

test("a linked player opens by ID with the real federation flag, without a name search", async () => {
  const { FideInfo, SWRConfig, loadFlagpack, links } = await importFideInfo();
  linkPlayer(links, "Magnus", "1");
  mocks.getFidePlayerById.mockResolvedValue(player("Magnus"));

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened: vi.fn(), name: "Magnus" });

  await vi.waitFor(() => expect(flagSvgs()).toHaveLength(1), { timeout: FLAG_WAIT_MS });
  expect(loadFlagpack).toHaveBeenCalledOnce();
  expect(mocks.getFidePlayerById).toHaveBeenCalledExactlyOnceWith("1");
  expect(mocks.searchFidePlayers).not.toHaveBeenCalled();
  expect(modalText()).toContain("Magnus");
  expect(modalText()).toContain("1500");
});

test.each([
  { federation: "NOR", language: "de-DE", name: "Norwegen", flags: 1 },
  { federation: "MNE", language: "en-US", name: "Montenegro", flags: 1 },
  { federation: "SGP", language: "en-US", name: "Singapore", flags: 1 },
  // The flag pack has no flag for Malta; England and an unknown code are no regions to look up.
  { federation: "MLT", language: "en-US", name: "Malta", flags: 0 },
  { federation: "ENG", language: "en-US", name: "Databases.FIDE.Federation.England", flags: 0 },
  { federation: "XYZ", language: "en-US", name: "XYZ", flags: 0 },
])(
  "the card names $federation in $language as $name, with $flags flags",
  async ({ federation, language, name, flags }) => {
    translation.language = language;
    const { FideInfo, SWRConfig, loadFlagpack, links } = await importFideInfo();
    linkPlayer(links, "Test Player", "1");
    mocks.getFidePlayerById.mockResolvedValue({ ...player("Test Player"), federation });

    await renderFideInfo(FideInfo, SWRConfig, {
      opened: true,
      setOpened: vi.fn(),
      name: "Test Player",
    });

    await vi.waitFor(() => expect(federationLine()?.textContent).toBe(name), {
      timeout: FLAG_WAIT_MS,
    });
    await act(async () => {
      await loadFlagpack.mock.results[0].value;
    });
    await vi.waitFor(() => expect(flagSvgs()).toHaveLength(flags), { timeout: FLAG_WAIT_MS });
  },
);

test("a player under the FIDE flag has no country line", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Magnus", "1");
  linkPlayer(links, "Neutral", "2");
  mocks.getFidePlayerById.mockImplementation(async (id) =>
    id === "1" ? player("Magnus") : { ...player("Neutral", 2), federation: "FID" },
  );
  const swrValue = { provider: () => new Map() };
  const props = { opened: true, setOpened: vi.fn() };

  // The first card proves that the names have loaded before the second one is judged.
  await renderFideInfo(FideInfo, SWRConfig, { ...props, name: "Magnus" }, swrValue);
  await vi.waitFor(() => expect(federationLine()?.textContent).toBe("Norway"));
  await renderFideInfo(FideInfo, SWRConfig, { ...props, name: "Neutral" }, swrValue);
  await vi.waitFor(() => expect(modalText()).toContain("Neutral"));

  expect(modalText()).toContain("1500");
  expect(federationLine()).toBeNull();
});

test("the open-profile action is one link, not a button nested in a link", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Magnus", "1");
  mocks.getFidePlayerById.mockResolvedValue(player("Magnus"));

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened: vi.fn(), name: "Magnus" });

  const dialog = container.querySelector('[role="dialog"]')!;
  await vi.waitFor(() =>
    expect(dialog.querySelector('[aria-label="Databases.FIDE.OpenProfile"]')).not.toBeNull(),
  );
  const action = dialog.querySelector('[aria-label="Databases.FIDE.OpenProfile"]')!;
  expect(action.tagName).toBe("A");
  expect(action.getAttribute("href")).toBe("https://ratings.fide.com/profile/1");
  expect(action.getAttribute("target")).toBe("_blank");
  expect(action.querySelector("button, a")).toBeNull();
  expect(action.parentElement?.closest("a")).toBeNull();
});

test("the record the games name opens without a link: Change links another player, no Unlink", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  mocks.getFidePlayerById.mockImplementation(async (id) => player(`Record ${id}`, Number(id)));
  mocks.searchFidePlayers.mockResolvedValue([player("Magnus Other", 2)]);

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Magnus",
    gamesId: "1",
  });
  await vi.waitFor(() => expect(modalText()).toContain("Record 1"));
  expect(modalText()).toContain("Databases.FIDE.LinkedFor");
  expect(store.get(links.playerRatingLinksAtom)).toEqual([]);
  expect(button("Databases.FIDE.Unlink")).toBeUndefined();

  await click(button("Databases.FIDE.Change"));
  await vi.waitFor(() => expect(modalText()).toContain("Magnus Other"));
  await click(button("Common.Cancel"));
  await vi.waitFor(() => expect(modalText()).toContain("Record 1"));
  await click(button("Databases.FIDE.Change"));
  await vi.waitFor(() => expect(modalText()).toContain("Magnus Other"));
  await click(button("Databases.FIDE.ThisIsThePlayer"));
  await vi.waitFor(() => expect(modalText()).toContain("Record 2"));
  expect(links.linkedRatingId(store.get(links.playerRatingLinksAtom), "Magnus", "fide")).toBe("2");

  // Unlinking goes back to the record the games name.
  await click(button("Databases.FIDE.Unlink"));
  await vi.waitFor(() => expect(modalText()).toContain("Record 1"));
});

test("a pending linked record renders the loader and loading text, with Change and Unlink", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Pending Player", "7");
  let resolvePlayer!: (value: ReturnType<typeof player>) => void;
  mocks.getFidePlayerById.mockReturnValue(
    new Promise((resolve) => {
      resolvePlayer = resolve;
    }),
  );

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Pending Player",
  });

  expect(container.querySelector(".mantine-Loader-root")).not.toBeNull();
  expect(modalText()).toContain("Common.Loading");
  expect(button("Databases.FIDE.Change")).toBeDefined();
  expect(button("Databases.FIDE.Unlink")).toBeDefined();

  await act(async () => resolvePlayer(player("Pending Player", 7)));
  await vi.waitFor(() => expect(modalText()).not.toContain("Common.Loading"));
});

test("a failed linked record keeps Change, Unlink and Retry and hides the raw message", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Test Player", "7");
  const rawMessage = "C:\\secret\\path diag";
  mocks.getFidePlayerById.mockRejectedValue(new Error(rawMessage));

  await renderFideInfo(
    FideInfo,
    SWRConfig,
    { opened: true, setOpened: vi.fn(), name: "Test Player" },
    { provider: () => new Map(), errorRetryInterval: RETRY_INTERVAL_MS },
  );

  await vi.waitFor(() => expect(modalText()).toContain("Databases.FIDE.PlayerError"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, RETRY_WINDOW_MS));
  });
  expect(modalText()).not.toContain(rawMessage);
  expect(mocks.getFidePlayerById).toHaveBeenCalledOnce();
  expect(button("Databases.FIDE.Change")).toBeDefined();
  expect(button("Databases.FIDE.Unlink")).toBeDefined();

  mocks.getFidePlayerById.mockResolvedValue(player("Test Player", 7));
  await click(button("Common.Retry"));
  await vi.waitFor(() => expect(modalText()).toContain("1500"));
  expect(mocks.getFidePlayerById).toHaveBeenCalledTimes(2);
});

test("an unlinked name lists every candidate and stores nothing until a pick", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  mocks.searchFidePlayers.mockResolvedValue([
    player("Mueller, Ralf", 4606612),
    player("Mueller, Klaus", 4611578),
  ]);
  mocks.getFidePlayerById.mockResolvedValue(player("Mueller, Klaus", 4611578));

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Mueller, Klaus",
  });

  await vi.waitFor(() =>
    expect(container.querySelectorAll("[data-rating-candidate]")).toHaveLength(2),
  );
  expect(mocks.searchFidePlayers).toHaveBeenCalledExactlyOnceWith("Mueller, Klaus");
  expect(store.get(links.playerRatingLinksAtom)).toEqual([]);
  expect(mocks.getFidePlayerById).not.toHaveBeenCalled();

  const klaus = container.querySelector('[data-rating-candidate="4611578"]')!;
  await click(button("Databases.FIDE.ThisIsThePlayer", klaus));

  expect(store.get(links.playerRatingLinksAtom)).toEqual([
    { playerName: "Mueller, Klaus", ids: [{ system: "fide", id: "4611578" }] },
  ]);
  await vi.waitFor(() =>
    expect(mocks.getFidePlayerById).toHaveBeenCalledExactlyOnceWith("4611578"),
  );
  expect(mocks.searchFidePlayers).toHaveBeenCalledOnce();
});

test("the PGN placeholder name sends no search and offers nothing to link", async () => {
  const { FideInfo, SWRConfig } = await importFideInfo();

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened: vi.fn(), name: "?" });

  await vi.waitFor(() => expect(modalText()).toContain("Databases.FIDE.PlayerNotFound"));
  expect(mocks.searchFidePlayers).not.toHaveBeenCalled();
  expect(button("Databases.FIDE.ThisIsThePlayer")).toBeUndefined();
});

test("Change replaces the link and Unlink removes it", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Magnus", "1");
  mocks.getFidePlayerById.mockImplementation(async (id: string) => player("Magnus", Number(id)));
  mocks.searchFidePlayers.mockResolvedValue([player("Magnus", 1), player("Magnus", 2)]);

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened: vi.fn(), name: "Magnus" });
  await vi.waitFor(() => expect(button("Databases.FIDE.Change")).toBeDefined());

  await click(button("Databases.FIDE.Change"));
  await vi.waitFor(() =>
    expect(container.querySelectorAll("[data-rating-candidate]")).toHaveLength(2),
  );
  // The linked candidate offers no pick; the other one does.
  expect(
    button(
      "Databases.FIDE.ThisIsThePlayer",
      container.querySelector('[data-rating-candidate="1"]')!,
    ),
  ).toBeUndefined();
  await click(
    button(
      "Databases.FIDE.ThisIsThePlayer",
      container.querySelector('[data-rating-candidate="2"]')!,
    ),
  );
  expect(links.linkedRatingId(store.get(links.playerRatingLinksAtom), "Magnus", "fide")).toBe("2");
  await vi.waitFor(() => expect(mocks.getFidePlayerById).toHaveBeenCalledWith("2"));

  await click(button("Databases.FIDE.Unlink"));
  expect(store.get(links.playerRatingLinksAtom)).toEqual([]);
});

test("the history shows standard first and offers only kinds with ratings", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Magnus", "1");
  mocks.getFidePlayerById.mockResolvedValue(player("Magnus"));
  mocks.getFideRatingHistory.mockResolvedValue({
    standard: [{ month: "2001-04", rating: 2064 }],
    rapid: [],
    blitz: [{ month: "2010-01", rating: 2810 }],
  });

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened: vi.fn(), name: "Magnus" });

  await vi.waitFor(() =>
    expect(
      container.querySelector("[data-rating-history] .mantine-SegmentedControl-root"),
    ).not.toBeNull(),
  );
  const options = [
    ...container.querySelectorAll("[data-rating-history] .mantine-SegmentedControl-label"),
  ].map((label) => label.textContent);
  expect(options).toEqual(["Databases.FIDE.Standard", "Databases.FIDE.Blitz"]);
  const checked = container.querySelector<HTMLInputElement>(
    "[data-rating-history] .mantine-SegmentedControl-input:checked",
  );
  expect(checked?.value).toBe("standard");
  await vi.waitFor(() => expect(chartPoints()).toBe("2001-04:2064"));

  const blitz = container.querySelector<HTMLInputElement>(
    '[data-rating-history] .mantine-SegmentedControl-input[value="blitz"]',
  )!;
  await act(async () => blitz.click());
  await vi.waitFor(() => expect(chartPoints()).toBe("2010-01:2810"));
});

test("a history with one kind shows no switch and a history without ratings says so", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Magnus", "1");
  linkPlayer(links, "Newcomer", "5");
  mocks.getFidePlayerById.mockImplementation(async (id: string) =>
    player(id === "1" ? "Magnus" : "Newcomer", Number(id)),
  );
  mocks.getFideRatingHistory.mockImplementation(async (id: string) =>
    id === "1"
      ? { standard: [], rapid: [], blitz: [{ month: "2010-01", rating: 2810 }] }
      : EMPTY_HISTORY,
  );

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened: vi.fn(), name: "Magnus" });
  await vi.waitFor(() => expect(container.querySelector("[data-rating-history]")).not.toBeNull());
  await vi.waitFor(() => expect(modalText()).not.toContain("Common.Loading"));
  expect(
    container.querySelector("[data-rating-history] .mantine-SegmentedControl-root"),
  ).toBeNull();
  expect(modalText()).not.toContain("Databases.FIDE.HistoryEmpty");
  // The one kind with ratings is drawn, not an empty standard line.
  await vi.waitFor(() => expect(chartPoints()).toBe("2010-01:2810"));

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened: vi.fn(), name: "Newcomer" });
  await vi.waitFor(() => expect(modalText()).toContain("Databases.FIDE.HistoryEmpty"));
});

test("a failed history shows its own message, keeps the ratings and does not retry by itself", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Magnus", "1");
  mocks.getFidePlayerById.mockResolvedValue(player("Magnus"));
  mocks.getFideRatingHistory.mockRejectedValue(new Error("rejected"));

  await renderFideInfo(
    FideInfo,
    SWRConfig,
    { opened: true, setOpened: vi.fn(), name: "Magnus" },
    { provider: () => new Map(), errorRetryInterval: RETRY_INTERVAL_MS },
  );

  await vi.waitFor(() =>
    expect(container.querySelector("[data-rating-history-error]")).not.toBeNull(),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, RETRY_WINDOW_MS));
  });
  expect(modalText()).toContain("Databases.FIDE.HistoryError");
  expect(modalText()).toContain("1500");
  expect(mocks.getFideRatingHistory).toHaveBeenCalledOnce();

  mocks.getFideRatingHistory.mockResolvedValue({
    standard: [{ month: "2001-04", rating: 2064 }],
    rapid: [],
    blitz: [],
  });
  await click(button("Common.Retry", container.querySelector("[data-rating-history]")!));
  await vi.waitFor(() => expect(chartPoints()).toBe("2001-04:2064"));
  expect(mocks.getFideRatingHistory).toHaveBeenCalledTimes(2);
  expect(container.querySelector("[data-rating-history-error]")).toBeNull();
});

test("a failed search offers Retry and does not retry by itself", async () => {
  const { FideInfo, SWRConfig } = await importFideInfo();
  mocks.searchFidePlayers.mockRejectedValue(new Error("C:\\secret"));

  await renderFideInfo(
    FideInfo,
    SWRConfig,
    { opened: true, setOpened: vi.fn(), name: "Test Player" },
    { provider: () => new Map(), errorRetryInterval: RETRY_INTERVAL_MS },
  );

  await vi.waitFor(() => expect(modalText()).toContain("Databases.FIDE.SearchError"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, RETRY_WINDOW_MS));
  });
  expect(modalText()).not.toContain("C:\\secret");
  expect(mocks.searchFidePlayers).toHaveBeenCalledOnce();

  mocks.searchFidePlayers.mockResolvedValue([player("Test Player")]);
  await click(button("Common.Retry"));
  await vi.waitFor(() =>
    expect(container.querySelectorAll("[data-rating-candidate]")).toHaveLength(1),
  );
});

test("a rejected flag import is silent and does not retry", async () => {
  const { FideInfo, SWRConfig, loadFlagpack, links } = await importFideInfo({
    rejectFlagpack: true,
  });
  linkPlayer(links, "Test Player", "1");
  mocks.getFidePlayerById.mockResolvedValue(player("Test Player"));

  await renderFideInfo(
    FideInfo,
    SWRConfig,
    { opened: true, setOpened: vi.fn(), name: "Test Player" },
    { provider: () => new Map(), errorRetryInterval: RETRY_INTERVAL_MS },
  );
  await vi.waitFor(() => expect(loadFlagpack).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(modalText()).toContain("1700"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, RETRY_WINDOW_MS));
  });

  expect(loadFlagpack).toHaveBeenCalledOnce();
  expect(modalText()).toContain("GM");
  expect(federationLine()?.textContent).toBe("Norway");
  expect(modalText()).toContain("1500");
  expect(modalText()).toContain("1600");
  expect(modalText()).not.toMatch(/error/i);
  expect(flagSvgs()).toHaveLength(0);
});

test("a closed modal starts no lookup", async () => {
  const { FideInfo, SWRConfig, loadFlagpack, links } = await importFideInfo();
  linkPlayer(links, "Linked Player", "1");

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: false,
    setOpened: vi.fn(),
    name: "Closed Player",
  });
  await renderFideInfo(FideInfo, SWRConfig, {
    opened: false,
    setOpened: vi.fn(),
    name: "Linked Player",
  });

  expect(mocks.searchFidePlayers).not.toHaveBeenCalled();
  expect(mocks.getFidePlayerById).not.toHaveBeenCalled();
  expect(mocks.getFideRatingHistory).not.toHaveBeenCalled();
  expect(loadFlagpack).not.toHaveBeenCalled();
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});

test("a rating system without history shows no history section", async () => {
  vi.resetModules();
  vi.doUnmock("mantine-flagpack");
  const actual = await vi.importActual<typeof import("@/components/home/ratingSystems/fide")>(
    "@/components/home/ratingSystems/fide",
  );
  const { history: _history, ...withoutHistory } = actual.fideRatingSystem;
  vi.doMock("@/components/home/ratingSystems/fide", () => ({
    ...actual,
    fideRatingSystem: withoutHistory,
  }));
  try {
    const [{ default: FideInfo }, { SWRConfig }, links] = await Promise.all([
      import("./FideInfo"),
      import("swr"),
      import("@/state/playerRatingLinks"),
    ]);
    linkPlayer(links, "Magnus", "1");
    mocks.getFidePlayerById.mockResolvedValue(player("Magnus"));

    await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened: vi.fn(), name: "Magnus" });

    await vi.waitFor(() => expect(modalText()).toContain("1500"));
    expect(container.querySelector("[data-rating-history]")).toBeNull();
    expect(mocks.getFideRatingHistory).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock("@/components/home/ratingSystems/fide");
  }
});

test("the card line and the dialog share one record request", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  const [{ LinkedRatingsLine }, { fideRatingSystem }] = await Promise.all([
    import("@/components/home/ratingSystems/LinkedRatingsLine"),
    import("@/components/home/ratingSystems/fide"),
  ]);
  linkPlayer(links, "Magnus", "1");
  mocks.getFidePlayerById.mockResolvedValue(player("Magnus"));
  const swrValue = { provider: () => new Map() };

  async function renderBoth(opened: boolean) {
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MantineProvider>
            <SWRConfig value={swrValue}>
              <LinkedRatingsLine system={fideRatingSystem} playerName="Magnus" onOpen={vi.fn()} />
              <FideInfo opened={opened} setOpened={vi.fn()} name="Magnus" />
            </SWRConfig>
          </MantineProvider>
        </Provider>,
      );
    });
  }

  await renderBoth(false);
  await vi.waitFor(() => expect(container.textContent).toContain("FIDE 1500"));
  await renderBoth(true);
  await vi.waitFor(() => expect(modalText()).toContain("1700"));
  expect(mocks.getFidePlayerById).toHaveBeenCalledOnce();
});

// Game mode: the dialog chooses the FIDE player for one side of a game (scoresheet photo import).

const CARLSEN = player("Carlsen, Magnus", 1503014);
const MARCH_HISTORY = {
  standard: [
    { month: "2026-01", rating: 2833 },
    { month: "2026-03", rating: 2840 },
    { month: "2026-05", rating: 2851 },
  ],
  rapid: [],
  blitz: [],
};

function gameTarget(date = "2026.04.12") {
  return { facts: { date, timeControl: undefined, eventClasses: [] }, onUse: vi.fn() };
}

function searchField() {
  return container.querySelector<HTMLInputElement>("[data-fide-game-picker] input")!;
}

async function typeAndSearch(text: string, submit: "enter" | "button" = "enter") {
  const input = searchField();
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  if (submit === "button") {
    await click(button("Common.Search"));
    return;
  }
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

function useButton(id: number | string) {
  return container.querySelector<HTMLButtonElement>(`[data-use-for-game="${id}"]`) ?? undefined;
}

test("link mode keeps its pick action and has no search field", async () => {
  const { FideInfo, SWRConfig } = await importFideInfo();
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN]);

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened: vi.fn(), name: "Carlsen" });

  await vi.waitFor(() => expect(button("Databases.FIDE.ThisIsThePlayer")).toBeDefined());
  expect(container.querySelector("[data-fide-game-picker]")).toBeNull();
  expect(container.querySelector("input[type=text], input:not([type])")).toBeNull();
  expect(useButton(1503014)).toBeUndefined();
});

test("game mode searches the corrected name and hands over the FIDE name and the game's rating", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  mocks.searchFidePlayers.mockImplementation(async (query: string) =>
    query === "Carlsen" ? [CARLSEN] : [],
  );
  mocks.getFideRatingHistory.mockResolvedValue(MARCH_HISTORY);
  const setOpened = vi.fn();
  const game = gameTarget();

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened, name: "Carlsn", game });

  await vi.waitFor(() => expect(modalText()).toContain("Databases.FIDE.PlayerNotFound"));
  expect(mocks.searchFidePlayers).toHaveBeenCalledWith("Carlsn");
  expect(searchField().value).toBe("Carlsn");

  await typeAndSearch("Carlsen");
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  expect(mocks.searchFidePlayers).toHaveBeenLastCalledWith("Carlsen");
  expect(button("Databases.FIDE.ThisIsThePlayer")).toBeUndefined();

  await click(useButton(1503014));
  await vi.waitFor(() => expect(game.onUse).toHaveBeenCalledOnce());
  // The list of March is the latest one at or before the game's month (April).
  expect(game.onUse).toHaveBeenCalledWith({ name: "Carlsen, Magnus", rating: 2840 });
  expect(setOpened).toHaveBeenCalledWith(false);
  // The FIDE spelling is linked, not the misread name.
  const stored = store.get(links.playerRatingLinksAtom);
  expect(links.linkedRatingId(stored, "Carlsen, Magnus", "fide")).toBe("1503014");
  expect(links.linkedRatingId(stored, "Carlsn", "fide")).toBeUndefined();
});

test.each([
  ["rapid", ["rapid" as const], 2790],
  ["rapid or blitz", ["blitz" as const, "rapid" as const], null],
])(
  "without a time control a %s event decides the rating handed over",
  async (_case, eventClasses, rating) => {
    const { FideInfo, SWRConfig } = await importFideInfo();
    mocks.searchFidePlayers.mockResolvedValue([CARLSEN]);
    mocks.getFideRatingHistory.mockResolvedValue({
      ...MARCH_HISTORY,
      rapid: [{ month: "2026-01", rating: 2790 }],
      blitz: [{ month: "2026-01", rating: 2880 }],
    });
    const target = gameTarget();
    const game = { ...target, facts: { ...target.facts, eventClasses } };

    await renderFideInfo(FideInfo, SWRConfig, {
      opened: true,
      setOpened: vi.fn(),
      name: "Carlsen",
      game,
    });
    await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
    await click(useButton(1503014));

    await vi.waitFor(() =>
      expect(game.onUse).toHaveBeenCalledWith({ name: "Carlsen, Magnus", rating }),
    );
  },
);

test.each(["?", "--"])(
  "the placeholder %s is no name: no result line and no request",
  async (name) => {
    const { FideInfo, SWRConfig } = await importFideInfo();

    await renderFideInfo(FideInfo, SWRConfig, {
      opened: true,
      setOpened: vi.fn(),
      name,
      game: gameTarget(),
    });

    expect(searchField().value).toBe("");
    // Without a linked record there is nothing to go back to.
    expect(button("Common.Cancel")).toBeUndefined();
    // A name nobody has shows the result line in this same dialog; an empty field again shows none.
    expect(modalText()).not.toContain("Databases.FIDE.PlayerNotFound");
    expect(modalText()).not.toContain("Common.Loading");
    mocks.searchFidePlayers.mockResolvedValue([]);
    await typeAndSearch("Nobody");
    await vi.waitFor(() => expect(modalText()).toContain("Databases.FIDE.PlayerNotFound"));
    await typeAndSearch(` ${name} `);
    expect(modalText()).not.toContain("Databases.FIDE.PlayerNotFound");
    expect(modalText()).not.toContain("Common.Loading");
    await typeAndSearch("Nobody");
    await vi.waitFor(() => expect(modalText()).toContain("Databases.FIDE.PlayerNotFound"));
    await typeAndSearch("  ");
    expect(modalText()).not.toContain("Databases.FIDE.PlayerNotFound");
    expect(modalText()).not.toContain("Common.Loading");
    expect(mocks.searchFidePlayers).toHaveBeenCalledExactlyOnceWith("Nobody");
    expect(mocks.getFidePlayerById).not.toHaveBeenCalled();
  },
);

test("a typed FIDE ID shows that record and uses it for the game", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  mocks.getFidePlayerById.mockResolvedValue(CARLSEN);
  mocks.getFideRatingHistory.mockResolvedValue(MARCH_HISTORY);
  const game = gameTarget();

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "?",
    game,
  });
  // FIDE prints no leading zero; the record's own ID is the one to keep.
  await typeAndSearch("01503014");

  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  expect(mocks.getFidePlayerById).toHaveBeenCalledExactlyOnceWith("01503014");
  expect(mocks.searchFidePlayers).not.toHaveBeenCalled();
  expect(modalText()).toContain("Carlsen, Magnus");
  // Nothing is linked yet, and the search field is there to change the player.
  expect(modalText()).not.toContain("Databases.FIDE.LinkedFor");
  expect(button("Databases.FIDE.Change")).toBeUndefined();
  expect(button("Databases.FIDE.Unlink")).toBeUndefined();

  await click(useButton(1503014));
  await vi.waitFor(() =>
    expect(game.onUse).toHaveBeenCalledWith({ name: "Carlsen, Magnus", rating: 2840 }),
  );
  // The history on show is the one the choice uses.
  expect(mocks.getFideRatingHistory).toHaveBeenCalledExactlyOnceWith("1503014");
  const stored = store.get(links.playerRatingLinksAtom);
  expect(links.linkedRatingId(stored, "Carlsen, Magnus", "fide")).toBe("1503014");
});

test("an unknown FIDE ID shows the record's error with Retry, not a missing name", async () => {
  const { FideInfo, SWRConfig } = await importFideInfo();
  mocks.getFidePlayerById.mockRejectedValue(new Error("404"));

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "?",
    game: gameTarget(),
  });
  await typeAndSearch("999");

  await vi.waitFor(() => expect(modalText()).toContain("Databases.FIDE.PlayerError"));
  expect(modalText()).not.toContain("Databases.FIDE.PlayerNotFound");
  expect(mocks.searchFidePlayers).not.toHaveBeenCalled();

  mocks.getFidePlayerById.mockResolvedValue(player("Found, Later", 999));
  await click(button("Common.Retry"));
  await vi.waitFor(() => expect(useButton(999)).toBeDefined());
});

test.each([
  ["", 0],
  ["1500000", 1],
])(
  "after Change on a linked record, Cancel returns from the search for '%s'",
  async (query, records) => {
    const { FideInfo, SWRConfig, links } = await importFideInfo();
    linkPlayer(links, "Carlsen", "1503014");
    mocks.getFidePlayerById.mockImplementation(async (id: string) =>
      id === "1503014" ? CARLSEN : player("Carlsen, Henrik", Number(id)),
    );
    mocks.searchFidePlayers.mockResolvedValue([]);

    await renderFideInfo(FideInfo, SWRConfig, {
      opened: true,
      setOpened: vi.fn(),
      name: "Carlsen",
      game: gameTarget(),
    });
    await click(button("Databases.FIDE.Change"));
    await typeAndSearch(query);
    await vi.waitFor(() =>
      expect(container.querySelectorAll("[data-use-for-game]")).toHaveLength(records),
    );
    expect(modalText()).not.toContain("Databases.FIDE.PlayerNotFound");

    await click(button("Common.Cancel"));
    await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
    expect(container.querySelector("[data-fide-game-picker] input")).toBeNull();
  },
);

test("a failed search in game mode offers Retry for the submitted query", async () => {
  const { FideInfo, SWRConfig } = await importFideInfo();
  mocks.searchFidePlayers.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("offline"));
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN]);

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Carlsn",
    game: gameTarget(),
  });
  await vi.waitFor(() => expect(modalText()).toContain("Databases.FIDE.PlayerNotFound"));

  await typeAndSearch("Carlsen", "button");
  await vi.waitFor(() =>
    expect(container.querySelector("[data-rating-search-error]")).not.toBeNull(),
  );
  await click(button("Common.Retry"));
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  expect(mocks.searchFidePlayers).toHaveBeenLastCalledWith("Carlsen");
});

test("a refused link still hands the player over to the game", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  // The FIDE name already carries the most IDs one player may have, so no FIDE ID fits.
  const full = Array.from({ length: links.MAX_IDS_PER_PLAYER }, (_, i) => ({
    system: `other-${i}`,
    id: String(i),
  }));
  store.set(links.playerRatingLinksAtom, [{ playerName: "Carlsen, Magnus", ids: full }]);
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN]);
  mocks.getFideRatingHistory.mockResolvedValue(MARCH_HISTORY);
  const game = gameTarget();

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Carlsen",
    game,
  });
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  await click(useButton(1503014));

  await vi.waitFor(() =>
    expect(game.onUse).toHaveBeenCalledWith({ name: "Carlsen, Magnus", rating: 2840 }),
  );
  expect(store.get(links.playerRatingLinksAtom)).toEqual([
    { playerName: "Carlsen, Magnus", ids: full },
  ]);
});

test("a game before the first published list hands over no rating", async () => {
  const { FideInfo, SWRConfig } = await importFideInfo();
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN]);
  mocks.getFideRatingHistory.mockResolvedValue(MARCH_HISTORY);
  const game = gameTarget("2025.11.02");

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Carlsen",
    game,
  });
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  await click(useButton(1503014));

  await vi.waitFor(() =>
    expect(game.onUse).toHaveBeenCalledWith({ name: "Carlsen, Magnus", rating: null }),
  );
});

test("a failed history waits for Retry, which then hands over the rating", async () => {
  const { FideInfo, SWRConfig } = await importFideInfo();
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN]);
  mocks.getFideRatingHistory
    .mockRejectedValueOnce(new Error("C:\\secret diag"))
    .mockResolvedValueOnce(MARCH_HISTORY);
  const setOpened = vi.fn();
  const game = gameTarget();

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened, name: "Carlsen", game });
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  await click(useButton(1503014));

  await vi.waitFor(() =>
    expect(container.querySelector("[data-fide-game-history-error]")).not.toBeNull(),
  );
  expect(modalText()).toContain("Databases.FIDE.HistoryError");
  expect(modalText()).not.toContain("secret");
  expect(game.onUse).not.toHaveBeenCalled();
  expect(setOpened).not.toHaveBeenCalled();
  // The chosen row is no longer loading, so its action can be used again.
  expect(useButton(1503014)?.disabled).toBe(false);

  await click(button("Common.Retry", container.querySelector("[data-fide-game-history-error]")!));
  await vi.waitFor(() =>
    expect(game.onUse).toHaveBeenCalledWith({ name: "Carlsen, Magnus", rating: 2840 }),
  );
  expect(mocks.getFideRatingHistory).toHaveBeenCalledTimes(2);
  expect(setOpened).toHaveBeenCalledWith(false);
});

test("a retried history hides the earlier failure and shows the choice as loading", async () => {
  const { FideInfo, SWRConfig } = await importFideInfo();
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN, player("Carlsen, Henrik", 1500000)]);
  let resolveRetry!: (value: typeof MARCH_HISTORY) => void;
  mocks.getFideRatingHistory
    .mockRejectedValueOnce(new Error("offline"))
    .mockReturnValueOnce(new Promise((resolve) => (resolveRetry = resolve)));
  const game = gameTarget();

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Carlsen",
    game,
  });
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  await click(useButton(1503014));
  await vi.waitFor(() => expect(button("Databases.FIDE.UseWithoutRating")).toBeDefined());

  await click(button("Common.Retry", container.querySelector("[data-fide-game-history-error]")!));
  expect(container.querySelector("[data-fide-game-history-error]")).toBeNull();
  expect(useButton(1503014)?.hasAttribute("data-loading")).toBe(true);
  expect(useButton(1500000)?.disabled).toBe(true);

  await act(async () => resolveRetry(MARCH_HISTORY));
  await vi.waitFor(() =>
    expect(game.onUse).toHaveBeenCalledWith({ name: "Carlsen, Magnus", rating: 2840 }),
  );
});

test("Use without rating links the player, hands over no rating and closes", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN]);
  mocks.getFideRatingHistory.mockRejectedValue(new Error("offline"));
  const setOpened = vi.fn();
  const game = gameTarget();

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened, name: "Carlsen", game });
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  await click(useButton(1503014));
  await vi.waitFor(() => expect(button("Databases.FIDE.UseWithoutRating")).toBeDefined());

  await click(button("Databases.FIDE.UseWithoutRating"));
  expect(game.onUse).toHaveBeenCalledExactlyOnceWith({ name: "Carlsen, Magnus", rating: null });
  expect(setOpened).toHaveBeenCalledWith(false);
  expect(
    links.linkedRatingId(store.get(links.playerRatingLinksAtom), "Carlsen, Magnus", "fide"),
  ).toBe("1503014");
});

test("a history that failed earlier in the session is requested again when chosen", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Carlsen, Magnus", "1503014");
  mocks.getFidePlayerById.mockResolvedValue(CARLSEN);
  mocks.getFideRatingHistory
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(MARCH_HISTORY);
  const swrValue = { provider: () => new Map() };
  const props = { opened: true, setOpened: vi.fn(), name: "Carlsen, Magnus" };

  // The link-mode card fails its history, which stays cached as an error.
  await renderFideInfo(FideInfo, SWRConfig, props, swrValue);
  await vi.waitFor(() =>
    expect(container.querySelector("[data-rating-history]")?.textContent).toContain(
      "Databases.FIDE.HistoryError",
    ),
  );

  const game = gameTarget();
  await renderFideInfo(FideInfo, SWRConfig, { ...props, game }, swrValue);
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  await click(useButton(1503014));
  await vi.waitFor(() =>
    expect(game.onUse).toHaveBeenCalledWith({ name: "Carlsen, Magnus", rating: 2840 }),
  );
  expect(mocks.getFideRatingHistory).toHaveBeenCalledTimes(2);
});

test("closing the dialog or searching again while the history loads hands nothing over", async () => {
  const { FideInfo, SWRConfig } = await importFideInfo();
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN, player("Carlsen, Henrik", 1500000)]);
  const pending: ((value: typeof MARCH_HISTORY) => void)[] = [];
  mocks.getFideRatingHistory.mockImplementation(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  const game = gameTarget();
  const props = { opened: true, setOpened: vi.fn(), name: "Carlsen", game };

  // A new search drops the pending choice.
  await renderFideInfo(FideInfo, SWRConfig, props);
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  await click(useButton(1503014));
  expect(pending).toHaveLength(1);
  // While it loads, the chosen row shows it and the other rows wait.
  expect(useButton(1503014)?.hasAttribute("data-loading")).toBe(true);
  expect(useButton(1500000)?.disabled).toBe(true);
  await typeAndSearch("Carlsen, Magnus");
  await act(async () => pending[0](MARCH_HISTORY));
  expect(game.onUse).not.toHaveBeenCalled();

  // The parent closing the dialog drops it too. (Another player: the first one's history is now
  // cached and would be handed over at once.)
  await vi.waitFor(() => expect(useButton(1500000)).toBeDefined());
  await click(useButton(1500000));
  expect(pending).toHaveLength(2);
  await renderFideInfo(FideInfo, SWRConfig, { ...props, opened: false });
  await act(async () => pending[1](MARCH_HISTORY));
  expect(game.onUse).not.toHaveBeenCalled();
});

test("a linked name offers its record for the game only once the record has loaded", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Carlsen", "1503014");
  let resolvePlayer!: (value: typeof CARLSEN) => void;
  mocks.getFidePlayerById.mockReturnValue(new Promise((resolve) => (resolvePlayer = resolve)));
  mocks.getFideRatingHistory.mockResolvedValue(MARCH_HISTORY);
  const setOpened = vi.fn();
  const game = gameTarget();

  await renderFideInfo(FideInfo, SWRConfig, { opened: true, setOpened, name: "Carlsen", game });
  expect(modalText()).toContain("Common.Loading");
  expect(useButton(1503014)).toBeUndefined();

  await act(async () => resolvePlayer(CARLSEN));
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  expect(modalText()).toContain("Databases.FIDE.LinkedFor");
  await click(useButton(1503014));
  // The record's own spelling, not the name written in the game.
  await vi.waitFor(() =>
    expect(game.onUse).toHaveBeenCalledWith({ name: "Carlsen, Magnus", rating: 2840 }),
  );
  expect(setOpened).toHaveBeenCalledWith(false);
});

test("a linked record that failed to load offers nothing for the game", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Carlsen", "1503014");
  mocks.getFidePlayerById.mockRejectedValue(new Error("offline"));

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Carlsen",
    game: gameTarget(),
  });

  await vi.waitFor(() =>
    expect(container.querySelector("[data-rating-player-error]")).not.toBeNull(),
  );
  expect(useButton(1503014)).toBeUndefined();
  expect(button("Databases.FIDE.Change")).toBeDefined();
});

test("after Change, the already linked candidate can be used for the game too", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Carlsen", "1503014");
  mocks.getFidePlayerById.mockResolvedValue(CARLSEN);
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN, player("Carlsen, Henrik", 1500000)]);

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Carlsen",
    game: gameTarget(),
  });
  await vi.waitFor(() => expect(button("Databases.FIDE.Change")).toBeDefined());
  await click(button("Databases.FIDE.Change"));

  await vi.waitFor(() =>
    expect(container.querySelectorAll("[data-rating-candidate]")).toHaveLength(2),
  );
  expect(useButton(1503014)).toBeDefined();
  expect(useButton(1500000)).toBeDefined();
});

test("a late failure of a dropped choice shows no error", async () => {
  const { FideInfo, SWRConfig } = await importFideInfo();
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN]);
  let rejectHistory!: (error: Error) => void;
  mocks.getFideRatingHistory.mockReturnValueOnce(
    new Promise((_, reject) => (rejectHistory = reject)),
  );
  const game = gameTarget();

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Carlsen",
    game,
  });
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  await click(useButton(1503014));
  await typeAndSearch("Carlsen, Magnus");
  await act(async () => rejectHistory(new Error("offline")));

  expect(container.querySelector("[data-fide-game-history-error]")).toBeNull();
  expect(game.onUse).not.toHaveBeenCalled();
});

test("on a linked record, Change drops a loading choice; Cancel returns and Unlink removes the link", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Carlsen", "1503014");
  mocks.getFidePlayerById.mockResolvedValue(CARLSEN);
  mocks.searchFidePlayers.mockResolvedValue([CARLSEN, player("Carlsen, Henrik", 1500000)]);
  const pending: ((value: typeof MARCH_HISTORY) => void)[] = [];
  mocks.getFideRatingHistory.mockImplementation(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  const game = gameTarget();

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Carlsen",
    game,
  });
  await vi.waitFor(() => expect(useButton(1503014)).toBeDefined());
  await click(useButton(1503014));
  await click(button("Databases.FIDE.Change"));
  for (const resolve of pending) await act(async () => resolve(MARCH_HISTORY));
  expect(game.onUse).not.toHaveBeenCalled();

  // Cancel while a candidate's history loads drops that choice too. (Another player: the linked
  // one's history is cached by now and would be handed over at once.)
  await vi.waitFor(() => expect(useButton(1500000)).toBeDefined());
  const before = pending.length;
  await click(useButton(1500000));
  expect(pending.length).toBe(before + 1);
  await click(button("Common.Cancel"));
  await act(async () => pending[before](MARCH_HISTORY));
  expect(game.onUse).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(button("Databases.FIDE.Unlink")).toBeDefined());

  await click(button("Databases.FIDE.Unlink"));
  expect(store.get(links.playerRatingLinksAtom)).toEqual([]);
  await vi.waitFor(() => expect(searchField()).not.toBeNull());
  expect(game.onUse).not.toHaveBeenCalled();
});

test("a history the record already loaded is reused, not requested again", async () => {
  const { FideInfo, SWRConfig, links } = await importFideInfo();
  linkPlayer(links, "Carlsen", "1503014");
  mocks.getFidePlayerById.mockResolvedValue(CARLSEN);
  mocks.getFideRatingHistory.mockResolvedValue(MARCH_HISTORY);
  const game = gameTarget();

  await renderFideInfo(FideInfo, SWRConfig, {
    opened: true,
    setOpened: vi.fn(),
    name: "Carlsen",
    game,
  });
  // The record view shows the history, which loads it into the shared cache.
  await vi.waitFor(() => expect(chartPoints()).toBeTruthy());
  await click(useButton(1503014));

  await vi.waitFor(() =>
    expect(game.onUse).toHaveBeenCalledWith({ name: "Carlsen, Magnus", rating: 2840 }),
  );
  expect(mocks.getFideRatingHistory).toHaveBeenCalledOnce();
});
