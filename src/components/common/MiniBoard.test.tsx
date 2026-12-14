import { configure } from "@lichess-org/chessground/config";
import { defaults } from "@lichess-org/chessground/state";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { MINI_BOARD_SIZE, MiniBoard } from "./MiniBoard";

const chessground = vi.hoisted(() => ({ props: [] as any[] }));
vi.mock("@/chessground/Chessground", () => ({
  Chessground: (props: any) => {
    chessground.props.push(props);
    return <div data-chessground />;
  },
}));
vi.mock("@mantine/core", () => ({
  Box: ({ children, w, ...props }: any) => (
    <div data-width={w} {...props}>
      {children}
    </div>
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test("the read-only MiniBoard owns its width, takes no pointer events and draws the given shapes", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const shapes = [{ orig: "e2" as const, dest: "e4" as const, brush: "green" }];
  await act(async () =>
    root.render(
      <MiniBoard
        fen="8/8/8/8/8/8/8/K6k b - - 0 1"
        orientation="black"
        turnColor="black"
        check
        lastMove={["a2", "a1"]}
        shapes={shapes}
      />,
    ),
  );
  const box = host.querySelector<HTMLElement>("[data-mini-board]")!;
  expect(box.getAttribute("data-width")).toBe(String(MINI_BOARD_SIZE));
  expect(box.style.pointerEvents).toBe("none");
  expect(box.querySelector("[data-chessground]")).not.toBeNull();
  const readOnly = chessground.props.at(-1);
  expect(readOnly).toMatchObject({
    fen: "8/8/8/8/8/8/8/K6k b - - 0 1",
    viewOnly: true,
    coordinates: false,
    orientation: "black",
    turnColor: "black",
    check: true,
    lastMove: ["a2", "a1"],
    drawable: { visible: true, shapes },
  });
  // Chessground configure deep-merges `movable: undefined` onto its state and then reads
  // `rookCastle` (the lesson-card / import-preview crash). The read-only board must omit the key.
  expect("movable" in readOnly).toBe(false);
  expect(() =>
    configure(defaults(), {
      fen: readOnly.fen,
      viewOnly: true,
      movable: undefined,
    }),
  ).toThrow(/rookCastle/);
  expect(() =>
    configure(defaults(), {
      fen: readOnly.fen,
      viewOnly: true,
      coordinates: false,
      orientation: "black",
      turnColor: "black",
      check: true,
      lastMove: ["a2", "a1"],
    }),
  ).not.toThrow();

  await act(async () =>
    root.render(
      <MiniBoard fen="8/8/8/8/8/8/8/K6k w - - 0 1" orientation="white" turnColor="white" />,
    ),
  );
  expect("shapes" in chessground.props.at(-1).drawable).toBe(false);
  expect(host.querySelector("[data-mini-board]")!.getAttribute("data-width")).toBe(
    String(MINI_BOARD_SIZE),
  );

  await act(async () =>
    root.render(
      <MiniBoard
        fen="8/8/8/8/8/8/8/K6k w - - 0 1"
        orientation="white"
        turnColor="white"
        size={288}
      />,
    ),
  );
  // A given size is in pixels, so it does not follow the text size as MINI_BOARD_SIZE does:
  // it is a style width, never Mantine's `w`, which converts px to rem.
  const sized = host.querySelector<HTMLElement>("[data-mini-board]")!;
  expect(sized.hasAttribute("data-width")).toBe(false);
  expect(sized.style.width).toBe("288px");
  expect(sized.style.pointerEvents).toBe("none");

  await act(async () =>
    root.render(
      <MiniBoard
        fen="8/8/8/8/8/8/8/K6k w - - 0 1"
        orientation="white"
        turnColor="white"
        scaledSize={268}
      />,
    ),
  );
  // A scaled size goes through Mantine's `w` like MINI_BOARD_SIZE, so it follows the text size.
  const scaled = host.querySelector<HTMLElement>("[data-mini-board]")!;
  expect(scaled.getAttribute("data-width")).toBe("268");
  expect(scaled.style.width).toBe("");
  await act(async () => root.unmount());
});

test("an interactive MiniBoard accepts dests and keeps destination dots on", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const dests = new Map([["e2" as const, ["e3" as const, "e4" as const]]]);
  const onAfter = vi.fn();
  await act(async () =>
    root.render(
      <MiniBoard
        fen="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        orientation="white"
        turnColor="white"
        movable={{ dests, color: "white", onAfter }}
      />,
    ),
  );
  const interactive = host.querySelector<HTMLElement>("[data-mini-board]")!;
  expect(interactive.style.pointerEvents).toBe("");
  expect(chessground.props.at(-1)).toMatchObject({
    viewOnly: false,
    movable: {
      free: false,
      color: "white",
      dests,
      showDests: true,
      events: { after: onAfter },
    },
    drawable: { enabled: false },
  });
  await act(async () => root.unmount());
});
