import { MantineProvider } from "@mantine/core";
import { parseUci } from "chessops";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { catalogueI18n } from "@/tests/catalogues";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { TreeStateContext } from "../common/TreeStateContext";
import Clock from "./Clock";

vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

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

async function renderClock(
  store: TreeStore,
  color: "white" | "black" = "white",
  turn: "white" | "black" = color,
  onDoubleClick?: () => void,
) {
  const i18n = await catalogueI18n("en-US");
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test">
          <TreeStateContext.Provider value={store}>
            <Clock color={color} turn={turn} onDoubleClick={onDoubleClick} />
          </TreeStateContext.Provider>
        </MantineProvider>
      </I18nextProvider>,
    );
  });
  return host.querySelector<HTMLDivElement>(".mantine-Paper-root")!;
}

test("shows a hint from the resolved time control, including side-specific and unparseable fallback", async () => {
  const store = createTreeStore();
  store.getState().setHeaders({
    ...store.getState().headers,
    time_control: "5400+30",
    white_time_control: "600+5",
    black_time_control: "garbage",
  });

  const whitePaper = await renderClock(store, "white");
  expect(whitePaper.getAttribute("data-tooltip")).toBe("10 min + 5 s per move");
  expect(whitePaper.getAttribute("aria-description")).toBe("10 min + 5 s per move");

  const blackPaper = await renderClock(store, "black");
  expect(blackPaper.getAttribute("data-tooltip")).toBe("90 min + 30 s per move");
});

test("the hint names the base the clock counts from: seconds when the recorded clocks fit them", async () => {
  const store = createTreeStore();
  store.getState().setHeaders({ ...store.getState().headers, time_control: "60+5" });
  expect((await renderClock(store, "white")).getAttribute("data-tooltip")).toBe(
    "60 min + 5 s per move",
  );
  await act(async () => {
    store.getState().makeMove({ payload: parseUci("e2e4")! });
    store.getState().setClock(63);
  });
  expect((await renderClock(store, "white")).getAttribute("data-tooltip")).toBe(
    "1 min + 5 s per move",
  );
});

test("shows no hint when no time control resolves (node clocks only or unparseable tags)", async () => {
  const store = createTreeStore();
  await act(async () => {
    store.getState().makeMove({ payload: parseUci("e2e4")! });
    store.getState().setClock(5160);
  });

  const nodeOnlyPaper = await renderClock(store, "white");
  expect(nodeOnlyPaper.textContent).toBe("1:26:00");
  expect(nodeOnlyPaper.hasAttribute("data-tooltip")).toBe(false);

  await act(async () => {
    store.getState().setHeaders({
      ...store.getState().headers,
      time_control: "?",
      white_time_control: "garbage",
    });
  });

  expect(nodeOnlyPaper.hasAttribute("data-tooltip")).toBe(false);
});

test("inactive clock stays fully opaque, marks whose turn, and has no progressbar", async () => {
  const store = createTreeStore();
  await act(async () => {
    store.getState().makeMove({ payload: parseUci("e2e4")! });
    store.getState().setClock(5160);
  });

  const inactive = await renderClock(store, "white", "black");
  expect(inactive.style.opacity).toBe("");
  expect(inactive.hasAttribute("data-active")).toBe(false);
  expect(inactive.querySelector("[role='progressbar']")).toBeNull();

  const active = await renderClock(store, "white", "white");
  expect(active.style.opacity).toBe("");
  expect(active.hasAttribute("data-active")).toBe(true);
  expect(active.querySelector("[role='progressbar']")).toBeNull();
});

test("only a clock with a double-click action is marked editable and reports the double-click", async () => {
  const store = createTreeStore();
  await act(async () => {
    store.getState().makeMove({ payload: parseUci("e2e4")! });
    store.getState().setClock(5160);
  });

  expect((await renderClock(store)).hasAttribute("data-editable")).toBe(false);

  const onDoubleClick = vi.fn();
  const editable = await renderClock(store, "white", "white", onDoubleClick);
  expect(editable.hasAttribute("data-editable")).toBe(true);
  await act(async () => {
    editable.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(onDoubleClick).toHaveBeenCalledOnce();
});

test("the move time and the clock reserve the width of their widest everyday formats", async () => {
  const store = createTreeStore();
  const paper = await renderClock(store, "white");
  const slots = Array.from(host.querySelectorAll<HTMLElement>("[data-sizer-a]"));
  const sizers = slots.map((slot) => [slot.dataset.sizerA, slot.dataset.sizerB]);
  // Move time first (tenths, minutes), then the clock pill (tenths under a minute, hours).
  expect(sizers).toEqual([
    ["9.9 s", "59:59"],
    ["00:59.9", "9:59:59"],
  ]);
  expect(paper.contains(slots[1])).toBe(true);
  // The sizers are attributes drawn by CSS, never text a reader or a test would see.
  expect(host.textContent).not.toContain("59:59");
});

test("marks a carried-forward clock as estimated and says so in the tooltip", async () => {
  const store = createTreeStore();
  await act(async () => {
    store.getState().setHeaders({ ...store.getState().headers, time_control: "5400+30" });
    store.getState().makeMove({ payload: parseUci("e2e4")! });
    store.getState().setClock(5100);
    store.getState().makeMove({ payload: parseUci("e7e5")! });
    store.getState().makeMove({ payload: parseUci("g1f3")! });
    store.getState().makeMove({ payload: parseUci("b8c6")! });
    store.getState().setClock(5000);
    store.getState().goToPrevious();
  });

  // White's second move has no time: 1:25:00 from move 1 is carried forward.
  const white = await renderClock(store, "white", "black");
  expect(white.textContent).toBe("1:25:00");
  expect(white.hasAttribute("data-estimated")).toBe(true);
  expect(white.getAttribute("data-tooltip")).toBe(
    "Estimated: no time recorded for this move\n90 min + 30 s per move",
  );
  // Black's untimed e5 lies before its first written time (Nc6): the start plus 30 s, marked.
  // No time spent beside either.
  const black = await renderClock(store, "black", "black");
  expect(black.textContent).toBe("1:30:30");
  expect(black.hasAttribute("data-estimated")).toBe(true);
  expect(host.querySelector("[aria-label^='Time spent']")).toBeNull();

  // A recorded reading is not marked.
  await act(async () => store.getState().setClock(5000));
  const recorded = await renderClock(store, "white", "black");
  expect(recorded.textContent).toBe("1:23:20");
  expect(recorded.hasAttribute("data-estimated")).toBe(false);
  expect(recorded.getAttribute("data-tooltip")).toBe("90 min + 30 s per move");
});

test("on a move played beside a repertoire in Read each side shows its own clock (row 75)", async () => {
  const store = createTreeStore();
  await act(async () => {
    store.getState().makeMove({ payload: parseUci("e2e4")! });
    store.getState().setClock(5160);
    store.getState().makeMove({ payload: parseUci("e7e5")! });
    store.getState().setClock(5100);
    store.getState().save();
    store.getState().setEditMode("read");
    // 2. Qh5 is not in the repertoire: played beside it, Black to move.
    store.getState().makeMove({ payload: "Qh5" });
  });
  expect(store.getState().readLine?.ply).toBe(1);
  // Black's clock is the one 1... e5 recorded, not White's from 1. e4.
  const black = await renderClock(store, "black", "black");
  expect(black.textContent).toContain("1:25:00");
  expect(black.textContent).not.toContain("1:26:00");
});
