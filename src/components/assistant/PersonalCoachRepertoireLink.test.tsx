import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PersonalRepertoireLink } from "@/bindings";

const preview = vi.hoisted(() => ({
  hover: vi.fn(),
  close: vi.fn(),
  asked: vi.fn(),
}));
vi.mock("@/components/panels/analysis/EngineLinePreview", () => ({
  LINE_START: -1,
  useEngineLinePreview: (options: unknown) => {
    preview.asked(options);
    return { hover: preview.hover, close: preview.close, board: <i data-testid="board" /> };
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: { label?: string }) => `${key}|${params?.label ?? ""}`,
    i18n: { language: "en-US" },
  }),
}));

import { PersonalCoachRepertoireLink } from "./PersonalCoachRepertoireLink";

const FEN = "rnbqkbnr/ppppp1pp/8/5p2/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2";
const position: PersonalRepertoireLink = {
  fileKey: "f1",
  fileName: "Holland.pgn",
  chapter: {
    number: 1,
    title: "1.d4 – 7.Sc3",
    line: ["d4", "f5"],
    path: [0, 0],
    halfMoves: 2,
    fen: FEN,
    orientation: "black",
  },
};

let root: Root;
let container: HTMLDivElement;

async function mount(link: PersonalRepertoireLink, onOpen = vi.fn()) {
  await act(async () =>
    root.render(
      <Provider store={createStore()}>
        <PersonalCoachRepertoireLink link={link} opening={false} onOpen={onOpen} />
      </Provider>,
    ),
  );
  return container.querySelector("button")!;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test("names the file, the chapter and the numbered move, and opens what it names", async () => {
  const onOpen = vi.fn();
  const button = await mount(position, onOpen);
  expect(button.textContent).toBe("Holland › 1.d4 – 7.Sc3 › 1...f5");
  expect(button.getAttribute("aria-label")).toBe(
    "PersonalCoach.RepertoireLink.Open|Holland › 1.d4 – 7.Sc3 › 1...f5",
  );
  await act(async () => button.click());
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(position, false);
});

test("a wheel click and Ctrl or Cmd+click open it in the background, a right click does not", async () => {
  const onOpen = vi.fn();
  const button = await mount(position, onOpen);
  const press = (type: string, init: MouseEventInit) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    button.dispatchEvent(event);
    return event;
  };
  // The wheel's press would start autoscroll or paste.
  expect(press("mousedown", { button: 1 }).defaultPrevented).toBe(true);
  expect(press("mousedown", { button: 0 }).defaultPrevented).toBe(false);
  press("auxclick", { button: 2 });
  expect(onOpen).not.toHaveBeenCalled();
  press("auxclick", { button: 1 });
  press("click", { ctrlKey: true });
  press("click", { metaKey: true });
  expect(onOpen.mock.calls).toEqual([
    [position, true],
    [position, true],
    [position, true],
  ]);
});

test("a chapter and a file are named without a move", async () => {
  const chapter = { ...position.chapter!, line: [], halfMoves: 0 };
  expect((await mount({ ...position, chapter })).textContent).toBe("Holland › 1.d4 – 7.Sc3");
  expect((await mount({ ...position, chapter: null })).textContent).toBe("Holland");
});

test("hovering a position previews it from the chapter's side; a file previews nothing", async () => {
  const button = await mount(position);
  expect(preview.asked).toHaveBeenLastCalledWith(
    expect.objectContaining({ fen: FEN, orientation: "black", inert: false }),
  );
  await act(async () =>
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null })),
  );
  expect(preview.hover).toHaveBeenCalledWith(-1);
  expect(container.querySelector("[data-testid=board]")).not.toBeNull();
  await act(async () =>
    button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: null })),
  );
  expect(preview.close).toHaveBeenCalledOnce();

  // Reaching it by keyboard does the same, a focus that a click leaves does not. jsdom does not
  // know `:focus-visible`.
  preview.hover.mockClear();
  let keyboard = false;
  const matches = button.matches.bind(button);
  vi.spyOn(button, "matches").mockImplementation((selector) =>
    selector === ":focus-visible" ? keyboard : matches(selector),
  );
  await act(async () => button.focus());
  expect(preview.hover).not.toHaveBeenCalled();
  await act(async () => button.blur());
  preview.close.mockClear();
  keyboard = true;
  await act(async () => button.focus());
  expect(preview.hover).toHaveBeenCalledExactlyOnceWith(-1);
  await act(async () => button.blur());
  expect(preview.close).toHaveBeenCalledOnce();
  await act(async () => button.click());
  expect(preview.close).toHaveBeenCalledTimes(2);

  const start = { ...position.chapter!, line: [], path: [], halfMoves: 0 };
  for (const chapter of [null, start]) {
    await mount({ ...position, chapter });
    expect(preview.asked).toHaveBeenLastCalledWith(expect.objectContaining({ inert: true }));
  }
});
