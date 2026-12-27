import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createEmptyCard, formatDate } from "ts-fsrs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { buildFromTree } from "@/components/files/opening";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { Position } from "@/utils/practicePosition";
import { defaultTree } from "@/utils/treeReducer";
import { LogsModal, PositionsModal } from "./PracticeModals";

const mocks = vi.hoisted(() => ({ walks: 0, loadPracticeReviews: vi.fn() }));
vi.mock("@/utils/treeReducer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/treeReducer")>();
  return {
    ...actual,
    practiceCardNodes: (...args: Parameters<typeof actual.practiceCardNodes>) => {
      mocks.walks += 1;
      return actual.practiceCardNodes(...args);
    },
  };
});
vi.mock("@/state/practiceStorage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/practiceStorage")>()),
  loadPracticeReviews: mocks.loadPracticeReviews,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const VIEWPORT_HEIGHT = 600;
const ROW_HEIGHT = 150;

let host: HTMLDivElement;
let root: Root;
let tree: TreeStore;
let cards: Position[];

beforeEach(() => {
  // jsdom lays nothing out: the list and its rows get these heights.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.hasAttribute("data-positions-scroll") ? VIEWPORT_HEIGHT : ROW_HEIGHT;
    },
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  tree = createTreeStore(undefined, defaultTree());
  tree.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4"] });
  cards = buildFromTree(tree.getState().root, "white", []);
  mocks.loadPracticeReviews.mockResolvedValue({
    entries: cards.map((card, index) => ({
      id: `log-${index}`,
      entry: JSON.stringify({ fen: card.fen, rating: 3, review: new Date(0), due: new Date(0) }),
    })),
    nextCursor: null,
  });
  mocks.walks = 0;
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function render(children: React.ReactNode) {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <TreeStateContext.Provider value={tree}>{children}</TreeStateContext.Provider>
      </MantineProvider>,
    ),
  );
}

function positions(open: boolean, deckPositions = cards) {
  return (
    <PositionsModal
      open={open}
      setOpen={() => {}}
      repertoireColor="white"
      deck={{
        status: "ready",
        positions: deckPositions,
        revision: 1,
        generation: 0,
        unappliedReviews: 0,
        orphansAcknowledged: true,
      }}
    />
  );
}

function logs(open: boolean) {
  return (
    <LogsModal
      open={open}
      setOpen={() => {}}
      file="file-a"
      generation={0}
      epoch="epoch"
      repertoireColor="white"
    />
  );
}

const shownCards = () => document.querySelectorAll('[role="dialog"] .mantine-Card-root').length;
const edit = () => act(async () => tree.getState().setComment("An edit"));

test("the positions dialog walks the tree once for all its cards, and never while closed", async () => {
  expect(cards.length).toBeGreaterThan(2);
  await render(positions(false));
  await edit();
  expect(mocks.walks).toBe(0);
  await render(positions(true));
  expect(shownCards()).toBe(cards.length);
  expect(mocks.walks).toBe(1);
  await render(positions(false));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await edit();
  expect(mocks.walks).toBe(1);
});

test("the positions dialog dates a card from when it counts as due", async () => {
  const answered = new Date(2026, 11, 20, 18, 20);
  const card = {
    ...cards[0].card,
    reps: 1,
    scheduled_days: 1,
    last_review: answered,
    due: new Date(2026, 11, 21, 18, 20),
  };
  await render(positions(true, [{ ...cards[0], card }]));
  const text = document.querySelector('[role="dialog"]')!.textContent;
  expect(text).toContain(formatDate(new Date(2026, 11, 21, 4)));
  expect(text).not.toContain(formatDate(card.due));
});

test("the logs dialog walks the tree once for all its entries, and not after an edit once closed", async () => {
  await render(logs(true));
  await vi.waitFor(() => expect(shownCards()).toBe(cards.length));
  expect(mocks.walks).toBe(1);
  await render(logs(false));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  mocks.walks = 0;
  await edit();
  expect(mocks.walks).toBe(0);
});

test("of 3,000 cards only a window is drawn, and scrolling reaches the last one", async () => {
  // Each deck card stands at a position the tree holds; only their number matters here.
  const [first] = cards;
  const [board, side, castling, passant] = first.fen.split(" ");
  const many = Array.from({ length: 3_000 }, (_, move) => ({
    fen: [board, side, castling, passant, 0, move + 1].join(" "),
    answer: first.answer,
    // The last card alone is a reviewed one, so its badge tells it apart.
    card: { ...createEmptyCard(new Date(0)), reps: move === 2_999 ? 1 : 0 },
  }));
  await render(positions(true, many));
  expect(shownCards()).toBeGreaterThan(0);
  expect(shownCards()).toBeLessThan(40);
  const scroller = document.querySelector<HTMLElement>("[data-positions-scroll]")!;
  // Two cards to a row; one not yet measured counts with the list's own, higher guess.
  const height = Number.parseFloat((scroller.firstElementChild as HTMLElement).style.height);
  expect(height).toBeGreaterThanOrEqual((many.length / 2) * ROW_HEIGHT);
  const lastShown = () =>
    [...scroller.querySelectorAll(".mantine-Badge-root")].some(
      (badge) => badge.textContent === "Board.Practice.Due",
    );
  expect(lastShown()).toBe(false);
  await act(async () => {
    scroller.scrollTop = height - VIEWPORT_HEIGHT;
    scroller.dispatchEvent(new Event("scroll"));
  });
  expect(lastShown()).toBe(true);
  expect(shownCards()).toBeLessThan(40);
  expect(mocks.walks).toBe(1);
});
