import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { showCoordinatesAtom } from "@/state/atoms";
import {
  CHOICE_REARM_MS,
  coordinatesSessions,
  coordinatesSettingsAtom,
} from "@/state/coordinatesTraining";
import { accessibleText } from "@/tests/accessibleText";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { clickAndFocus } from "@/tests/pointer";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { installBoardFocusReturn } from "@/utils/boardFocus";
import CoordinatesTraining from "./CoordinatesTraining";

const mocks = vi.hoisted(() => ({
  chessriddleAccount: vi.fn(),
  chessriddleCoordinatesSubmit: vi.fn(),
  coachPracticeSessionAppend: vi.fn(),
  coachPracticeSessionEnd: vi.fn(),
  chessground: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({ tauri: mocks }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));
// The painted board: 400 pixels wide inside a box that is a little larger.
vi.mock("@/chessground/Chessground", () => ({
  Chessground: (props: Record<string, unknown>) => {
    mocks.chessground(props);
    return createElement("cg-board", {
      ref: (node: HTMLElement | null) => {
        if (node)
          node.getBoundingClientRect = () =>
            ({ left: 10, top: 20, width: 400, height: 400 }) as DOMRect;
      },
    });
  },
}));

const TAB = "coordinates-tab";
let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  installMatchMediaStub();
  installResizeObserverStub();
  localStorage.clear();
  mocks.chessriddleAccount.mockResolvedValue({ status: "disconnected" });
  mocks.coachPracticeSessionAppend.mockResolvedValue({ stored: 1, cut: false, lastNumber: 1 });
  mocks.coachPracticeSessionEnd.mockResolvedValue(true);
  store = createStore();
  host = document.body.appendChild(document.createElement("div"));
  for (const id of ["left", "topRight"])
    document.body.appendChild(Object.assign(document.createElement("div"), { id }));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  coordinatesSessions.remove(TAB);
  document.body.replaceChildren();
});

const render = () =>
  act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider>
          <CoordinatesTraining id={TAB} />
        </MantineProvider>
      </Provider>,
    ),
  );
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((node) => node.textContent === label)!;
const click = (node: HTMLElement) => act(async () => node.click());
const round = () => coordinatesSessions.get(TAB)!.round!;
const board = () => mocks.chessground.mock.calls.at(-1)![0];

/** Presses the pointer in the middle of `square`, seen from White's side. */
const press = (square: string, pointerButton = 0) =>
  act(async () => {
    const x = 10 + (square.charCodeAt(0) - 97 + 0.5) * 50;
    const y = 20 + (8 - Number(square[1]) + 0.5) * 50;
    $("[data-coordinates-board]")!.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: pointerButton,
        clientX: x,
        clientY: y,
      }),
    );
  });

test("the title and the choices show the website's icons, the sides their king", async () => {
  await render();
  const icon = (node: Element) => {
    const hidden = node.querySelector('[aria-hidden="true"]')!;
    return hidden.textContent || hidden.firstElementChild!.className;
  };
  const labels = [
    $("[data-coordinates-panel] h3")!,
    ...document.querySelectorAll("[data-coordinates-settings] .mantine-SegmentedControl-label"),
  ];
  expect(labels.map((label) => [icon(label), accessibleText(label)])).toEqual([
    ["📍", "Coordinates.Title"],
    ["👆", "Coordinates.Find"],
    ["📝", "Coordinates.Name"],
    ["⏱️", "Coordinates.Timed"],
    ["♾️", "Coordinates.Unlimited"],
    ["white king", "Endgames.White"],
    ["black king", "Endgames.Black"],
  ]);
});

test("Find: the name stands over the board, a click scores and the choices wait", async () => {
  await render();
  expect($("[data-coordinates-target]")).toBeNull();
  await click($("[data-coordinates-start]")!);
  const target = round().target;
  expect($("[data-coordinates-target]")!.textContent).toBe(target);
  expect(
    [...document.querySelectorAll<HTMLInputElement>("[data-coordinates-settings] input")].every(
      (input) => input.disabled,
    ),
  ).toBe(true);
  // Another button than the first is no answer.
  await press(target, 2);
  expect(round().score).toBe(0);
  await press(target);
  expect($("[data-coordinates-score]")!.textContent).toBe("1");
  expect(board().highlight.custom.get(target)).toBe("coordinate-right");
  expect($('[role="status"]')!.textContent).toBe("Coordinates.Right");
  const wrong = round().target === "a1" ? "b1" : "a1";
  await press(wrong);
  expect($('[role="status"]')!.textContent).toBe("Coordinates.Wrong");
  await press(wrong);
  expect(board().highlight.custom.get(round().target)).toBe("coordinate-solution");
  expect($('[role="status"]')!.textContent).toContain(`"square":"${round().target}"`);
  await click(button("Coordinates.Abort"));
  expect($("[data-coordinates-panel]")!.dataset.coordinatesPhase).toBe("idle");
});

test("Name: the square is marked, the first name takes the focus and a round can be stopped", async () => {
  store.set(coordinatesSettingsAtom, {
    mode: "nameSquare",
    side: "black",
    timed: false,
    showCoordinates: false,
    showPieces: false,
  });
  await render();
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }),
    );
  });
  const choices = [...document.querySelectorAll<HTMLButtonElement>("[data-coordinates-choice]")];
  expect(choices).toHaveLength(6);
  expect(document.activeElement).toBe(choices[0]);
  expect(board()).toMatchObject({ orientation: "black", coordinates: false, viewOnly: true });
  expect(board().highlight.custom.get(round().target)).toBe("coordinate-asked");
  expect($("[data-coordinates-target]")).toBeNull();
  // The names take an answer only a moment after they appeared.
  await act(async () => new Promise((resolve) => setTimeout(resolve, CHOICE_REARM_MS + 10)));
  await click($(`[data-coordinates-choice="${round().target}"]`)!);
  expect($("[data-coordinates-score]")!.textContent).toBe("1");
  await click(button("Common.Stop"));
  expect($("[data-coordinates-final-score]")!.textContent).toBe("1");
  expect($("[data-coordinates-result]")!.textContent).toContain("Coordinates.YourScore");
  expect(button("Coordinates.TrainAgain")).toBeDefined();
  expect(mocks.coachPracticeSessionAppend).toHaveBeenCalledOnce();
  expect(mocks.chessriddleCoordinatesSubmit).not.toHaveBeenCalled();
});

test("the trainer's switch decides the coordinates, and no setting names every square", async () => {
  store.set(showCoordinatesAtom, "all");
  await render();
  expect(board()).toMatchObject({ coordinates: true, coordinatesOnSquares: false });
  await act(async () => store.set(showCoordinatesAtom, "no"));
  expect(board()).toMatchObject({ coordinates: true });
  await act(async () => store.set(showCoordinatesAtom, "outside"));
  expect(board()).toMatchObject({ coordinates: false });
  expect($("[data-outside-files]")).not.toBeNull();
  await act(async () =>
    store.set(coordinatesSettingsAtom, (old) => ({ ...old, showCoordinates: false })),
  );
  expect($("[data-outside-files]")).toBeNull();
});

test("without an account the panel offers to connect one; with one it shows the best score", async () => {
  await render();
  expect($('a[href="/accounts"]')).not.toBeNull();
  expect($("[data-coordinates-best]")).toBeNull();
  mocks.chessriddleAccount.mockResolvedValue({
    status: "connected",
    account: {
      handle: "one",
      user_id: "user-one",
      best_find_square_score: 21,
      best_name_square_score: null,
    },
  });
  await act(async () => coordinatesSessions.refresh(TAB));
  expect($('a[href="/accounts"]')).toBeNull();
  expect($("[data-coordinates-best]")!.textContent).toContain('"score":21');
});

test("rounds of an account that is no longer connected say so and are not sent", async () => {
  vi.useFakeTimers();
  try {
    const connected = (userId: string) => ({
      status: "connected",
      account: { handle: userId, user_id: userId },
    });
    mocks.chessriddleAccount.mockResolvedValue(connected("user-one"));
    mocks.chessriddleCoordinatesSubmit.mockRejectedValueOnce("network");
    await render();
    await click($("[data-coordinates-start]")!);
    await press(round().target);
    await act(async () => vi.advanceTimersByTimeAsync(31_000));
    const unsaved = () => $("[data-coordinates-unsaved]")!;
    expect(unsaved().textContent).toContain("Training.Error.Network");
    mocks.chessriddleAccount.mockResolvedValue(connected("user-two"));
    await click(unsaved().querySelector("button")!);
    expect(unsaved().textContent).toContain("Coordinates.OwnerNotConnected");
    expect(mocks.chessriddleCoordinatesSubmit).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("Find from Black's side reads the click from Black's side", async () => {
  store.set(coordinatesSettingsAtom, (old) => ({ ...old, side: "black" }));
  await render();
  await click($("[data-coordinates-start]")!);
  const target = round().target;
  // The square stands where its mirror image stands for White.
  const mirrored = `${"hgfedcba"["abcdefgh".indexOf(target[0]!)]}${9 - Number(target[1])}`;
  await press(mirrored);
  expect(round()).toMatchObject({ score: 1, mistakes: 0 });
});

test("Name: a wrong answer shows the right one, and no name takes a click until the next square", async () => {
  store.set(coordinatesSettingsAtom, (old) => ({ ...old, mode: "nameSquare", timed: false }));
  await render();
  await click($("[data-coordinates-start]")!);
  await act(async () => new Promise((resolve) => setTimeout(resolve, CHOICE_REARM_MS + 10)));
  const wrong = round().choices.find((choice) => choice !== round().target)!;
  await click($(`[data-coordinates-choice="${wrong}"]`)!);
  const choices = [...document.querySelectorAll<HTMLElement>("[data-coordinates-choice]")];
  expect(choices.every((choice) => choice.getAttribute("aria-disabled") === "true")).toBe(true);
  const filled = choices.filter((choice) => choice.dataset.variant === "filled");
  expect(filled.map((choice) => choice.textContent).sort()).toEqual([round().target, wrong].sort());
});

test.each([
  ["after a click on a choice", () => vi.runOnlyPendingTimers()],
  ["when it comes before the focus check of the click", () => {}],
])("Enter starts a round %s", async (_, beforeEnter) => {
  vi.useFakeTimers();
  // The shown tab's panel holds the board.
  $("#left")!.parentElement!.replaceChild(
    Object.assign(document.createElement("div"), { id: "board-tab-panel-tab" }),
    $("#left")!,
  );
  $("#board-tab-panel-tab")!.append(Object.assign(document.createElement("div"), { id: "left" }));
  const uninstall = installBoardFocusReturn();
  try {
    await render();
    const black = $<HTMLInputElement>('[data-coordinates-settings] input[value="black"]')!;
    await clickAndFocus(black, beforeEnter);
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }),
      );
    });
    expect(round().config.side).toBe("black");
  } finally {
    uninstall();
    vi.useRealTimers();
  }
});

test("Enter belongs to a focused link or button, and leaving the tab throws a timed round away", async () => {
  await render();
  const link = $('a[href="/accounts"]')!;
  link.focus();
  const enter = new KeyboardEvent("keydown", {
    key: "Enter",
    code: "Enter",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => link.dispatchEvent(enter));
  expect(enter.defaultPrevented).toBe(false);
  expect(coordinatesSessions.get(TAB)!.round).toBeNull();
  await click($("[data-coordinates-start]")!);
  await press(round().target);
  await act(async () => root.render(null));
  expect(coordinatesSessions.get(TAB)).toMatchObject({ round: null, result: null });
});
