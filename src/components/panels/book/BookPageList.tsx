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
  listPlacedAt,
  type ListPosition,
  listScrolledTo,
  PAGE_GAP,
  pageAt,
  pageInList,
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
  const [position, setPosition] = useState<ListPosition | null>(null);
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

  // Until the list is placed in the pages' present size, all that is known is the page itself.
  const placed = position?.offsets === offsets ? position : null;
  const firstVisible = placed ? pageAt(offsets, placed.top) : page;
  const lastVisible = placed ? pageAt(offsets, placed.top + Math.max(box.height, 1)) : page;
  const pageInView = placed ? pageInList(placed, box.height) : page;

  // What stays in place when the pages change their size: the point under the pointer, else the
  // middle of the view's top.
  const zoomAnchor = useRef<ViewAnchor | null>(null);
  const topAnchor = useRef<ViewAnchor>({ page: page, x: 0.5, y: 0, viewX: 0, viewY: 0 });
  const placePages = useEffectEvent(() => {
    const scroller = scrollerRef.current;
    if (!scroller || pageWidth <= 0) return;
    const anchor = zoomAnchor.current ?? { ...topAnchor.current, viewX: box.width / 2 };
    zoomAnchor.current = null;
    const target = scrollFor(anchor, placeOf(anchor.page));
    scroller.scrollLeft = target.left;
    scroller.scrollTop = target.top;
    // Another size is no scrolling: the player stays on the page they were on.
    setPosition(listPlacedAt(offsets, scroller.scrollTop, box.height, page));
  });
  // A new page size moves the pages, and a higher panel may leave no room to scroll as far.
  useLayoutEffect(() => placePages(), [offsets, box.height]);

  useVisibleBookPages({
    tabId,
    book,
    ratios,
    first: firstVisible,
    last: lastVisible,
    width: placed ? pageWidth : 0,
    onUnavailable,
  });

  // The page in view goes to the tab when it changes (a page boundary, not every scrolled pixel),
  // so a quit or a crash keeps it. A stored page past the book's end stays as it is while the
  // last page is shown for it.
  useEffect(() => {
    if (pageInView !== page) onPage(pageInView);
  }, [page, onPage, pageInView]);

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
      if (!scroller || pageWidth <= 0) return;
      const place = placeOf(target);
      if (area) {
        const { left, top } = scrollToArea(area, place, box);
        scroller.scrollLeft = left;
        scroller.scrollTop = top;
      } else {
        scroller.scrollTop = place.top;
      }
      // Near the end the page may not reach the top, so its number cannot be read from there.
      setPosition(listPlacedAt(offsets, scroller.scrollTop, box.height, target));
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
        setPosition((current) => current && listScrolledTo(current, top));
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
