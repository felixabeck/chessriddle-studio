import { Button, Group, Switch, Text, TextInput, Tooltip } from "@mantine/core";
import { COLORS, type Color } from "chessops";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ImagePlus,
  Maximize2,
  Minimize2,
  Search,
} from "lucide-react";
import {
  type CSSProperties,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useSetAtom } from "jotai";
import { useStore } from "zustand";
import type { FideGameTarget } from "@/components/common/FideInfo";
import { FidePlayerDialogs } from "@/components/common/FidePlayerDialogs";
import { TimeControlField } from "@/components/common/GameInfo";
import IconAction from "@/components/common/IconAction";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { useScoresheetErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  cacheStoredScoresheetPhotos,
  clearUnsavedScoresheetPhotos,
  formatScoresheetIntakeCounts,
  formatScoresheetIntakeError,
  scoresheetCopyBlankTimesAtom,
  scoresheetTimeControlPickAtom,
  setUnsavedScoresheetPhotos,
  useResolvedScoresheetPhotos,
} from "@/state/scoresheetPhotos";
import { useOwnerTabId } from "@/state/tabScope";
import { resolveTimeControlTag } from "@/utils/clock";
import { formatNumberedMove, numberMoves } from "@/utils/format";
import { localePieceLetters } from "@/utils/moveNotation";
import {
  findScoresheetCell,
  findScoresheetStuckMove,
  getScoresheetPhotoIds,
  matchTypedCorrection,
  planScoresheetContinuation,
  rankScoresheetCorrections,
  SCORESHEET_LAYOUT_SCALE,
  scoresheetLayoutMatchesPhotos,
  type ScoresheetCell,
  withScoresheetPhotoIds,
} from "@/utils/scoresheet";
import { eventNameClasses } from "@/utils/timeControl";
import {
  countMainPly,
  deriveScoresheetRemaining,
  getMainLineUnsurePaths,
  getNodeAtPath,
  type GameHeaders,
} from "@/utils/treeReducer";
import classes from "./ScoresheetPhotoPanel.module.css";

/** Formats remaining sheet tokens starting at `nextPly` into numbered move text. */
export function formatScoresheetRemainingTokens(
  nextPly: number,
  tokens: readonly string[],
  initialHalfMoves = 0,
  formatSan: (san: string) => string = (san) => san,
): string {
  return numberMoves(tokens, initialHalfMoves + nextPly)
    .map((move) => formatNumberedMove(move, formatSan))
    .join(" ");
}

/**
 * Picks the next or previous main-line unsure path relative to `position`, wrapping around.
 * Returns `null` when `unsurePaths` is empty.
 */
export function adjacentUnsurePath(
  unsurePaths: readonly number[][],
  position: readonly number[],
  direction: "previous" | "next",
): number[] | null {
  if (unsurePaths.length === 0) return null;
  const firstDeviation = position.findIndex((index) => index !== 0);
  const onMainLine = firstDeviation === -1;
  const mainDepth = onMainLine ? position.length : firstDeviation;

  if (direction === "next") {
    return unsurePaths.find((path) => path.length > mainDepth) ?? unsurePaths[0];
  }
  for (let i = unsurePaths.length - 1; i >= 0; i--) {
    const ply = unsurePaths[i].length;
    if (onMainLine ? ply < mainDepth : ply <= mainDepth) return unsurePaths[i];
  }
  return unsurePaths[unsurePaths.length - 1];
}

/** How many suggested moves the stop notice offers at once. */
const CORRECTION_SUGGESTIONS = 6;

/**
 * The stop notice's fix: the legal moves most like the misread one, and a field that narrows them
 * to what the user types. Choosing one plays it and continues with the rest of the sheet.
 */
function ScoresheetStopFix({ fen, token }: { fen: string; token: string }) {
  const { t, i18n } = useTranslation();
  const formatSan = useFormatSan();
  const store = useContext(TreeStateContext)!;
  const fixScoresheetStop = useStore(store, (s) => s.fixScoresheetStop);
  const [typed, setTyped] = useState("");
  const language = i18n.resolvedLanguage || i18n.language;
  const ranked = useMemo(() => rankScoresheetCorrections(fen, token), [fen, token]);
  const {
    matches,
    exact,
    typed: hasQuery,
  } = useMemo(
    () => matchTypedCorrection(ranked, typed, localePieceLetters(language)),
    [ranked, typed, language],
  );
  // An unreadable move gives no hint to rank by, so only typing offers moves.
  const shown = token === "?" && !hasQuery ? [] : matches.slice(0, CORRECTION_SUGGESTIONS);
  // Enter plays only a move the text names unambiguously.
  const enterMove = hasQuery && (exact === 1 || matches.length === 1) ? matches[0] : undefined;

  const choose = (san: string) => {
    setTyped("");
    fixScoresheetStop(san);
  };

  return (
    <div className={classes.stopFix} data-scoresheet-stop-fix>
      <Text size="xs">{t("Scoresheet.PickCorrectMove")}</Text>
      <TextInput
        size="xs"
        value={typed}
        onChange={(event) => setTyped(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && enterMove !== undefined) choose(enterMove);
        }}
        placeholder={t("Scoresheet.TypeCorrectMove")}
        aria-label={t("Scoresheet.TypeCorrectMove")}
        data-scoresheet-correction-input
      />
      {shown.length > 0 ? (
        <Group gap={4} data-scoresheet-corrections>
          {shown.map((san) => (
            <Button
              key={san}
              size="compact-xs"
              variant="default"
              onClick={() => choose(san)}
              data-scoresheet-correction={san}
            >
              {formatSan(san)}
            </Button>
          ))}
        </Group>
      ) : (
        hasQuery && (
          <Text size="xs" c="dimmed" data-scoresheet-no-correction>
            {t("Scoresheet.NoMatchingMove")}
          </Text>
        )
      )}
      <Text size="xs" c="dimmed">
        {t("Scoresheet.FixOnBoardHint")}
      </Text>
    </div>
  );
}

interface ImageBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The drawn image's box inside the viewport's scrollable content, read from the current layout. */
function readImageBox(image: HTMLImageElement): ImageBox {
  return {
    left: image.offsetLeft,
    top: image.offsetTop,
    width: image.offsetWidth,
    height: image.offsetHeight,
  };
}

/** The marker's bounds in the viewport's scrollable content, in CSS pixels. */
function markerBounds(cell: ScoresheetCell, box: ImageBox) {
  const xs = cell.quad.map(([x]) => box.left + (x / SCORESHEET_LAYOUT_SCALE) * box.width);
  const ys = cell.quad.map(([, y]) => box.top + (y / SCORESHEET_LAYOUT_SCALE) * box.height);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}

/** Scroll offset along one axis that brings `[start, end]` fully into view, centred, or `null`. */
function scrollToReveal(scroll: number, size: number, start: number, end: number): number | null {
  if (start >= scroll && end <= scroll + size) return null;
  return Math.max(0, Math.round((start + end) / 2 - size / 2));
}

function ScoresheetPhotoPanel() {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const tabId = useOwnerTabId();
  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const headers = useStore(store, (s) => s.headers);
  const position = useStore(store, (s) => s.position);
  const review = useStore(store, (s) => s.scoresheetReview);
  const setHeaders = useStore(store, (s) => s.setHeaders);
  const goToMove = useStore(store, (s) => s.goToMove);
  const clearUnsureMark = useStore(store, (s) => s.clearUnsureMark);
  const continueScoresheet = useStore(store, (s) => s.continueScoresheet);
  const clearScoresheetLayout = useStore(store, (s) => s.clearScoresheetLayout);
  const documentId = useStore(store, (s) => s.documentId);
  const setTimeControlPick = useSetAtom(scoresheetTimeControlPickAtom);
  // A time control set while reviewing is remembered for the next sheet that has none written.
  const setReviewedTimeControl = useCallback(
    (next: GameHeaders) => {
      setHeaders(next);
      setTimeControlPick(next.time_control ?? "");
    },
    [setHeaders, setTimeControlPick],
  );
  const setCopyBlankTimes = useStore(store, (s) => s.setScoresheetCopyBlankTimes);
  const rememberCopyBlankTimes = useSetAtom(scoresheetCopyBlankTimesAtom);
  // Choosing a side's FIDE player writes the FIDE spelling of the name, and the FIDE rating at the
  // game's date only into an empty Elo: a rating already there (0, "Unrated", included) is kept.
  // The write starts from the store's current headers, not this render's.
  const fideGame = (color: Color): FideGameTarget => ({
    facts: {
      date: headers.date,
      timeControl: resolveTimeControlTag(headers, color),
      eventClasses: eventNameClasses(headers.event),
    },
    onUse: ({ name, rating }) => {
      const current = store.getState().headers;
      const eloKey = color === "white" ? "white_elo" : "black_elo";
      const elo = current[eloKey];
      const fillElo = rating !== null && (elo === undefined || elo === null);
      setHeaders(
        fillElo ? { ...current, [color]: name, [eloKey]: rating } : { ...current, [color]: name },
      );
    },
  });

  const photoIds = useMemo(() => getScoresheetPhotoIds(headers), [headers]);
  const resolved = useResolvedScoresheetPhotos(tabId, photoIds);
  const { slots, readError, storeError, retry } = resolved;

  const [fullSize, setFullSize] = useState(false);
  const [page, setPage] = useState(0);
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [intakeStatus, setIntakeStatus] = useState<string | null>(null);
  const [scrollbarInsets, setScrollbarInsets] = useState({ right: 0, bottom: 0 });
  const errorMessages = useScoresheetErrorMessages();
  const mountedRef = useRef(true);
  const tabIdRef = useRef(tabId);
  tabIdRef.current = tabId;
  const pickRequestRef = useRef(0);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [imageBox, setImageBox] = useState<ImageBox | null>(null);
  // The photo the <img> has finished loading; until it matches the shown photo, the element may
  // still carry the previous page's size.
  const [loadedPhotoUrl, setLoadedPhotoUrl] = useState<string | null>(null);
  // The side whose FIDE player is being chosen, and the tab it was opened in: switching tabs
  // closes the dialog in that same render, so its choice can never reach another tab's game.
  const [fideChoice, setFideChoice] = useState<{ tabId: string; color: Color } | null>(null);
  const fideColor = fideChoice?.tabId === tabId ? fideChoice.color : null;
  const setFideColor = (color: Color | null) =>
    setFideChoice(color === null ? null : { tabId, color });

  const measureScrollbarInsets = useCallback(() => {
    const el = viewportRef.current;
    const nextRight = el ? Math.max(0, el.offsetWidth - el.clientWidth) : 0;
    const nextBottom = el ? Math.max(0, el.offsetHeight - el.clientHeight) : 0;
    setScrollbarInsets((prev) =>
      prev.right === nextRight && prev.bottom === nextBottom
        ? prev
        : { right: nextRight, bottom: nextBottom },
    );
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    pickRequestRef.current += 1;
    setIntakeStatus(null);
    setPage(0);
    setLoadingPhotos(false);
    setFideChoice(null);
  }, [tabId]);

  const handleLoadPhotoAgain = useCallback(async () => {
    if (loadingPhotos) return;
    const ownerTab = tabIdRef.current;
    const requestId = ++pickRequestRef.current;
    setLoadingPhotos(true);
    setIntakeStatus(null);
    try {
      const batch = await tauri.scoresheetPickPhotos(t("FilePicker.ImagesAndPdf"));
      if (!mountedRef.current || pickRequestRef.current !== requestId) return;
      const pickedUrls = batch.photos.map((photo) => photo.dataUrl);
      if (pickedUrls.length > 0) {
        // The new photos were never laid out, so each outcome that installs them drops the layout.
        try {
          const ids = await tauri.scoresheetStorePhotos(pickedUrls);
          if (!mountedRef.current || pickRequestRef.current !== requestId) return;
          clearScoresheetLayout();
          cacheStoredScoresheetPhotos(ids, pickedUrls);
          clearUnsavedScoresheetPhotos(ownerTab);
          retry();
          setHeaders(withScoresheetPhotoIds(store.getState().headers, ids));
        } catch (storeCause) {
          if (!mountedRef.current || pickRequestRef.current !== requestId) return;
          clearScoresheetLayout();
          setUnsavedScoresheetPhotos(ownerTab, pickedUrls, coachErrorCode(storeCause));
        }
        setPage(0);
      }
      setIntakeStatus(formatScoresheetIntakeCounts(batch, t));
    } catch (cause) {
      if (!mountedRef.current || pickRequestRef.current !== requestId) return;
      setIntakeStatus(formatScoresheetIntakeError(cause, errorMessages));
    } finally {
      if (mountedRef.current && pickRequestRef.current === requestId) {
        setLoadingPhotos(false);
      }
    }
  }, [clearScoresheetLayout, errorMessages, loadingPhotos, retry, setHeaders, store, t]);

  const totalPages = slots.length;
  const safePage = totalPages > 0 ? Math.min(page, totalPages - 1) : 0;
  const currentSlot = totalPages > 0 ? slots[safePage] : null;
  const currentPhotoUrl = currentSlot?.status === "ok" ? currentSlot.dataUrl : null;

  const layout = review?.layout;
  const cell = useMemo(
    () =>
      layout && scoresheetLayoutMatchesPhotos(layout, photoIds)
        ? findScoresheetCell(layout, root, position)
        : null,
    [layout, photoIds, root, position],
  );
  const cellPage = cell?.page;

  // Show the page of the selected move whenever the selection changes; the page arrows stay free
  // until the next change. Declared after the tab reset above so it wins on a tab switch.
  const selectionKey = `${tabId}:${position.join(",")}`;
  const jumpedSelectionRef = useRef<string | null>(null);
  useEffect(() => {
    if (jumpedSelectionRef.current === selectionKey) return;
    jumpedSelectionRef.current = selectionKey;
    if (cellPage !== undefined) setPage(cellPage);
  }, [selectionKey, cellPage]);

  const measureImageBox = useCallback(() => {
    const image = imageRef.current;
    const next = image ? readImageBox(image) : null;
    setImageBox((prev) =>
      prev === next ||
      (prev &&
        next &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height)
        ? prev
        : next,
    );
  }, []);

  useEffect(() => {
    const measure = () => {
      measureScrollbarInsets();
      measureImageBox();
    };
    measure();
    const image = imageRef.current;
    const viewport = viewportRef.current;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (image) observer.observe(image);
    if (viewport) observer.observe(viewport);
    return () => observer.disconnect();
  }, [measureScrollbarInsets, measureImageBox, fullSize, safePage, currentPhotoUrl]);

  const markerCell =
    cell !== null && cell.page === safePage && currentPhotoUrl !== null ? cell : null;
  const imageReady =
    currentPhotoUrl !== null &&
    loadedPhotoUrl === currentPhotoUrl &&
    imageBox !== null &&
    imageBox.width > 0 &&
    imageBox.height > 0;

  // In full size, bring the marker into view when the selection, page or size mode changes, and once
  // the image has its size. Plain resizes leave the user's scroll position alone.
  const revealKey = markerCell && imageReady ? `${selectionKey}:${safePage}:${fullSize}` : null;
  const revealedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (revealKey === null) {
      // The marker left (start position, another page, uncovered move): reveal it again on return.
      revealedKeyRef.current = null;
      return;
    }
    if (revealKey === revealedKeyRef.current) return;
    const viewport = viewportRef.current;
    const image = imageRef.current;
    if (!fullSize || !viewport || !image || !markerCell) {
      revealedKeyRef.current = revealKey;
      return;
    }
    // The size-mode switch lands in this same commit, before `imageBox` is measured again, so the
    // box is read from the layout now; an image still without a size is retried on its next measure.
    const box = readImageBox(image);
    if (box.width === 0 || box.height === 0) return;
    revealedKeyRef.current = revealKey;
    const bounds = markerBounds(markerCell, box);
    const left = scrollToReveal(
      viewport.scrollLeft,
      viewport.clientWidth,
      bounds.left,
      bounds.right,
    );
    const top = scrollToReveal(
      viewport.scrollTop,
      viewport.clientHeight,
      bounds.top,
      bounds.bottom,
    );
    if (left !== null) viewport.scrollLeft = left;
    if (top !== null) viewport.scrollTop = top;
  }, [revealKey, fullSize, markerCell, imageBox]);

  const unsurePaths = useMemo(() => (review ? getMainLineUnsurePaths(root) : []), [review, root]);
  const onMainLine = position.length > 0 && position.every((index) => index === 0);
  const currentIsUnsure =
    review !== undefined && onMainLine && getNodeAtPath(root, position).unsure === true;

  const remaining = useMemo(
    () =>
      review?.stopped
        ? deriveScoresheetRemaining(review.stopped, countMainPly(root), root.halfMoves)
        : null,
    [review?.stopped, root],
  );
  const remainingText = useMemo(
    () =>
      remaining
        ? formatScoresheetRemainingTokens(
            remaining.nextPly,
            remaining.tokens,
            root.halfMoves,
            formatSan,
          )
        : "",
    [remaining, root.halfMoves, formatSan],
  );
  const stuck = useMemo(() => findScoresheetStuckMove(root, review), [root, review]);
  const continuationPlan = useMemo(
    () => planScoresheetContinuation(root, position, review),
    [root, position, review],
  );

  const jumpUnsure = (direction: "previous" | "next") => {
    const target = adjacentUnsurePath(unsurePaths, position, direction);
    if (target) goToMove(target);
  };

  const viewportStyle = {
    "--scoresheet-scrollbar-right": `${scrollbarInsets.right}px`,
    "--scoresheet-scrollbar-bottom": `${scrollbarInsets.bottom}px`,
  } as CSSProperties;

  const pageControls =
    totalPages > 1 ? (
      <div className={classes.pageOverlay} data-scoresheet-page-overlay>
        <Group gap={4} wrap="nowrap">
          <IconAction
            label={t("Scoresheet.PreviousPage")}
            size="sm"
            variant="subtle"
            disabled={safePage === 0}
            onClick={() => setPage(Math.max(0, safePage - 1))}
          >
            <ChevronLeft size="1rem" />
          </IconAction>
          <Text size="xs" fw={500} data-scoresheet-page>
            {t("Scoresheet.PageOf", { current: safePage + 1, total: totalPages })}
          </Text>
          <IconAction
            label={t("Scoresheet.NextPage")}
            size="sm"
            variant="subtle"
            disabled={safePage >= totalPages - 1}
            onClick={() => setPage(Math.min(totalPages - 1, safePage + 1))}
          >
            <ChevronRight size="1rem" />
          </IconAction>
        </Group>
      </div>
    ) : null;

  const loadPhotoAgainButton = (
    <Button
      size="xs"
      variant="default"
      leftSection={<ImagePlus size="0.875rem" />}
      loading={loadingPhotos}
      onClick={() => void handleLoadPhotoAgain()}
    >
      {t("Scoresheet.LoadPhotoAgain")}
    </Button>
  );

  return (
    <div className={classes.panel}>
      <div className={classes.photoSection}>
        {currentPhotoUrl !== null ? (
          <div className={classes.viewportFrame} style={viewportStyle}>
            <div
              ref={viewportRef}
              className={classes.viewport}
              data-scoresheet-photo-size={fullSize ? "full" : "fit"}
            >
              <img
                ref={imageRef}
                src={currentPhotoUrl}
                alt={t("Scoresheet.PhotoAlt", { number: safePage + 1 })}
                className={fullSize ? classes.imageFull : classes.imageFit}
                onLoad={(event) => {
                  setLoadedPhotoUrl(event.currentTarget.getAttribute("src"));
                  measureScrollbarInsets();
                  measureImageBox();
                }}
              />
              {markerCell && (
                <svg
                  className={classes.cellMarker}
                  style={
                    imageBox
                      ? {
                          left: imageBox.left,
                          top: imageBox.top,
                          width: imageBox.width,
                          height: imageBox.height,
                        }
                      : undefined
                  }
                  viewBox={`0 0 ${SCORESHEET_LAYOUT_SCALE} ${SCORESHEET_LAYOUT_SCALE}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  focusable="false"
                  data-scoresheet-cell-marker
                >
                  <polygon points={markerCell.quad.map(([x, y]) => `${x},${y}`).join(" ")} />
                </svg>
              )}
            </div>
            <div className={classes.enlargeOverlay} data-scoresheet-enlarge-overlay>
              <IconAction
                label={fullSize ? t("Scoresheet.FitToPanel") : t("Scoresheet.FullSize")}
                size="sm"
                variant="default"
                pressed={fullSize}
                onClick={() => setFullSize((value) => !value)}
              >
                {fullSize ? <Minimize2 size="1rem" /> : <Maximize2 size="1rem" />}
              </IconAction>
            </div>
            {pageControls}
          </div>
        ) : currentSlot?.status === "loading" ? (
          <div className={classes.emptyPhoto} data-scoresheet-loading-photo>
            <Text size="sm" c="dimmed" role="status">
              {t("Common.Loading")}
            </Text>
          </div>
        ) : currentSlot?.status === "unreadable" ? (
          <div className={classes.emptyPhoto} data-scoresheet-photo-unreadable>
            <Text size="sm" c="dimmed" role="alert">
              {readError ? errorMessages[readError] : errorMessages.photoStorage}
            </Text>
            <Group gap="xs">
              <Button size="xs" variant="default" onClick={retry}>
                {t("Common.Retry")}
              </Button>
              {loadPhotoAgainButton}
            </Group>
            {pageControls}
          </div>
        ) : (
          <div className={classes.emptyPhoto} data-scoresheet-no-photo>
            <Text size="sm" c="dimmed">
              {currentSlot?.status === "missing"
                ? t("Scoresheet.PhotoNotOnComputer")
                : t("Scoresheet.NoPhotoInMemory")}
            </Text>
            {loadPhotoAgainButton}
            {pageControls}
          </div>
        )}
        {storeError && (
          <Text size="xs" c="danger" role="alert" data-scoresheet-store-error>
            {errorMessages[storeError]}
          </Text>
        )}
        {intakeStatus && (
          <Text size="xs" c="dimmed" role="status" data-scoresheet-intake-status>
            {intakeStatus}
          </Text>
        )}
      </div>

      {review !== undefined && (
        <div className={classes.controls}>
          <Group justify="space-between" wrap="wrap" gap="xs" data-scoresheet-review-row>
            <Group gap="xs" wrap="nowrap">
              <Text size="xs" fw={500} data-scoresheet-unsure-count>
                {unsurePaths.length === 0
                  ? t("Scoresheet.AllMovesChecked")
                  : t("Scoresheet.MovesToCheck", { count: unsurePaths.length })}
              </Text>
              <IconAction
                label={t("Scoresheet.PreviousUnsure")}
                size="sm"
                disabled={unsurePaths.length === 0}
                onClick={() => jumpUnsure("previous")}
              >
                <ChevronLeft size="1rem" />
              </IconAction>
              <IconAction
                label={t("Scoresheet.NextUnsure")}
                size="sm"
                disabled={unsurePaths.length === 0}
                onClick={() => jumpUnsure("next")}
              >
                <ChevronRight size="1rem" />
              </IconAction>
            </Group>
            {unsurePaths.length > 0 && (
              <Button
                size="xs"
                variant="default"
                leftSection={<Check size="0.875rem" />}
                disabled={!currentIsUnsure}
                onClick={() => clearUnsureMark()}
              >
                {t("Scoresheet.MarkAsChecked")}
              </Button>
            )}
          </Group>

          <div className={classes.timeRow}>
            <div className={classes.timeControl} data-scoresheet-time-control>
              <TimeControlField
                documentId={documentId}
                setHeaders={setReviewedTimeControl}
                headers={headers}
                readOnly={false}
              />
            </div>
            <Tooltip
              label={t("Scoresheet.CopyBlankTimesHint")}
              multiline
              maw="16rem"
              events={{ hover: true, focus: true, touch: false }}
            >
              <div className={classes.copyBlankTimes}>
                <Switch
                  size="xs"
                  checked={review.copyBlankTimes === true}
                  onChange={(event) => {
                    const enabled = event.currentTarget.checked;
                    setCopyBlankTimes(enabled);
                    rememberCopyBlankTimes(enabled);
                  }}
                  label={t("Scoresheet.CopyBlankTimes")}
                  data-scoresheet-copy-blank-times
                />
              </div>
            </Tooltip>
          </div>

          <div className={classes.players} data-scoresheet-players>
            <Text size="xs" fw={600}>
              {t("Scoresheet.Players")}
            </Text>
            {COLORS.map((color) => {
              const name = headers[color].trim();
              const elo = color === "white" ? headers.white_elo : headers.black_elo;
              return (
                <div key={color} className={classes.playerRow} data-scoresheet-player={color}>
                  <Text size="xs" c="dimmed" className={classes.playerColor}>
                    {color === "white" ? t("Fen.White") : t("Fen.Black")}
                  </Text>
                  <Text size="xs" className={classes.playerName} data-scoresheet-player-name>
                    {name === "" ? "?" : name}
                    {elo !== undefined && elo !== null && (
                      <Text span size="xs" c="dimmed">
                        {` ${elo === 0 ? t("GameInfo.Unrated") : elo}`}
                      </Text>
                    )}
                  </Text>
                  <Button
                    size="compact-xs"
                    variant="default"
                    leftSection={<Search size="0.875rem" />}
                    aria-label={
                      color === "white"
                        ? t("Scoresheet.Players.FindWhiteInFide")
                        : t("Scoresheet.Players.FindBlackInFide")
                    }
                    onClick={() => setFideColor(color)}
                  >
                    {t("Scoresheet.Players.FindInFide")}
                  </Button>
                </div>
              );
            })}
            <FidePlayerDialogs
              openColor={fideColor}
              setOpenColor={setFideColor}
              names={{ white: headers.white, black: headers.black }}
              games={{ white: fideGame("white"), black: fideGame("black") }}
            />
          </div>

          {remaining && (
            <div className={classes.stopNotice} data-scoresheet-stop-notice>
              <Text size="xs" fw={600}>
                {stuck
                  ? stuck.color === "white"
                    ? t("Scoresheet.StoppedAtWhite", { move: stuck.moveNumber })
                    : t("Scoresheet.StoppedAtBlack", { move: stuck.moveNumber })
                  : remaining.color === "white"
                    ? t("Scoresheet.NextOnSheetWhite", { move: remaining.moveNumber })
                    : t("Scoresheet.NextOnSheetBlack", { move: remaining.moveNumber })}
              </Text>
              {stuck && (
                <Text size="xs" c="dimmed" data-scoresheet-failed-token>
                  {t("Scoresheet.CouldNotPlay", { token: formatSan(stuck.token) })}
                </Text>
              )}
              {stuck && (
                <ScoresheetStopFix
                  key={`${tabId}:${stuck.fen}:${stuck.token}`}
                  fen={stuck.fen}
                  token={stuck.token}
                />
              )}
              <Text className={classes.remainingTokens} data-scoresheet-remaining-tokens>
                {remainingText}
              </Text>
            </div>
          )}

          {continuationPlan && !(stuck && continuationPlan.kind === "after-stop") && (
            <div className={classes.continueBox} data-scoresheet-continue>
              <Text size="xs" c="dimmed">
                {t("Scoresheet.ContinueHint")}
              </Text>
              <Button
                size="xs"
                variant="default"
                onClick={continueScoresheet}
                data-scoresheet-continue-button
              >
                {t("Scoresheet.ContinueWithSheet")}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default ScoresheetPhotoPanel;
