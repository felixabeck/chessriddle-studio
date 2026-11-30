import { EphemeralTabScope } from "@/state/tabScope";
import { Box, Group, Menu, Stack, Text } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { ArrowUpDown, Copy, Eye, EyeOff } from "lucide-react";
import { useAtom, useAtomValue } from "jotai";
import { useContext, useMemo, useRef, useState } from "react";
import useSWRImmutable from "swr/immutable";
import { useStore } from "zustand";
import BoardFrame from "@/components/boards/BoardFrame";
import { chooserArrows, continuationBrushes } from "@/components/boards/continuationArrows";
import PointerContextMenu, { type PointerMenuPoint } from "@/components/common/PointerContextMenu";
import { useVariationChooser } from "@/components/common/TreeStateContext";
import { Chessground } from "@/chessground/Chessground";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import {
  adaptivePreviewGeometry,
  DatabaseLayoutContext,
  fitPreviewSquare,
} from "@/state/databaseLayout";
import { hidePreviewMovesAtom } from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import { formatKeymap } from "@/utils/formatKeymap";
import { useCopyPgnShortcut } from "@/components/boards/useBoardClipboardShortcuts";
import { parsePGN, parseStartHeader } from "@/utils/chess";
import { writeClipboardText } from "@/utils/clipboard";
import {
  applyGameEndLoadDefault,
  type GameHeaders,
  getNodeAtPath,
  type TreeState,
} from "@/utils/treeReducer";
import IconAction from "../common/IconAction";
import GameNotation from "../common/GameNotation";
import MoveControls from "../common/MoveControls";
import OpeningName from "../common/OpeningName";
import { TreeStateContext, TreeStateProvider } from "../common/TreeStateContext";
import classes from "./GridLayout.module.css";

type BoardSide = "white" | "black";

export type PersistPreviewOrientation = (side: BoardSide) => Promise<void>;

type PreviewLayout = {
  hideControls?: boolean;
  showOpening?: boolean;
  /** The parent gives the preview a definite height and the board must fit inside it. */
  fitHeight?: boolean;
  /** Database layout only. Files retains its fitHeight contract. */
  adaptive?: boolean;
};

function GamePreviewWrapper({
  pgn,
  headers,
  persistOrientation,
  ...layout
}: {
  pgn: string;
  headers?: GameHeaders;
  persistOrientation?: PersistPreviewOrientation;
} & PreviewLayout) {
  const { t } = useTranslation();
  // Database previews carry flippedTo across games. File previews reset it when the loaded game changes.
  const [flippedTo, setFlippedTo] = useState<BoardSide | null>(null);
  const persistInFlight = useRef(false);
  const requestKey = [pgn, headers?.fen] as const;
  const requestOwner = useNativeRequestOwner(requestKey);
  const { data: parsedGame } = useSWRImmutable(requestKey, async ([p, fen]) => {
    return await requestOwner!.run(async (signal) => {
      try {
        return await parsePGN(p, fen, { signal });
      } catch (error) {
        if (!signal.aborted) {
          notifyUnlessCancelled(t("Common.Error"), error);
        }
        throw error;
      }
    });
  });

  // Record identity includes metadata, while the parser cache only needs movetext and FEN.
  // Sort object keys at every level so replacing equivalent headers preserves navigation.
  const gameKey = JSON.stringify([pgn, headers ?? null], (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
  // Read merged header inputs, including Start, from gameKey so equivalent objects reuse the clone.
  const game = useMemo(() => {
    if (!parsedGame) return undefined;
    const [, keyedHeaders] = JSON.parse(gameKey) as [string, GameHeaders | null];
    const start =
      keyedHeaders?.start === undefined
        ? parsedGame.position
        : parseStartHeader(keyedHeaders.start, parsedGame.root);
    return applyGameEndLoadDefault(
      structuredClone({
        ...parsedGame,
        headers: {
          ...parsedGame.headers,
          ...keyedHeaders,
          fen: parsedGame.root.fen,
          start,
        },
        position: start,
      }),
    );
  }, [parsedGame, gameKey]);

  const persistsToFile = persistOrientation != null;
  const flipResetKey = persistsToFile ? gameKey : null;
  const seenFlipResetKey = useRef(flipResetKey);
  if (seenFlipResetKey.current !== flipResetKey) {
    seenFlipResetKey.current = flipResetKey;
    persistInFlight.current = false;
    if (flippedTo !== null) setFlippedTo(null);
  }

  const onFlip = (side: BoardSide) => {
    if (!persistOrientation) {
      setFlippedTo(side);
      return;
    }
    if (persistInFlight.current) return;
    persistInFlight.current = true;
    const previous = flippedTo;
    const resetKey = flipResetKey;
    setFlippedTo(side);
    void persistOrientation(side).then(
      () => {
        if (seenFlipResetKey.current === resetKey) persistInFlight.current = false;
      },
      () => {
        if (seenFlipResetKey.current !== resetKey) return;
        persistInFlight.current = false;
        setFlippedTo(previous);
      },
    );
  };

  return (
    <>
      {game && (
        <GamePreview key={gameKey} game={game} flippedTo={flippedTo} onFlip={onFlip} {...layout} />
      )}
    </>
  );
}

function GamePreview({
  game,
  hideControls,
  showOpening,
  fitHeight,
  adaptive,
  flippedTo,
  onFlip,
}: {
  game: TreeState;
  flippedTo: BoardSide | null;
  onFlip: (side: BoardSide) => void;
} & PreviewLayout) {
  const { t } = useTranslation();
  const [hidePreviewMoves, setHidePreviewMoves] = useAtom(hidePreviewMovesAtom);
  const [revealed, setRevealed] = useState(false);
  const notationHidden = hidePreviewMoves && !revealed;
  const { compact, rootFont } = useContext(DatabaseLayoutContext);
  const { ref: boardRef, height } = useElementSize();
  const { ref: frameRef, width: frameWidth, height: frameHeight } = useElementSize();
  // The board is square, so sized by its width alone it overflows a short frame, and the frame's
  // `overflow: hidden` then cuts off the lower ranks and the move controls beside it.
  const geometry = adaptivePreviewGeometry(frameWidth, frameHeight, rootFont, compact);
  const stacked = !!adaptive && geometry.stacked;
  const boardSide = adaptive
    ? geometry.boardSide
    : fitPreviewSquare(hideControls ? frameWidth : frameWidth / 2, frameHeight);

  return (
    <TreeStateProvider initial={game}>
      <EphemeralTabScope>
        <Box
          className={adaptive ? classes.previewShell : undefined}
          style={
            adaptive && compact ? { flex: "none" } : adaptive ? undefined : { display: "contents" }
          }
        >
          {showOpening && <OpeningName reserveLine />}
          <Group
            ref={frameRef}
            // Top-aligned when fitting: a board limited by a narrow width then sits under the list
            // instead of below an empty band.
            align={fitHeight || adaptive ? "start" : "end"}
            grow={!fitHeight && !adaptive}
            wrap={fitHeight || adaptive ? "nowrap" : undefined}
            className={adaptive ? classes.adaptiveFrame : undefined}
            data-preview-arrangement={adaptive ? (stacked ? "below" : "beside") : undefined}
            style={{
              overflow: adaptive ? "visible" : "hidden",
              height: adaptive ? (compact ? "auto" : undefined) : "100%",
              flex: adaptive && compact ? "none" : undefined,
              flexDirection: stacked ? "column" : undefined,
            }}
          >
            <Box
              ref={boardRef}
              // A measured px width, not Mantine's `w`, which reads a number as rem and so doubles it
              // at a 200% font scale.
              style={fitHeight || adaptive ? { width: boardSide, flex: "none" } : undefined}
            >
              <PreviewBoard flippedTo={flippedTo} onFlip={onFlip} />
            </Box>
            {!hideControls && (
              <Stack
                style={{
                  height: adaptive
                    ? compact
                      ? "auto"
                      : stacked
                        ? Math.max(0, frameHeight - boardSide - rootFont)
                        : frameHeight
                    : height,
                }}
                w={stacked ? "100%" : undefined}
                className={
                  adaptive
                    ? `${classes.adaptiveControls} ${stacked ? classes.stackedPreviewControls : ""}`
                    : undefined
                }
                gap="xs"
                flex={fitHeight || adaptive ? 1 : undefined}
                miw={fitHeight || adaptive ? 0 : undefined}
              >
                <Box
                  className={adaptive ? classes.adaptiveNotation : classes.previewNotation}
                  style={
                    adaptive && compact
                      ? { height: geometry.notationHeight, flex: "none" }
                      : undefined
                  }
                >
                  <GameNotation
                    hidden={notationHidden}
                    onReveal={notationHidden ? () => setRevealed(true) : undefined}
                  />
                </Box>
                <Group gap="xs" wrap="nowrap">
                  <Box flex={1} miw={0}>
                    <MoveControls readOnly />
                  </Box>
                  <IconAction
                    label={
                      hidePreviewMoves ? t("Notation.ShowMovesAlways") : t("Notation.HideMoves")
                    }
                    onClick={() => {
                      setHidePreviewMoves((value) => !value);
                      setRevealed(false);
                    }}
                    pressed={!hidePreviewMoves}
                  >
                    {hidePreviewMoves ? <EyeOff size="1rem" /> : <Eye size="1rem" />}
                  </IconAction>
                </Group>
              </Stack>
            )}
          </Group>
        </Box>
      </EphemeralTabScope>
    </TreeStateProvider>
  );
}

function PreviewBoard({
  flippedTo,
  onFlip,
}: {
  flippedTo: BoardSide | null;
  onFlip: (side: BoardSide) => void;
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const goToNext = useStore(store, (s) => s.goToNext);
  const goToPrevious = useStore(store, (s) => s.goToPrevious);
  const root = useStore(store, (s) => s.root);
  const position = useStore(store, (s) => s.position);
  const headers = useStore(store, (s) => s.headers);
  const node = getNodeAtPath(root, position);
  const fen = node.fen;
  const { choice } = useVariationChooser();
  const [menuPoint, setMenuPoint] = useState<PointerMenuPoint | null>(null);
  const orientation = flippedTo || headers.orientation || "white";

  const copyPgn = useStore(store, (s) => s.copyPgn);
  const keyMap = useAtomValue(keyMapAtom);
  const surfaceRef = useRef<HTMLDivElement>(null);
  // A preview in an inactive panel stays mounted but has no layout box; only a shown one copies.
  useCopyPgnShortcut({
    keys: keyMap.COPY_PGN.keys,
    onCopy: () => void copyPgn(),
    isShown: () => (surfaceRef.current?.getClientRects().length ?? 0) > 0,
  });

  const copyFen = async () => {
    try {
      await writeClipboardText(fen);
    } catch {
      notifications.show({ message: t("Board.Preview.CopyFenFailed"), color: "danger" });
    }
  };

  return (
    <>
      <BoardFrame>
        <Box
          ref={surfaceRef}
          w="100%"
          onContextMenu={(e) => {
            e.preventDefault();
            setMenuPoint({ x: e.clientX, y: e.clientY });
          }}
          onWheel={(e) => {
            if (e.deltaY > 0) {
              goToNext();
            } else {
              goToPrevious();
            }
          }}
        >
          <Chessground
            coordinates={false}
            viewOnly={true}
            drawable={{
              autoShapes: [...chooserArrows(choice), ...node.shapes],
              brushes: continuationBrushes,
            }}
            fen={fen}
            orientation={orientation}
          />
        </Box>
      </BoardFrame>
      {menuPoint && (
        <PointerContextMenu
          key={`${menuPoint.x}:${menuPoint.y}`}
          point={menuPoint}
          onClose={() => setMenuPoint(null)}
        >
          <Menu.Item
            leftSection={<ArrowUpDown size="0.875rem" />}
            onClick={() => onFlip(orientation === "black" ? "white" : "black")}
          >
            {t("Board.Preview.FlipBoard")}
          </Menu.Item>
          <Menu.Item
            leftSection={<Copy size="0.875rem" />}
            rightSection={
              <Text size="xs" c="dimmed">
                {formatKeymap(keyMap.COPY_PGN.keys)}
              </Text>
            }
            onClick={() => void copyPgn()}
          >
            {t("Board.Action.CopyPgn")}
          </Menu.Item>
          <Menu.Item leftSection={<Copy size="0.875rem" />} onClick={() => void copyFen()}>
            {t("Board.Preview.CopyFen")}
          </Menu.Item>
        </PointerContextMenu>
      )}
    </>
  );
}

export default GamePreviewWrapper;
