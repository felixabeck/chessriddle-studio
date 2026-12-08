import { Button, Group, Loader, NumberInput, Stack, Text } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import { useStore as useJotaiStore } from "jotai";
import { BoxSelect, ChevronLeft, ChevronRight } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import type { BookDiagram, BookInfo, BookMoves, BookPage, PageBox } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { IconAction } from "@/components/common/IconAction";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import ConfirmChangesModal from "@/components/tabs/ConfirmChangesModal";
import { errorUnlessCancelled, isMissingOrReplacedFile, normalizeError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { tabsAtom } from "@/state/atoms";
import {
  abortBookPageLoads,
  abortDistantBookPages,
  bookPageEntry,
  bookPagesVersion,
  disposeBookPages,
  forgetBookInfo,
  rememberBookInfo,
  rememberedBookInfo,
  requestBookPage,
  subscribeBookPages,
} from "@/state/bookPages";
import { useOwnerTab } from "@/state/tabScope";
import type { TabBook } from "@/state/workspaceTypes";
import { bookMovesPgn, dragArea, effectivePage, needsNextPage, type PageArea } from "@/utils/book";
import { parsePGN } from "@/utils/chess";
import { pickBook } from "@/utils/openBook";
import { replaceTabGame, type Tab } from "@/utils/tabs";
import { defaultTree, type TreeState } from "@/utils/treeReducer";
import {
  BookDiagramDialog,
  BookReadError,
  type PickedDiagram,
  type ReadBookMoves,
} from "./BookDiagramDialog";
import { cropDiagramPicture } from "./cropPicture";
import classes from "./BookPanel.module.css";

/** Room between two pages, in pixels. */
const PAGE_GAP = 8;
/** Pages rendered beyond the ones in view, above and below. */
const OVERSCAN = 2;

/** Where a picked diagram is: its page, its box and the rendered page it was cut from. */
type DiagramSource = { page: number; area: PageArea; picture: string };

type InfoState =
  | { status: "loading" }
  | { status: "ready"; info: BookInfo }
  | { status: "unavailable" }
  | { status: "failed"; message: string };

/**
 * The Book panel: the chess book open in this tab beside its board (feedback sheet row 2). It reads
 * the book's description, shows its pages, outlines the diagrams found on them, and puts a clicked
 * diagram's position on this tab's board after the player confirms it.
 */
export default function BookPanel() {
  const [tab, setTab] = useOwnerTab();
  const book = tab?.book;
  if (!tab || !book) return null;
  return <BookReader key={book.handle.id.id} tab={tab} book={book} setTab={setTab} />;
}

function BookReader({
  tab,
  book,
  setTab,
}: {
  tab: Tab;
  book: TabBook;
  setTab: (update: Tab | ((tab: Tab) => Tab)) => boolean;
}) {
  const { t } = useTranslation();
  const [infoState, setInfoState] = useState<InfoState>(() => {
    const remembered = rememberedBookInfo(book.handle);
    return remembered ? { status: "ready", info: remembered } : { status: "loading" };
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (infoState.status !== "loading") return;
    const controller = new AbortController();
    tauri.bookInfo(book.handle, { signal: controller.signal }).then(
      (info) => {
        if (controller.signal.aborted) return;
        rememberBookInfo(info);
        setInfoState({ status: "ready", info });
      },
      (error: unknown) => {
        if (controller.signal.aborted || errorUnlessCancelled(error) === null) return;
        setInfoState(
          isMissingOrReplacedFile(error)
            ? { status: "unavailable" }
            : { status: "failed", message: normalizeError(error).message },
        );
      },
    );
    return () => controller.abort();
    // `attempt` reruns the read after "Try again".
  }, [book.handle, infoState.status, attempt]);

  // "Open again…" stops with the panel.
  const openAgainRef = useRef<AbortController | null>(null);
  useEffect(() => () => openAgainRef.current?.abort(), []);
  const openAgain = useCallback(async () => {
    openAgainRef.current?.abort();
    const controller = new AbortController();
    openAgainRef.current = controller;
    try {
      const { info } = await pickBook(controller.signal);
      if (controller.signal.aborted) return;
      // Pages kept from before, a failed one included, belong to the file that went away. The
      // same file picked again keeps its handle, so this reader stays and shows it at once.
      disposeBookPages(tab.value);
      setInfoState({ status: "ready", info });
      setTab((current) =>
        current.book
          ? {
              ...current,
              book: {
                handle: info.handle,
                page: effectivePage(current.book.page, info.pageRatios.length),
              },
            }
          : current,
      );
    } catch (error) {
      if (!controller.signal.aborted) notifyUnlessCancelled(t("Common.Error"), error);
    }
  }, [setTab, t, tab.value]);

  const onUnavailable = useCallback(() => {
    forgetBookInfo(book.handle);
    setInfoState({ status: "unavailable" });
  }, [book.handle]);

  if (infoState.status === "loading") {
    return (
      <Group p="md" gap="xs" role="status">
        <Loader size="sm" aria-hidden />
        <Text size="sm">{t("Book.Loading")}</Text>
      </Group>
    );
  }
  if (infoState.status === "unavailable") {
    return (
      <Stack p="md" gap="xs" data-testid="book-unavailable">
        <Text size="sm">{t("Book.Unavailable")}</Text>
        <Group>
          <Button size="xs" onClick={() => void openAgain()}>
            {t("Book.OpenAgain")}
          </Button>
        </Group>
      </Stack>
    );
  }
  if (infoState.status === "failed") {
    return (
      <Stack p="md" gap="xs" data-testid="book-failed">
        <Text size="sm" c="danger" role="alert">
          {infoState.message}
        </Text>
        <Group>
          <Button
            size="xs"
            variant="default"
            onClick={() => {
              setAttempt((value) => value + 1);
              setInfoState({ status: "loading" });
            }}
          >
            {t("Book.TryAgain")}
          </Button>
        </Group>
      </Stack>
    );
  }
  return (
    <BookPages
      tab={tab}
      book={book}
      info={infoState.info}
      setTab={setTab}
      onUnavailable={onUnavailable}
    />
  );
}

/** Cumulative top offsets of every page (and the total height at the end). */
function pageOffsets(ratios: readonly number[], width: number): number[] {
  const offsets = [0];
  for (const ratio of ratios) {
    const height = width / (ratio > 0 ? ratio : 1);
    offsets.push(offsets[offsets.length - 1]! + height + PAGE_GAP);
  }
  return offsets;
}

/** The 1-based page whose span holds `y`. */
function pageAt(offsets: readonly number[], y: number): number {
  let low = 0;
  let high = offsets.length - 2;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (offsets[mid]! <= y) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

function BookPages({
  tab,
  book,
  info,
  setTab,
  onUnavailable,
}: {
  tab: Tab;
  book: TabBook;
  info: BookInfo;
  setTab: (update: Tab | ((tab: Tab) => Tab)) => boolean;
  onUnavailable: () => void;
}) {
  const { t } = useTranslation();
  const tabId = tab.value;
  const pageCount = info.pageRatios.length;
  const { ref: sizeRef, width } = useElementSize();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewHeight, setViewHeight] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<{ diagram: PickedDiagram; source: DiagramSource } | null>(
    null,
  );
  const [regionNotice, setRegionNotice] = useState<string | null>(null);
  const regionControllerRef = useRef<AbortController | null>(null);
  const pageWidth = Math.max(0, width - 2);
  const offsets = useMemo(
    () => pageOffsets(info.pageRatios, pageWidth),
    [info.pageRatios, pageWidth],
  );
  useSyncExternalStore(subscribeBookPages, bookPagesVersion);

  const firstVisible = pageWidth > 0 ? pageAt(offsets, scrollTop) : 1;
  const lastVisible = pageWidth > 0 ? pageAt(offsets, scrollTop + Math.max(viewHeight, 1)) : 1;
  const pageInView = pageWidth > 0 ? pageAt(offsets, scrollTop + viewHeight / 3) : 1;

  // Opening: scroll to the stored page once the pages have their size. `placed` turns true in the
  // same update as the scroll position, so the page in view is never read from before it.
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    if (placed || pageWidth <= 0 || !scrollRef.current) return;
    const target = effectivePage(book.page, pageCount);
    scrollRef.current.scrollTop = offsets[target - 1] ?? 0;
    setScrollTop(scrollRef.current.scrollTop);
    setPlaced(true);
  }, [book.page, offsets, pageCount, pageWidth, placed]);

  // Load the pages in view and their neighbours; stop loading those far away.
  useEffect(() => {
    if (pageWidth <= 0) return;
    for (
      let page = Math.max(1, firstVisible - 1);
      page <= Math.min(pageCount, lastVisible + 1);
      page++
    ) {
      requestBookPage(tabId, book.handle, page);
    }
    abortDistantBookPages(tabId, pageInView);
  }, [book.handle, firstVisible, lastVisible, pageCount, pageInView, pageWidth, tabId]);

  useEffect(() => () => abortBookPageLoads(tabId), [tabId]);

  // The page in view goes to the tab when it changes (a page boundary, not every scrolled pixel),
  // so a quit or a crash keeps it. A stored page past the book's end stays as it is while the
  // last page is shown for it.
  useEffect(() => {
    if (!placed || pageInView === effectivePage(book.page, pageCount)) return;
    setTab((current) =>
      current.book && current.book.page !== pageInView
        ? { ...current, book: { ...current.book, page: pageInView } }
        : current,
    );
  }, [book.page, pageCount, pageInView, placed, setTab]);

  const goTo = useCallback(
    (page: number) => {
      const target = effectivePage(page, pageCount);
      if (scrollRef.current) scrollRef.current.scrollTop = offsets[target - 1] ?? 0;
    },
    [offsets, pageCount],
  );

  // A missing or replaced book seen by any page load leads to "Open again…".
  let bookGone = false;
  for (let page = firstVisible; page <= lastVisible && !bookGone; page++) {
    const entry = bookPageEntry(tabId, book.handle, page);
    bookGone = entry?.status === "failed" && isMissingOrReplacedFile(entry.error);
  }
  useEffect(() => {
    if (bookGone) onUnavailable();
  }, [bookGone, onUnavailable]);

  const pickDiagram = useCallback(
    async (
      rendered: BookPage,
      page: number,
      diagram: Pick<BookDiagram, "placement" | "confidence">,
      area: PageArea,
    ) => {
      try {
        const picture = await cropDiagramPicture(rendered.picture, area);
        setPicked({
          diagram: { placement: diagram.placement, confidence: diagram.confidence, picture },
          source: { page, area, picture: rendered.picture },
        });
      } catch (error) {
        notifyUnlessCancelled(t("Common.Error"), error);
      }
    },
    [t],
  );

  const recognizeRegion = useCallback(
    async (rendered: BookPage, page: number, area: PageBox) => {
      regionControllerRef.current?.abort();
      const controller = new AbortController();
      regionControllerRef.current = controller;
      setRegionNotice(null);
      try {
        const reading = await tauri.bookRecognizeRegion(book.handle, page, area, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (reading.status === "noDiagram") {
          setRegionNotice(t("Book.NoDiagramInBox"));
          return;
        }
        setSelecting(false);
        await pickDiagram(rendered, page, reading.diagram, reading.diagram.area);
      } catch (error) {
        if (controller.signal.aborted || errorUnlessCancelled(error) === null) return;
        if (isMissingOrReplacedFile(error)) onUnavailable();
        else setRegionNotice(normalizeError(error).message);
      } finally {
        if (regionControllerRef.current === controller) regionControllerRef.current = null;
      }
    },
    [book.handle, onUnavailable, pickDiagram, t],
  );

  // The pages for a reading of the book's moves: the diagram's page and, when the diagram ends low
  // on it, the next one. A book gone meanwhile leads to "Open again…"; any other failure of the
  // next page reads with the diagram's page alone.
  const readMoves = useCallback(
    async (
      source: DiagramSource,
      target: Parameters<ReadBookMoves>[0],
      fen: string,
      signal: AbortSignal,
    ): Promise<BookMoves> => {
      const pages = [source.picture];
      if (needsNextPage(source.area, source.page, pageCount)) {
        try {
          const cached = bookPageEntry(tabId, book.handle, source.page + 1);
          const next =
            cached?.status === "ready"
              ? cached.page
              : await tauri.bookRenderPage(book.handle, source.page + 1, { signal });
          pages.push(next.picture);
        } catch (error) {
          if (signal.aborted || errorUnlessCancelled(error) === null) {
            throw new BookReadError("");
          }
          if (isMissingOrReplacedFile(error)) {
            onUnavailable();
            throw new BookReadError(t("Book.Unavailable"));
          }
        }
      }
      return tauri.coachReadBookMoves({ ...target, pages, diagram: source.area, fen }, { signal });
    },
    [book.handle, onUnavailable, pageCount, t, tabId],
  );

  // Leaving the selection mode, or the panel, ends a running box reading.
  useEffect(() => {
    if (selecting) return;
    regionControllerRef.current?.abort();
    regionControllerRef.current = null;
    setRegionNotice(null);
  }, [selecting]);
  useEffect(() => () => regionControllerRef.current?.abort(), []);

  const from = Math.max(1, firstVisible - OVERSCAN);
  const to = Math.min(pageCount, lastVisible + OVERSCAN);
  const topSpace = offsets[from - 1] ?? 0;
  const bottomSpace = (offsets[pageCount] ?? 0) - (offsets[to] ?? 0);

  return (
    <Stack gap={0} h="100%" className={classes.panel} data-testid="book-panel">
      <Group gap="xs" p="xs" wrap="nowrap" className={classes.toolbar}>
        <IconAction
          label={t("Book.PreviousPage")}
          variant="default"
          disabled={pageInView <= 1}
          onClick={() => goTo(pageInView - 1)}
        >
          <ChevronLeft size="1rem" />
        </IconAction>
        <NumberInput
          size="xs"
          w="5rem"
          min={1}
          max={pageCount}
          value={pageInView}
          onChange={(value) => {
            if (typeof value === "number") goTo(value);
          }}
          aria-label={t("Book.PageNumber")}
          data-testid="book-page-number"
        />
        <Text size="sm" c="dimmed" style={{ whiteSpace: "nowrap" }}>
          {t("Book.PageOf", { total: pageCount })}
        </Text>
        <IconAction
          label={t("Book.NextPage")}
          variant="default"
          disabled={pageInView >= pageCount}
          onClick={() => goTo(pageInView + 1)}
        >
          <ChevronRight size="1rem" />
        </IconAction>
        <Button
          size="xs"
          ml="auto"
          variant={selecting ? "filled" : "default"}
          leftSection={<BoxSelect size="0.875rem" aria-hidden />}
          onClick={() => setSelecting((value) => !value)}
          aria-pressed={selecting}
          data-testid="book-select-diagram"
        >
          {t("Book.SelectDiagram")}
        </Button>
      </Group>
      {selecting && (
        <Text size="xs" px="xs" pb={4} c="dimmed" data-testid="book-select-hint">
          {regionNotice ?? t("Book.SelectDiagramHint")}
        </Text>
      )}
      <div
        ref={(element) => {
          scrollRef.current = element;
          sizeRef.current = element;
        }}
        className={classes.scroller}
        onScroll={(event) => {
          setScrollTop(event.currentTarget.scrollTop);
          setViewHeight(event.currentTarget.clientHeight);
        }}
        data-testid="book-pages"
      >
        <ViewHeight onHeight={setViewHeight} target={scrollRef} />
        <div style={{ height: topSpace }} />
        {Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index).map(
          (page) => (
            <BookPageView
              key={page}
              tabId={tabId}
              book={book}
              page={page}
              width={pageWidth}
              ratio={info.pageRatios[page - 1] ?? 1}
              selecting={selecting}
              onPickDiagram={pickDiagram}
              onRegion={recognizeRegion}
            />
          ),
        )}
        <div style={{ height: bottomSpace }} />
      </div>
      {picked && (
        <BookAnalyse
          tab={tab}
          diagram={picked.diagram}
          readMoves={(target, fen, signal) => readMoves(picked.source, target, fen, signal)}
          onDone={() => setPicked(null)}
        />
      )}
    </Stack>
  );
}

/** Reports the scroll area's height when it first has one and when the window resizes. */
function ViewHeight({
  onHeight,
  target,
}: {
  onHeight: (height: number) => void;
  target: { current: HTMLDivElement | null };
}) {
  useEffect(() => {
    const element = target.current;
    if (!element) return;
    onHeight(element.clientHeight);
    const observer = new ResizeObserver(() => onHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, [onHeight, target]);
  return null;
}

function BookPageView({
  tabId,
  book,
  page,
  width,
  ratio,
  selecting,
  onPickDiagram,
  onRegion,
}: {
  tabId: string;
  book: TabBook;
  page: number;
  width: number;
  ratio: number;
  selecting: boolean;
  onPickDiagram: (rendered: BookPage, page: number, diagram: BookDiagram, area: PageArea) => void;
  onRegion: (rendered: BookPage, page: number, area: PageBox) => void;
}) {
  const { t } = useTranslation();
  const entry = bookPageEntry(tabId, book.handle, page);
  const height = width / (ratio > 0 ? ratio : 1);
  const [drag, setDrag] = useState<{
    start: { x: number; y: number };
    end: { x: number; y: number };
  } | null>(null);

  const point = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  return (
    <div
      className={classes.page}
      style={{ width, height, marginBottom: PAGE_GAP }}
      data-book-page={page}
    >
      {entry?.status === "ready" ? (
        <>
          <img
            src={entry.page.picture}
            alt={t("Book.PageAlt", { page })}
            className={classes.picture}
            draggable={false}
          />
          {!selecting &&
            entry.page.diagrams.map((diagram, index) => (
              <button
                type="button"
                key={index}
                className={classes.diagram}
                style={areaStyle(diagram.area)}
                aria-label={t("Book.OpenDiagram")}
                onClick={() => onPickDiagram(entry.page, page, diagram, diagram.area)}
                data-testid="book-diagram"
              />
            ))}
          {selecting && (
            <div
              className={classes.selectLayer}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                const start = point(event);
                setDrag({ start, end: start });
              }}
              onPointerMove={(event) => {
                if (drag) setDrag({ ...drag, end: point(event) });
              }}
              onPointerUp={(event) => {
                if (!drag) return;
                const area = dragArea(drag.start, point(event), width, height);
                setDrag(null);
                if (area) onRegion(entry.page, page, area);
              }}
              // A drag the system takes away (focus lost, a gesture) leaves no box behind.
              onPointerCancel={() => setDrag(null)}
              data-testid="book-select-layer"
            >
              {drag && (
                <div
                  className={classes.dragBox}
                  style={{
                    left: Math.min(drag.start.x, drag.end.x),
                    top: Math.min(drag.start.y, drag.end.y),
                    width: Math.abs(drag.end.x - drag.start.x),
                    height: Math.abs(drag.end.y - drag.start.y),
                  }}
                />
              )}
            </div>
          )}
        </>
      ) : entry?.status === "failed" ? (
        <Stack className={classes.placeholder} gap="xs" align="center" justify="center">
          <Text size="sm" c="danger" role="alert">
            {normalizeError(entry.error).message}
          </Text>
          <Button
            size="xs"
            variant="default"
            onClick={() => requestBookPage(tabId, book.handle, page, { force: true })}
          >
            {t("Book.TryAgain")}
          </Button>
        </Stack>
      ) : (
        <div className={classes.placeholder}>
          <Loader size="sm" aria-label={t("Book.LoadingPage", { page })} />
        </div>
      )}
    </div>
  );
}

function areaStyle(area: PageArea) {
  const percent = (value: number) => `${value / 10}%`;
  return {
    left: percent(area.x0),
    top: percent(area.y0),
    width: percent(area.x1 - area.x0),
    height: percent(area.y1 - area.y0),
  };
}

/**
 * The dialog for a picked diagram and what "Analyse" does: replace this tab's game with a new
 * unsaved game from the confirmed position, after asking about unsaved changes. The tab keeps its
 * book and its selected panel.
 */
function BookAnalyse({
  tab,
  diagram,
  readMoves,
  onDone,
}: {
  tab: Tab;
  diagram: PickedDiagram;
  readMoves: ReadBookMoves;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const jotaiStore = useJotaiStore();
  const treeStore = useContext(TreeStateContext)!;
  const [confirm, setConfirm] = useState<TreeState | null>(null);
  const [analysing, setAnalysing] = useState(false);
  const mountedRef = useRef(true);
  // Parsing the book's moves stops when the dialog goes away.
  const parseRef = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      mountedRef.current = false;
      parseRef.current?.abort();
    },
    [],
  );

  const replace = useCallback(
    (tree: TreeState) => {
      const owner = jotaiStore.get(tabsAtom).find((candidate) => candidate.value === tab.value);
      if (!owner) return;
      const snapshot = treeStore.getState();
      const result = replaceTabGame({
        store: jotaiStore,
        owner,
        treeStore,
        snapshot: { root: snapshot.root, headers: snapshot.headers },
        tree,
        successor: (current) => ({ name: current.name, gameOrigin: { kind: "none" } }),
        isCurrent: () => mountedRef.current,
      });
      setAnalysing(false);
      if (result.kind === "committed") onDone();
    },
    [jotaiStore, onDone, tab.value, treeStore],
  );

  // The new game goes on the board, after the question about unsaved changes when there are any.
  const analyse = useCallback(
    (tree: TreeState) => {
      setAnalysing(true);
      if (treeStore.getState().dirty) setConfirm(tree);
      else replace(tree);
    },
    [replace, treeStore],
  );

  const analyseMoves = useCallback(
    async (moves: BookMoves) => {
      parseRef.current?.abort();
      const controller = new AbortController();
      parseRef.current = controller;
      setAnalysing(true);
      try {
        const pgn = bookMovesPgn(moves, (list) => t("Book.UnclearMoves", { moves: list }));
        const tree = await parsePGN(pgn, undefined, { signal: controller.signal });
        if (!controller.signal.aborted) analyse(tree);
      } catch (error) {
        if (controller.signal.aborted) return;
        setAnalysing(false);
        notifyUnlessCancelled(t("Common.Error"), error);
      }
    },
    [analyse, t],
  );

  return (
    <>
      <BookDiagramDialog
        diagram={diagram}
        onClose={onDone}
        analysing={analysing}
        onAnalyse={(fen) => analyse(defaultTree(fen))}
        readMoves={readMoves}
        onAnalyseMoves={(moves) => void analyseMoves(moves)}
      />
      <ConfirmChangesModal
        pendingClose={confirm !== null ? { tabId: tab.value, store: treeStore } : null}
        tab={tab}
        onCancel={() => {
          setConfirm(null);
          setAnalysing(false);
        }}
        onDiscard={() => {
          const tree = confirm;
          setConfirm(null);
          if (tree !== null) replace(tree);
        }}
        onSaved={() => {
          const tree = confirm;
          setConfirm(null);
          if (tree !== null) replace(tree);
        }}
      />
    </>
  );
}
