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

type FideInfoProps = {
  opened: boolean;
  setOpened: (opened: boolean) => void;
  name: string;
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
