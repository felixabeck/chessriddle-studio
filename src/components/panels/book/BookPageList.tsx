import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  anchorOf,
  PAGE_GAP,
  pageAt,
  pageOffsets,
  type PagePlace,
  scrollFor,
  scrollToArea,
  sizeAt,
  type ViewAnchor,
} from "@/utils/bookLayout";
import { BookPageView } from "./BookPageView";
import type { BookPagesProps } from "./bookPagesView";
import { useBookWheel } from "./useBookWheel";
import { useVisibleBookPages } from "./useVisibleBookPages";
import classes from "./BookPanel.module.css";

/** Pages rendered beyond the ones in view, above and below. */
const OVERSCAN = 2;
/** The page's border, left and right. */
const PAGE_BORDER = 2;

/** "Fit width": all pages under one another, as wide as the panel, of which only those near the view exist. */
export function BookPageList({
  ref,
  tabId,
  book,
  ratios,
  box,
  zoom,
  selecting,
  marks,
  page,
  onPage,
  onWheelZoom,
  onPickDiagram,
  onRegion,
  onUnavailable,
}: BookPagesProps & {
  /** The page in view: where the list starts, and then what it last told. */
  page: number;
  /** Told when another page comes into view. */
  onPage: (page: number) => void;
}) {
  const pageCount = ratios.length;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrollBar, setScrollBar] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  // The list always has its vertical scroll bar, so measuring it once per size is stable.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller) setScrollBar(scroller.offsetWidth - scroller.clientWidth);
  }, [box.width]);
  const room = Math.max(0, box.width - scrollBar - PAGE_BORDER);
  const pageWidth = room * zoom;
  const left = Math.max(0, (room - pageWidth) / 2) + PAGE_BORDER / 2;
  const offsets = useMemo(() => pageOffsets(ratios, pageWidth), [ratios, pageWidth]);
  const placeOf = (number: number): PagePlace => ({
    page: number,
    left,
    top: offsets[number - 1] ?? 0,
    ...sizeAt(pageWidth, ratios[number - 1]),
  });

  const firstVisible = pageWidth > 0 ? pageAt(offsets, scrollTop) : page;
  const lastVisible = pageWidth > 0 ? pageAt(offsets, scrollTop + Math.max(box.height, 1)) : page;
  const pageInView = pageWidth > 0 ? pageAt(offsets, scrollTop + box.height / 3) : page;

  // What stays in place when the pages change their size: the point under the pointer, else the
  // middle of the view's top.
  const zoomAnchor = useRef<ViewAnchor | null>(null);
  const topAnchor = useRef<ViewAnchor>({ page: page, x: 0.5, y: 0, viewX: 0, viewY: 0 });
  // Turns true in the same update as the first scroll position, so the page in view is never read
  // from before it.
  const [placed, setPlaced] = useState(false);
  const placePages = useEffectEvent(() => {
    const scroller = scrollerRef.current;
    if (!scroller || pageWidth <= 0) return;
    const anchor = zoomAnchor.current ?? { ...topAnchor.current, viewX: box.width / 2 };
    zoomAnchor.current = null;
    const target = scrollFor(anchor, placeOf(anchor.page));
    scroller.scrollLeft = target.left;
    scroller.scrollTop = target.top;
    setScrollTop(scroller.scrollTop);
    setPlaced(true);
  });
  // Only a new page size moves the pages.
  useLayoutEffect(() => placePages(), [offsets]);

  useVisibleBookPages({
    tabId,
    book,
    ratios,
    first: firstVisible,
    last: lastVisible,
    pageInView,
    width: pageWidth,
    onUnavailable,
  });

  // The page in view goes to the tab when it changes (a page boundary, not every scrolled pixel),
  // so a quit or a crash keeps it. A stored page past the book's end stays as it is while the
  // last page is shown for it.
  useEffect(() => {
    if (placed && pageInView !== page) onPage(pageInView);
  }, [page, onPage, pageInView, placed]);

  useBookWheel(scrollerRef, {
    onZoom: (pixels, pointer) => {
      const scroller = scrollerRef.current!;
      const scroll = { left: scroller.scrollLeft, top: scroller.scrollTop };
      zoomAnchor.current = anchorOf(
        placeOf(pageAt(offsets, scroll.top + pointer.y)),
        scroll,
        pointer,
      );
      if (!onWheelZoom(pixels)) zoomAnchor.current = null;
    },
  });

  useImperativeHandle(ref, () => ({
    goTo: (target, area) => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      const place = placeOf(target);
      if (!area) {
        scroller.scrollTop = place.top;
        return;
      }
      const { left, top } = scrollToArea(area, place, box);
      scroller.scrollLeft = left;
      scroller.scrollTop = top;
    },
  }));

  const from = Math.max(1, firstVisible - OVERSCAN);
  const to = Math.min(pageCount, lastVisible + OVERSCAN);
  const topSpace = offsets[from - 1] ?? 0;
  const bottomSpace = (offsets[pageCount] ?? 0) - (offsets[to] ?? 0);
  return (
    <div
      ref={scrollerRef}
      className={classes.scroller}
      style={{ overflowX: zoom > 1 ? "auto" : "hidden", overflowY: "scroll" }}
      onScroll={(event) => {
        const { scrollLeft, scrollTop: top } = event.currentTarget;
        topAnchor.current = anchorOf(
          placeOf(pageAt(offsets, top)),
          { left: scrollLeft, top },
          { x: box.width / 2, y: 0 },
        );
        setScrollTop(top);
      }}
      data-testid="book-pages"
      data-fit="width"
    >
      <div style={{ height: topSpace }} />
      {Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index).map(
        (number) => {
          const { width, height } = placeOf(number);
          return (
            <BookPageView
              key={number}
              tabId={tabId}
              book={book}
              page={number}
              width={width}
              height={height}
              style={{ marginLeft: left, marginBottom: PAGE_GAP }}
              selecting={selecting}
              marks={marks.get(number)}
              onPickDiagram={onPickDiagram}
              onRegion={onRegion}
            />
          );
        },
      )}
      <div style={{ height: bottomSpace }} />
    </div>
  );
}
