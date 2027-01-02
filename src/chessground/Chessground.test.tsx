import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import type { Config } from "@lichess-org/chessground/config";
import { defaults } from "@lichess-org/chessground/state";
import { afterEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { getDefaultStore } from "jotai";
import {
  boardAnimationSpeedAtom,
  eraseDrawablesOnClickAtom,
  moveMethodAtom,
  snapArrowsAtom,
} from "@/state/atoms";
import { Chessground } from "./Chessground";
import { pieceIsMoving } from "./pieceMovement";

const { api, createChessground } = vi.hoisted(() => {
  const api = {
    destroy: vi.fn(),
    set: vi.fn((_config: Config) => {}),
    redrawAll: vi.fn(),
    setAutoShapes: vi.fn(),
    setShapes: vi.fn(),
    playPremove: vi.fn(() => false),
    cancelPremove: vi.fn(),
    state: {
      dom: { bounds: { clear: vi.fn() } },
      animation: { current: undefined as object | undefined },
    },
    getFen: vi.fn(() => "start"),
  };
  const createChessground = vi.fn((_element: HTMLElement, _config: Config) => api);
  return { api, createChessground };
});
const mountedRoots = new Set<ReturnType<typeof createRoot>>();

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
installMatchMediaStub();

const observed = new Map<Element, () => void>();
class MockResizeObserver implements ResizeObserver {
  private readonly elements = new Set<Element>();

  constructor(private readonly callback: ResizeObserverCallback) {}

  observe(element: Element) {
    this.elements.add(element);
    observed.set(element, () => this.callback([], this));
  }

  unobserve(element: Element) {
    this.elements.delete(element);
    observed.delete(element);
  }

  disconnect() {
    for (const element of this.elements) observed.delete(element);
    this.elements.clear();
  }
}
Object.assign(globalThis, { ResizeObserver: MockResizeObserver });

vi.mock("@lichess-org/chessground", () => ({ Chessground: createChessground }));
// An invalid stored preference logs through the native facade, which has no Tauri host here.
vi.mock("@/platform/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/native")>()),
  warn: vi.fn(),
}));

afterEach(async () => {
  for (const root of mountedRoots) await act(async () => root.unmount());
  mountedRoots.clear();
  api.destroy.mockClear();
  api.set.mockClear();
  api.redrawAll.mockClear();
  api.setAutoShapes.mockClear();
  api.setShapes.mockClear();
  api.state.dom.bounds.clear.mockClear();
  createChessground.mockClear();
  observed.clear();
  vi.restoreAllMocks();
});

async function renderDrawable(drawable: Config["drawable"]) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 400),
  );
  const root = createRoot(document.createElement("div"));
  mountedRoots.add(root);
  await act(async () => {
    root.render(
      <MantineProvider>
        <Chessground drawable={drawable} />
      </MantineProvider>,
    );
  });
  const config = createChessground.mock.calls[0][1];
  expect(config.drawable?.onChange).toBeTypeOf("function");
  return config.drawable!.onChange!;
}

test("forwards every drawing change and passes a square mark without an end", async () => {
  const onChange = vi.fn();
  const changeShapes = await renderDrawable({
    shapes: [{ orig: "h5", dest: "h5", brush: "cyan" }],
    onChange,
  });
  // A square mark saved with its own square as the end is no arrow.
  expect(createChessground.mock.calls[0][1].drawable?.shapes).toEqual([
    { orig: "h5", dest: undefined, brush: "cyan" },
  ]);

  await act(async () => changeShapes([]));

  expect(onChange).toHaveBeenCalledExactlyOnceWith([]);
  expect(api.setShapes).not.toHaveBeenCalled();
});

test.each([
  ["without a drawable", undefined],
  ["with automatic arrows", { autoShapes: [{ orig: "e2", dest: "e4", brush: "green" }] }],
] satisfies [string, Config["drawable"]][])(
  "a board %s follows Snap Arrows and Erase Drawables On Click, also when they change",
  async (_name, drawable) => {
    const atoms = getDefaultStore();
    try {
      atoms.set(snapArrowsAtom, false);
      atoms.set(eraseDrawablesOnClickAtom, false);
      await renderDrawable(drawable);
      expect(createChessground.mock.calls[0][1].drawable).toMatchObject({
        defaultSnapToValidMove: false,
        eraseOnEmptySquareClick: false,
      });

      await act(async () => atoms.set(snapArrowsAtom, true));
      expect(api.set.mock.lastCall![0].drawable).toMatchObject({
        defaultSnapToValidMove: true,
        eraseOnEmptySquareClick: false,
      });
      await act(async () => atoms.set(eraseDrawablesOnClickAtom, true));
      expect(api.set.mock.lastCall![0].drawable).toMatchObject({
        defaultSnapToValidMove: true,
        eraseOnEmptySquareClick: true,
      });
    } finally {
      atoms.set(snapArrowsAtom, true);
      atoms.set(eraseDrawablesOnClickAtom, true);
    }
  },
);

test("constructs Chessground once, updates it, and destroys it on unmount", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const chessgroundRef = createRef<import("./Chessground").ChessgroundRef>();

  await act(async () => {
    root.render(
      <MantineProvider>
        <Chessground ref={chessgroundRef} fen="start" orientation="white" />
      </MantineProvider>,
    );
  });
  await act(async () => {
    root.render(
      <MantineProvider>
        <Chessground ref={chessgroundRef} fen="8/8/8/8/8/8/8/8" orientation="black" />
      </MantineProvider>,
    );
  });
  expect(createChessground).toHaveBeenCalledTimes(1);
  expect(api.set).toHaveBeenCalled();

  await act(async () => root.unmount());
  expect(api.destroy).toHaveBeenCalledTimes(1);
});

const E2_DESTS = new Map([["e2" as const, ["e4" as const]]]);

test.each<[Config, boolean]>([
  [{ movable: { color: "white", dests: E2_DESTS } }, true],
  [{ movable: { color: "both", free: true } }, true],
  // A chosen palette piece rests the pieces, but every square still takes it.
  [{ movable: { color: undefined, free: true } }, true],
  [{ movable: { color: "white" }, premovable: { enabled: true } }, true],
  // Board.tsx keeps the side but gives no destinations on a finished game or with no variations.
  [{ movable: { color: "white" }, premovable: { enabled: false } }, false],
  [{ movable: { color: "white", dests: new Map() } }, false],
  [{ movable: { color: undefined, dests: E2_DESTS } }, false],
  [{}, false],
  [{ viewOnly: true, movable: { color: "white", dests: E2_DESTS } }, false],
])(
  "marks the board data-takes-input only while it takes a piece or a move (%o)",
  async (config, takesInput) => {
    const host = document.createElement("div");
    const root = createRoot(host);
    mountedRoots.add(root);
    await act(async () => {
      root.render(
        <MantineProvider>
          <Chessground fen="start" {...config} />
        </MantineProvider>,
      );
    });
    expect(createChessground.mock.calls[0][0].hasAttribute("data-takes-input")).toBe(takesInput);
  },
);

test("drops data-takes-input when the board stops taking moves", async () => {
  const root = createRoot(document.createElement("div"));
  mountedRoots.add(root);
  const render = (config: Config) =>
    act(async () => {
      root.render(
        <MantineProvider>
          <Chessground fen="start" {...config} />
        </MantineProvider>,
      );
    });
  await render({ movable: { color: "white", dests: E2_DESTS } });
  const element = createChessground.mock.calls[0][0];
  expect(element.hasAttribute("data-takes-input")).toBe(true);
  await render({ movable: { color: "white" }, premovable: { enabled: false } });
  expect(element.hasAttribute("data-takes-input")).toBe(false);
});

test("defers saved shapes until the observed board has positive bounds", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const savedShape = { orig: "h5", dest: "h5", brush: "cyan" } as const;
  const automaticShape = { orig: "e2", dest: "e4", brush: "blue" } as const;

  await act(async () => {
    root.render(
      <MantineProvider>
        <Chessground drawable={{ shapes: [savedShape], autoShapes: [automaticShape] }} />
      </MantineProvider>,
    );
  });
  expect(createChessground).toHaveBeenCalledWith(
    expect.any(HTMLElement),
    expect.objectContaining({ drawable: expect.objectContaining({ shapes: [], autoShapes: [] }) }),
  );
  expect(api.set).toHaveBeenLastCalledWith(
    expect.objectContaining({ drawable: expect.objectContaining({ shapes: [], autoShapes: [] }) }),
  );
  expect(observed.size).toBe(1);
  const [element, onResize] = [...observed.entries()][0];
  expect(element.getBoundingClientRect()).toMatchObject({ width: 0, height: 0 });
  await act(async () => onResize());
  expect(api.state.dom.bounds.clear).not.toHaveBeenCalled();

  const getBounds = vi
    .spyOn(element, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 400));
  api.set.mockClear();
  await act(async () => onResize());
  expect(api.state.dom.bounds.clear).toHaveBeenCalledOnce();
  expect(api.setAutoShapes).toHaveBeenCalledExactlyOnceWith([automaticShape]);
  expect(api.setShapes).toHaveBeenCalledExactlyOnceWith([{ ...savedShape, dest: undefined }]);
  expect(api.set).not.toHaveBeenCalled();

  const nextShape = { orig: "a2", dest: "a4", brush: "red" } as const;
  await act(async () => {
    root.render(
      <MantineProvider>
        <Chessground drawable={{ shapes: [nextShape], autoShapes: [automaticShape] }} />
      </MantineProvider>,
    );
  });
  getBounds.mockReturnValue(new DOMRect(0, 0, 500, 500));
  api.set.mockClear();
  api.setAutoShapes.mockClear();
  api.setShapes.mockClear();
  api.state.dom.bounds.clear.mockClear();
  await act(async () => onResize());
  expect(api.state.dom.bounds.clear).toHaveBeenCalledOnce();
  expect(api.setAutoShapes).toHaveBeenCalledExactlyOnceWith([automaticShape]);
  expect(api.setShapes).toHaveBeenCalledExactlyOnceWith([nextShape]);
  expect(api.set).not.toHaveBeenCalled();
  await act(async () => onResize());
  expect(api.state.dom.bounds.clear).toHaveBeenCalledOnce();
  expect(api.setAutoShapes).toHaveBeenCalledTimes(1);
  expect(api.setShapes).toHaveBeenCalledTimes(1);
  expect(api.set).not.toHaveBeenCalled();

  await act(async () => root.unmount());
  expect(observed.size).toBe(0);
});

test.each([
  ["default", null, "url('/board/wood4-square.png')"],
  ["stored false", "false", "none"],
  ["stored true", "true", "url('/board/wood4-square.png')"],
])("board texture custom property with %s preference", async (_name, stored, expected) => {
  localStorage.clear();
  if (stored !== null) localStorage.setItem("board-wood-texture", stored);
  const host = document.createElement("div");
  const root = createRoot(host);
  mountedRoots.add(root);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 400),
  );
  try {
    await act(async () => {
      root.render(
        <MantineProvider>
          <Chessground />
        </MantineProvider>,
      );
    });
    const board = createChessground.mock.calls[0][0];
    expect(board.style.getPropertyValue("--board-texture")).toBe(expected);
    expect(board.style.getPropertyValue("--board-image")).toContain("/board/chessriddle.svg");
  } finally {
    localStorage.clear();
  }
});

test.each([
  ["default", null, null, "rgba(255, 255, 0, 0.4)"],
  ["stored blue at 70%", '"#0095ff"', "70", "rgba(0, 149, 255, 0.7)"],
])(
  "last-move colour custom property with %s preference",
  async (_name, color, opacity, expected) => {
    localStorage.clear();
    if (color !== null) localStorage.setItem("last-move-highlight-color", color);
    if (opacity !== null) localStorage.setItem("last-move-highlight-opacity", opacity);
    const host = document.createElement("div");
    const root = createRoot(host);
    mountedRoots.add(root);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 400),
    );
    try {
      await act(async () => {
        root.render(
          <MantineProvider>
            <Chessground />
          </MantineProvider>,
        );
      });
      const board = createChessground.mock.calls[0][0];
      expect(board.style.getPropertyValue("--last-move-color")).toBe(expected);
    } finally {
      localStorage.clear();
    }
  },
);

test("a re-render after mount clears the bounds cache before set when the board is visible", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  mountedRoots.add(root);
  const getBounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 400));
  await act(async () => {
    root.render(
      <MantineProvider>
        <Chessground fen="start" />
      </MantineProvider>,
    );
  });
  api.set.mockClear();
  api.state.dom.bounds.clear.mockClear();

  await act(async () => {
    root.render(
      <MantineProvider>
        <Chessground fen="8/8/8/8/8/8/8/8" />
      </MantineProvider>,
    );
  });
  expect(api.state.dom.bounds.clear).toHaveBeenCalledOnce();
  expect(api.set).toHaveBeenCalledOnce();
  expect(api.state.dom.bounds.clear.mock.invocationCallOrder[0]).toBeLessThan(
    api.set.mock.invocationCallOrder[0],
  );

  getBounds.mockReturnValue(new DOMRect(0, 0, 0, 0));
  api.set.mockClear();
  api.state.dom.bounds.clear.mockClear();
  await act(async () => {
    root.render(
      <MantineProvider>
        <Chessground fen="start" />
      </MantineProvider>,
    );
  });
  expect(api.set).toHaveBeenCalledOnce();
  expect(api.state.dom.bounds.clear).not.toHaveBeenCalled();
});

async function renderConfig(config: Config) {
  const getBounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 400));
  const root = createRoot(document.createElement("div"));
  mountedRoots.add(root);
  const rerender = async (next: Config) => {
    await act(async () =>
      root.render(
        <MantineProvider>
          <Chessground {...next} />
        </MantineProvider>,
      ),
    );
  };
  await rerender(config);
  api.set.mockClear();
  api.state.dom.bounds.clear.mockClear();
  return { rerender, getBounds, initial: createChessground.mock.calls[0][1] };
}

test("identical data with fresh objects and callbacks neither sets config nor clears bounds", async () => {
  const config = (): Config => ({
    fen: "start",
    movable: { events: { after: vi.fn() } },
    events: { select: vi.fn() },
  });
  const { rerender } = await renderConfig(config());
  await rerender(config());
  expect(api.set).not.toHaveBeenCalled();
  expect(api.state.dom.bounds.clear).not.toHaveBeenCalled();
});

test("destinations apply changed Map content but skip an equal-content new Map", async () => {
  const { rerender } = await renderConfig({ movable: { dests: new Map([["e2", ["e4"]]]) } });
  await rerender({ movable: { dests: new Map([["e2", ["e3", "e4"]]]) } });
  expect(api.set).toHaveBeenCalledOnce();
  api.set.mockClear();
  api.state.dom.bounds.clear.mockClear();
  await rerender({ movable: { dests: new Map([["e2", ["e3", "e4"]]]) } });
  expect(api.set).not.toHaveBeenCalled();
  expect(api.state.dom.bounds.clear).not.toHaveBeenCalled();
});

test("a changed coordinate mode redraws the mounted board so its labels follow", async () => {
  const { rerender } = await renderConfig({ fen: "start", coordinates: false });
  await rerender({ fen: "start", coordinates: true, coordinatesOnSquares: false });
  expect(api.set).toHaveBeenCalledOnce();
  expect(api.redrawAll).toHaveBeenCalledOnce();
  expect(api.set.mock.invocationCallOrder[0]).toBeLessThan(
    api.redrawAll.mock.invocationCallOrder[0],
  );

  api.redrawAll.mockClear();
  await rerender({ fen: "start", coordinates: true, coordinatesOnSquares: true });
  expect(api.redrawAll).toHaveBeenCalledOnce();

  api.redrawAll.mockClear();
  await rerender({ fen: "8/8/8/8/8/8/8/8", coordinates: true, coordinatesOnSquares: true });
  expect(api.redrawAll).not.toHaveBeenCalled();
});

test("snapshots destinations before Chessground mutates the passed Map", async () => {
  const { rerender } = await renderConfig({ movable: { dests: new Map() } });
  api.set.mockImplementationOnce((config: Config) => {
    config.movable?.dests?.set("e1", ["g1"]);
  });
  await rerender({ movable: { dests: new Map([["e1", ["g1", "h1"]]]) } });
  expect(api.set).toHaveBeenCalledOnce();
  api.set.mockClear();
  await rerender({ movable: { dests: new Map([["e1", ["g1", "h1"]]]) } });
  expect(api.set).not.toHaveBeenCalled();
});

test("the callback retained at creation reaches the latest committed closure without set", async () => {
  const f1 = vi.fn();
  const f2 = vi.fn();
  const { initial, rerender } = await renderConfig({ movable: { events: { after: f1 } } });
  await rerender({ movable: { events: { after: f2 } } });
  await act(async () =>
    initial.movable?.events?.after?.("e2", "e4", { premove: false, ctrlKey: false }),
  );
  expect(f2).toHaveBeenCalledOnce();
  expect(f1).not.toHaveBeenCalled();
  expect(api.set).not.toHaveBeenCalled();
});

test.each(["position", "drawing"])(
  "a %s change reapplies identical config once, then skips it",
  async (change) => {
    const config: Config = { fen: "start" };
    const { initial, rerender } = await renderConfig(config);
    await act(async () => {
      if (change === "position") initial.events?.change?.();
      else initial.drawable?.onChange?.([]);
    });
    await rerender({ ...config });
    expect(api.set).toHaveBeenCalledOnce();
    expect(api.state.dom.bounds.clear).toHaveBeenCalledOnce();
    api.set.mockClear();
    api.state.dom.bounds.clear.mockClear();
    await rerender({ ...config });
    expect(api.set).not.toHaveBeenCalled();
    expect(api.state.dom.bounds.clear).not.toHaveBeenCalled();
  },
);

test("visible to hidden bounds apply an identical config with hidden drawing layers", async () => {
  const config: Config = { drawable: { autoShapes: [{ orig: "e2", dest: "e4", brush: "green" }] } };
  const { getBounds, rerender } = await renderConfig(config);
  await rerender({ ...config });
  expect(api.set).not.toHaveBeenCalled();
  getBounds.mockReturnValue(new DOMRect(0, 0, 0, 0));
  await rerender({ ...config });
  expect(api.set).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ drawable: expect.objectContaining({ autoShapes: [] }) }),
  );
  expect(api.state.dom.bounds.clear).not.toHaveBeenCalled();
});

test("a fresh automatic-shapes array with identical engine arrows does not set config", async () => {
  const config = (): Config => ({
    drawable: {
      autoShapes: [{ orig: "e2", dest: "e4", brush: "green", modifiers: { lineWidth: 11 } }],
    },
  });
  const { rerender } = await renderConfig(config());
  await rerender(config());
  expect(api.set).not.toHaveBeenCalled();
  expect(api.state.dom.bounds.clear).not.toHaveBeenCalled();
});

test.each([
  ["default", null, undefined, { enabled: true, duration: 250 }],
  ["fast", '"fast"', undefined, { enabled: true, duration: 150 }],
  ["slow", '"slow"', undefined, { enabled: true, duration: 450 }],
  ["off", '"off"', undefined, { enabled: false }],
  ["unknown preset", '"warp"', undefined, { enabled: true, duration: 250 }],
  ["malformed JSON", "{", undefined, { enabled: true, duration: 250 }],
  ["slow with caller-disabled animation", '"slow"', false, { enabled: false, duration: 450 }],
])(
  "animation preference %s reaches Chessground",
  async (_name, stored, callerEnabled, expected) => {
    localStorage.clear();
    if (stored !== null) localStorage.setItem("board-animation-speed", stored);
    const root = createRoot(document.createElement("div"));
    mountedRoots.add(root);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 400),
    );
    try {
      await act(async () => {
        root.render(
          <MantineProvider>
            <Chessground animation={{ enabled: callerEnabled ?? true }} />
          </MantineProvider>,
        );
      });
      // The stored preference is read when the atom mounts and applied through api.set.
      expect(api.set.mock.lastCall?.[0].animation).toEqual(expected);
    } finally {
      localStorage.clear();
    }
  },
);

test("a mounted board without its own animation config resumes animating when Off changes to Slow", async () => {
  localStorage.clear();
  localStorage.setItem("board-animation-speed", '"off"');
  const root = createRoot(document.createElement("div"));
  mountedRoots.add(root);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 400),
  );
  try {
    await act(async () => {
      root.render(
        <MantineProvider>
          <Chessground />
        </MantineProvider>,
      );
    });
    expect(api.set.mock.lastCall?.[0].animation).toEqual({ enabled: false });
    await act(async () => getDefaultStore().set(boardAnimationSpeedAtom, "slow"));
    expect(api.set.mock.lastCall?.[0].animation).toEqual({ enabled: true, duration: 450 });
  } finally {
    localStorage.clear();
  }
});

test("a board's movement is visible to waiting work only while the board is mounted", async () => {
  const root = createRoot(document.createElement("div"));
  mountedRoots.add(root);
  api.state.animation.current = {};
  try {
    expect(pieceIsMoving()).toBe(false);
    await act(async () =>
      root.render(
        <MantineProvider>
          <Chessground />
        </MantineProvider>,
      ),
    );
    expect(pieceIsMoving()).toBe(true);
    await act(async () => root.render(null));
    expect(pieceIsMoving()).toBe(false);
  } finally {
    api.state.animation.current = undefined;
  }
});

test("every board receives all six drawing brushes, even when the caller passes none", async () => {
  await renderDrawable({});
  const brushes = createChessground.mock.calls[0][1].drawable?.brushes;
  expect(brushes?.orange).toMatchObject({ color: "#ff6600" });
  expect(brushes?.cyan).toMatchObject({ color: "#00bcd4" });
  expect(brushes?.yellow).toMatchObject({ color: "#e8c500" });
});

test("a caller's brushes cannot replace a drawing colour", async () => {
  await renderDrawable({
    brushes: {
      ...defaults().drawable.brushes,
      yellow: { key: "y", color: "#000", opacity: 1, lineWidth: 1 },
    },
  });
  expect(createChessground.mock.calls[0][1].drawable?.brushes?.yellow).toMatchObject({
    color: "#e8c500",
  });
});

test("an overlay sits beside the board and the painted size is published on their parent", async () => {
  const parent = document.createElement("div");
  const root = createRoot(parent);
  mountedRoots.add(root);
  await act(async () => {
    root.render(
      <MantineProvider>
        <Chessground fen="start" overlay={<span data-testid="hint" />} />
      </MantineProvider>,
    );
  });
  const config = createChessground.mock.calls[0][1];
  // Chessground writes ---cg-width/---cg-height there; the overlay inherits them as a sibling.
  expect(config.addDimensionsCssVarsTo).toBe(parent);
  const board = createChessground.mock.calls[0][0];
  const overlay = parent.querySelector<HTMLElement>("[data-board-overlay]")!;
  expect(overlay.parentElement).toBe(parent);
  expect(board.nextElementSibling).toBe(overlay);
  expect(overlay.querySelector('[data-testid="hint"]')).not.toBeNull();
  expect(overlay.style.width).toBe("var(---cg-width)");
  expect(overlay.style.height).toBe("var(---cg-height)");
  expect(overlay.style.pointerEvents).toBe("none");
});

test("no overlay element is rendered without an overlay", async () => {
  const parent = document.createElement("div");
  const root = createRoot(parent);
  mountedRoots.add(root);
  await act(async () => {
    root.render(
      <MantineProvider>
        <Chessground fen="start" />
      </MantineProvider>,
    );
  });
  expect(parent.querySelector("[data-board-overlay]")).toBeNull();
});

test.each<[string, Config, boolean]>([
  ["a board that takes drawings", {}, true],
  ["a view-only board", { viewOnly: true }, false],
  ["a board with drawing switched off", { drawable: { enabled: false } }, false],
])("%s and the dot for a held drawing modifier", async (_name, config, shown) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);
  await act(async () =>
    root.render(
      <MantineProvider>
        <Chessground {...config} />
      </MantineProvider>,
    ),
  );
  const board = createChessground.mock.calls[0][0];
  await act(async () => {
    board.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", shiftKey: true }),
    );
  });
  expect(document.querySelector("[data-drawing-color-hint]") !== null).toBe(shown);
  container.remove();
});

test("free editing drags with every move setting and never castles by itself", async () => {
  const store = getDefaultStore();
  const root = createRoot(document.createElement("div"));
  mountedRoots.add(root);
  const show = (free: boolean) =>
    act(async () =>
      root.render(
        <MantineProvider>
          <Chessground fen="start" movable={{ free, color: "both" }} />
        </MantineProvider>,
      ),
    );
  store.set(moveMethodAtom, "select");
  try {
    await show(false);
    expect(createChessground.mock.lastCall![1]).toMatchObject({
      autoCastle: true,
      draggable: { enabled: false },
    });
    await show(true);
    expect(api.set.mock.lastCall![0]).toMatchObject({
      autoCastle: false,
      draggable: { enabled: true },
    });
    // Chessground keeps the last value, so a playing board has to say it again.
    await show(false);
    expect(api.set.mock.lastCall![0]).toMatchObject({
      autoCastle: true,
      draggable: { enabled: false },
    });
  } finally {
    store.set(moveMethodAtom, "both");
  }
});

test("a press measures the board again, before chessground reads the square under it", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mountedRoots.add(root);
  await act(async () =>
    root.render(
      <MantineProvider>
        <Chessground fen="start" />
      </MantineProvider>,
    ),
  );
  const element = createChessground.mock.lastCall![0];
  const inner = document.createElement("cg-board");
  element.append(inner);
  for (const press of ["mousedown", "touchstart"]) {
    api.state.dom.bounds.clear.mockClear();
    let clearedBefore = false;
    inner.addEventListener(press, () => {
      clearedBefore = api.state.dom.bounds.clear.mock.calls.length > 0;
    });
    inner.dispatchEvent(new Event(press, { bubbles: true }));
    expect(clearedBefore).toBe(true);
  }
  host.remove();
});
