import { Button, Group, NumberInput, Stack, Text } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import {
  BoxSelect,
  ChevronLeft,
  ChevronRight,
  MoveHorizontal,
  RectangleVertical,
  Search,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useSetAtom } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BookDiagram, BookHit, BookInfo, BookMoves, BookPage, PageBox } from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { errorUnlessCancelled, isMissingOrReplacedFile } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { recordRecentBookAtom } from "@/state/atoms";
import { bookPageEntry } from "@/state/bookPages";
import type { BookFit, BookView } from "@/state/bookView";
import type { TabBook } from "@/state/workspaceTypes";
import { effectivePage, needsNextPage, type PageArea } from "@/utils/book";
import { zoomStep } from "@/utils/bookLayout";
import type { Tab } from "@/utils/tabs";
import { bookFailureMessage } from "./bookFailure";
import { BookAnalyse } from "./BookAnalyse";
import { BookContents } from "./BookContents";
import { BookReadError, type PickedDiagram, type ReadBookMoves } from "./BookDiagramDialog";
import { BookPageList } from "./BookPageList";
import { BookSearchBar } from "./BookSearchBar";
import { BookSinglePage } from "./BookSinglePage";
import type { BookMark, BookPagesView } from "./bookPagesView";
import { cropDiagramPicture } from "./cropPicture";
import { type BookSearchState, useBookSearch } from "./useBookSearch";
import { useBookView } from "./useBookView";
import classes from "./BookPanel.module.css";

/** Where a picked diagram is: its page, its box and the rendered page it was cut from. */
type DiagramSource = { page: number; area: PageArea; picture: string };

/** Every hit of a search by its page. */
function marksOf(state: BookSearchState): ReadonlyMap<number, readonly BookMark[]> {
  const marks = new Map<number, BookMark[]>();
  if (state.status !== "done") return marks;
  for (const [index, hit] of state.found.hits.entries()) {
    const onPage = marks.get(hit.page) ?? [];
    marks.set(hit.page, onPage);
    onPage.push(...hit.areas.map((area) => ({ area, current: index === state.current })));
  }
  return marks;
}

/**
 * The open book: the toolbar, its pages as one whole page or as a list, and what a picked diagram
 * leads to.
 */
export function BookPages({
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
  const { ref: boxRef, width, height } = useElementSize();
  const recordRecentBook = useSetAtom(recordRecentBookAtom);
  const pageRef = useRef(effectivePage(book.page, pageCount));
  const record = useCallback(
    (view: BookView) =>
      recordRecentBook({
        handle: info.handle,
        title: info.title,
        page: pageRef.current,
        pageCount,
        view,
      }),
    [info.handle, info.title, pageCount, recordRecentBook],
  );
  const { view, setFit, setZoom, wheelZoomBy } = useBookView(book, setTab, record);
  // The page the player is on: the tab's, or the one the list has scrolled to.
  const [listPage, setListPage] = useState(() => effectivePage(book.page, pageCount));
  const pageInView = view.fit === "page" ? effectivePage(book.page, pageCount) : listPage;
  const pagesRef = useRef<BookPagesView>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<{ diagram: PickedDiagram; source: DiagramSource } | null>(
    null,
  );
  const [regionNotice, setRegionNotice] = useState<string | null>(null);
  const regionControllerRef = useRef<AbortController | null>(null);

  const setPage = useCallback(
    (page: number) =>
      setTab((current) =>
        current.book && current.book.page !== page
          ? { ...current, book: { ...current.book, page } }
          : current,
      ),
    [setTab],
  );
  const onListPage = useCallback(
    (page: number) => {
      setListPage(page);
      setPage(page);
    },
    [setPage],
  );
  const goTo = useCallback(
    (page: number, area?: PageArea) => pagesRef.current?.goTo(effectivePage(page, pageCount), area),
    [pageCount],
  );

  const storedView = book.view;
  useEffect(() => {
    pageRef.current = pageInView;
    if (storedView) record(storedView);
  }, [pageInView, record, storedView]);

  const showHit = useCallback((hit: BookHit) => goTo(hit.page, hit.areas[0]), [goTo]);
  const search = useBookSearch({
    handle: book.handle,
    pageInView,
    onShow: showHit,
    onUnavailable,
  });
  const marks = useMemo(() => marksOf(search.state), [search.state]);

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
        notifyUnlessCancelled(t("Common.Error"), error, undefined, t("Book.Unreadable"));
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
        else setRegionNotice(bookFailureMessage(error, t));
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

  const zoomIn = zoomStep(view.zoom, 1);
  const zoomOut = zoomStep(view.zoom, -1);
  const fitAction = (fit: BookFit) => ({
    variant: view.fit === fit ? ("light" as const) : ("default" as const),
    pressed: view.fit === fit,
    onClick: () => {
      // The list goes on at the page the single page shows.
      if (view.fit !== fit) setListPage(pageInView);
      setFit(fit);
    },
  });
  const shared = {
    ref: pagesRef,
    tabId,
    book,
    ratios: info.pageRatios,
    box: { width, height },
    zoom: view.zoom,
    selecting,
    marks,
    onWheelZoom: wheelZoomBy,
    onPickDiagram: pickDiagram,
    onRegion: recognizeRegion,
    onUnavailable,
  };

  return (
    <Stack gap={0} h="100%" className={classes.panel} data-testid="book-panel">
      <Group gap="xs" p="xs" className={classes.toolbar}>
        <Group gap="xs" wrap="nowrap">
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
        </Group>
        <Group gap="xs" wrap="nowrap">
          <BookContents
            handle={book.handle}
            pageInView={pageInView}
            onPage={goTo}
            onUnavailable={onUnavailable}
          />
          <IconAction
            label={t("Book.Search.Open")}
            variant={search.opened ? "light" : "default"}
            pressed={search.opened}
            onClick={search.toggle}
          >
            <Search size="1rem" />
          </IconAction>
        </Group>
        <Group gap="xs" wrap="nowrap">
          <IconAction
            label={t("Book.ZoomOut")}
            variant="default"
            disabled={zoomOut === null}
            onClick={() => zoomOut !== null && setZoom(zoomOut)}
          >
            <ZoomOut size="1rem" />
          </IconAction>
          <IconAction
            label={t("Book.ZoomIn")}
            variant="default"
            disabled={zoomIn === null}
            onClick={() => zoomIn !== null && setZoom(zoomIn)}
          >
            <ZoomIn size="1rem" />
          </IconAction>
          <IconAction
            label={t("Book.FitPage")}
            detail={t("Book.FitPageDetail")}
            {...fitAction("page")}
          >
            <RectangleVertical size="1rem" />
          </IconAction>
          <IconAction
            label={t("Book.FitWidth")}
            detail={t("Book.FitWidthDetail")}
            {...fitAction("width")}
          >
            <MoveHorizontal size="1rem" />
          </IconAction>
        </Group>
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
      {search.opened && <BookSearchBar search={search} />}
      {selecting && (
        <Text size="xs" px="xs" pb={4} c="dimmed" data-testid="book-select-hint">
          {regionNotice ?? t("Book.SelectDiagramHint")}
        </Text>
      )}
      <div ref={boxRef} className={classes.view}>
        {view.fit === "page" ? (
          <BookSinglePage {...shared} page={pageInView} onPage={setPage} />
        ) : (
          <BookPageList {...shared} page={listPage} onPage={onListPage} />
        )}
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
