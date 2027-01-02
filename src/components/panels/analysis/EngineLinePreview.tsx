import type { Key } from "@lichess-org/chessground/types";
import { Box, getDefaultZIndex, Portal } from "@mantine/core";
import type { Color } from "chessops";
import { makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { useAtomValue } from "jotai";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useHotkeys } from "@/hooks/useHotkeys";
import { MiniBoard } from "@/components/common/MiniBoard";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { moveHighlightAtom, previewBoardOnHoverAtom } from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import { moveSquares, positionFromFen } from "@/utils/chessops";
import { backgroundHotkeyOptions, ENGINE_LINE_PREVIEW_ATTRIBUTE } from "@/utils/keyboardOwnership";
import { ANALYSIS_PANEL_SCROLL_EVENT } from "./analysisPanelScroll";
import classes from "./EngineLinePreview.module.css";
import EngineLineMove from "./EngineLineMove";

/**
 * Edge length of the preview's board, in CSS pixels. It floats over the main board, so it is
 * larger than the notation's diagrams: a position must read at a glance while the pointer rests
 * on a move. The preview is sized in pixels, not rem, because its placement compares it with the
 * window in pixels; a size that followed the text size would leave the window.
 */
export const PREVIEW_BOARD_SIZE = 288;
/** The frame's padding plus its border on each side; must match EngineLinePreview.module.css. */
const PREVIEW_FRAME_INSET = 4 + 1;
/** Edge length of the whole framed preview, which placement keeps inside the window. */
export const PREVIEW_SIZE = PREVIEW_BOARD_SIZE + 2 * PREVIEW_FRAME_INSET;

/**
 * The preview index of the line's start position, before its first move: reached by the move keys,
 * and what an anchor that names a position without moves shows.
 */
export const LINE_START = -1;

type PreviewPosition = { fen: string; lastMove?: Key[]; isCheck: boolean; turn: Color };
type PreviewMoveInfo = PreviewPosition & { san: string; lastMove: Key[] };

/** Replays `sanMoves` from `fen`, stopping at the first move that is not legal there. */
export function engineLinePositions(fen: string, sanMoves: string[]): PreviewMoveInfo[] {
  const [pos] = positionFromFen(fen);
  const positions: PreviewMoveInfo[] = [];
  if (!pos) return positions;
  for (const san of sanMoves) {
    const move = parseSan(pos, san);
    if (!move) break;
    const lastMove = moveSquares(pos, move);
    pos.play(move);
    positions.push({
      san,
      fen: makeFen(pos.toSetup()),
      lastMove,
      isCheck: pos.isCheck(),
      turn: pos.turn,
    });
  }
  return positions;
}

function startPosition(fen: string): PreviewPosition | null {
  const [pos] = positionFromFen(fen);
  return pos && { fen, isCheck: pos.isCheck(), turn: pos.turn };
}

/**
 * Where the preview board goes for an anchor occupying `top`..`bottom`: below it, else
 * above it, else (an anchor taller than the space on both sides, such as an expanded
 * line) pinned to the bottom of the window, so the board is never cut off.
 */
export function previewTop(top: number, bottom: number, viewportHeight: number) {
  if (bottom + PREVIEW_SIZE <= viewportHeight) return bottom;
  if (top - PREVIEW_SIZE >= 0) return top - PREVIEW_SIZE;
  return Math.max(0, viewportHeight - PREVIEW_SIZE);
}

/** Where the preview's left edge goes: at the anchor's, moved left if it would leave the window. */
export function previewLeft(left: number, viewportWidth: number) {
  return Math.max(0, Math.min(left, viewportWidth - PREVIEW_SIZE));
}

function previewPlacement(anchor: HTMLElement | null) {
  const rect = anchor?.getBoundingClientRect();
  if (!rect) return { left: 0, top: 0 };
  const view = anchor?.ownerDocument.defaultView ?? window;
  return {
    left: previewLeft(rect.left, view.innerWidth),
    top: previewTop(rect.top, rect.bottom, view.innerHeight),
  };
}

/**
 * `index` is the previewed move (or LINE_START). `frozen` holds the line's moves from the first
 * key step on, so an engine update cannot change the line being stepped through. A `pinned`
 * preview was opened by a click on a preview-only line: it stays until it is dismissed.
 */
type PreviewState = { fen: string; index: number; frozen: string[] | null; pinned?: boolean };

/**
 * The hover preview board of one engine line searched from `fen`. Hovering a move opens the
 * board on the position after it; while it is open the next/previous move keys step through
 * the line on the preview board only. The board stays where it opened while stepping.
 *
 * A `previewOnly` line never plays its moves into the game: a click pins the board on that move
 * instead, also when hover previews are switched off. A pinned board ignores hovering and stays
 * until the same move is clicked again, Escape is pressed or something else is clicked.
 */
export function useEngineLinePreview({
  fen,
  moves,
  visibleCount,
  orientation,
  anchor,
  inert,
  previewOnly = false,
}: {
  fen: string;
  /** The whole line, in SAN. */
  moves: string[];
  /** How many of its moves the line shows (Infinity for all); hover and key steps stay within them. */
  visibleCount: number;
  orientation: "white" | "black";
  /** The line the board is placed against. */
  anchor: RefObject<HTMLElement | null>;
  inert: boolean;
  previewOnly?: boolean;
}) {
  const enabled = useAtomValue(previewBoardOnHoverAtom);
  const moveHighlight = useAtomValue(moveHighlightAtom);
  const keyMap = useAtomValue(keyMapAtom);
  const [state, setState] = useState<PreviewState | null>(null);

  // A new position or a dimmed line ends the preview and its frozen line.
  useEffect(() => setState(null), [fen, inert]);

  const current = state?.fen === fen && !inert && (enabled || state.pinned) ? state : null;
  const pinned = current?.pinned === true;
  const lineMoves = current?.frozen ?? moves;
  const positions = engineLinePositions(fen, lineMoves.slice(0, visibleCount));
  // A preview-only anchor may name a position alone, without moves: its start is what it shows.
  const index =
    current && (positions.length > 0 || previewOnly)
      ? Math.min(current.index, positions.length - 1)
      : null;
  const shown =
    index === null ? null : index === LINE_START ? startPosition(fen) : positions[index];
  const open = shown != null;

  // Read through a ref, so `hover` stays the same function and dimming a line renders no move of it.
  const dimmed = useRef(inert);
  useLayoutEffect(() => {
    dimmed.current = inert;
  });
  const hover = (moveIndex: number) => {
    if (dimmed.current) return;
    setState((previous) =>
      previous?.fen === fen && previous.pinned
        ? previous
        : previous?.fen === fen && previous.frozen
          ? { ...previous, index: moveIndex }
          : { fen, index: moveIndex, frozen: null },
    );
  };
  const close = () => setState((previous) => (previous?.pinned ? previous : null));
  const pin = (moveIndex: number) => {
    if (inert) return;
    setState((previous) =>
      previous?.fen === fen && previous.pinned && previous.index === moveIndex
        ? null
        : { fen, index: moveIndex, frozen: moves, pinned: true },
    );
  };
  const step = (direction: 1 | -1) =>
    setState((previous) => {
      if (previous?.fen !== fen) return previous;
      // Step from the move shown, which a shorter live line may have clamped.
      const last = positions.length - 1;
      const from = Math.min(previous.index, last);
      const next = Math.max(LINE_START, Math.min(last, from + direction));
      return { ...previous, index: next, frozen: previous.frozen ?? moves };
    });

  const keyOptions = { ...backgroundHotkeyOptions, enabled: open, preventDefault: true };
  useHotkeys(keyMap.NEXT_MOVE.keys, () => step(1), keyOptions);
  useHotkeys(keyMap.PREVIOUS_MOVE.keys, () => step(-1), keyOptions);
  useHotkeys("escape", () => setState(null), { ...keyOptions, enabled: pinned });
  // A pinned board is dismissed by a click anywhere but on its own line.
  useEffect(() => {
    if (!pinned) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && anchor.current?.contains(event.target)) return;
      setState(null);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [pinned, anchor]);

  // Placed once when it opens, so stepping never moves it; only a panel scroll does.
  const [placement, setPlacement] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) {
      setPlacement(null);
      return;
    }
    const place = () => setPlacement(previewPlacement(anchor.current));
    place();
    document.addEventListener(ANALYSIS_PANEL_SCROLL_EVENT, place);
    return () => document.removeEventListener(ANALYSIS_PANEL_SCROLL_EVENT, place);
  }, [open, anchor]);

  const board: ReactNode = shown && placement && (
    <Portal>
      <Box
        data-testid="engine-line-preview"
        {...{ [ENGINE_LINE_PREVIEW_ATTRIBUTE]: true }}
        className={classes.frame}
        // The board may overlap the hovered move (a clamped placement); it must not take
        // the pointer from it, or the line's mouse-leave would dismiss the board.
        // It opens above a line below the board (the pinned engine) and so over the main
        // board, whose positioned chessground layers would otherwise paint over it.
        // Its width is in style, not `w`, which Mantine would turn into rem.
        style={{
          ...placement,
          width: PREVIEW_SIZE,
          pointerEvents: "none",
          zIndex: getDefaultZIndex("popover"),
        }}
        pos="fixed"
      >
        <MiniBoard
          fen={shown.fen}
          orientation={orientation}
          lastMove={moveHighlight ? shown.lastMove : undefined}
          turnColor={shown.turn}
          check={moveHighlight && shown.isCheck}
          size={PREVIEW_BOARD_SIZE}
        />
      </Box>
    </Portal>
  );

  return {
    /** The line's moves as shown: frozen while stepping, live otherwise. */
    moves: lineMoves,
    positions,
    /** The move the board shows, highlighted in the line. */
    previewedIndex: open ? index : null,
    hover,
    close,
    /** Present on a preview-only line: pins the board on a move, or releases it. */
    pin: previewOnly ? pin : undefined,
    board,
  };
}

/** The moves of a line from `useEngineLinePreview`, each opening or moving its preview on hover. */
export function EngineLinePreviewMoves({
  preview,
  halfMoves,
  threat,
  inert,
  spokenIndex,
  spokenClassName,
}: {
  preview: ReturnType<typeof useEngineLinePreview>;
  halfMoves: number;
  threat: boolean;
  inert: boolean;
  /** A move being read aloud (the Coach voice): wrapped in a mark of its own. */
  spokenIndex?: number;
  spokenClassName?: string;
}) {
  const store = useContext(TreeStateContext);
  // The line as shown, so a line frozen by its preview plays what it shows. A dimmed line belongs to
  // another position and a threat to the other side: neither can be played.
  const playable = useRef<string[] | null>(null);
  useLayoutEffect(() => {
    playable.current = inert || threat ? null : preview.moves;
  });
  const play = useCallback(
    (index: number) => {
      const moves = playable.current;
      if (moves) store?.getState().makeMoves({ payload: moves.slice(0, index + 1) });
    },
    [store],
  );
  return preview.positions.map(({ san }, index) => {
    const move = (
      <EngineLineMove
        key={index}
        san={san}
        index={index}
        halfMoves={halfMoves}
        threat={threat}
        previewed={preview.previewedIndex === index}
        onHover={preview.hover}
        onPlay={play}
        onPick={preview.pin}
      />
    );
    return index === spokenIndex ? (
      <span key={index} className={spokenClassName} data-spoken>
        {move}
      </span>
    ) : (
      move
    );
  });
}
