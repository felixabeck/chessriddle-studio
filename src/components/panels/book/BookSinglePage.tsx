import { useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import {
  anchorOf,
  createPageTurner,
  fittedPage,
  PAGE_MARGIN,
  type PagePlace,
  SCROLL_SLACK,
  scrollFor,
  scrollToArea,
  type ViewAnchor,
} from "@/utils/bookLayout";
import type { PageArea } from "@/utils/book";
import { BookPageView } from "./BookPageView";
import type { BookPagesProps } from "./bookPagesView";
import { useBookWheel } from "./useBookWheel";
import { useVisibleBookPages } from "./useVisibleBookPages";
import classes from "./BookPanel.module.css";

/**
 * "Fit page": one whole page, centred. The wheel turns the page; when the player has zoomed in, it
 * moves within the page first and turns at its edge.
 */
export function BookSinglePage({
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
}: BookPagesProps & { page: number; onPage: (page: number) => void }) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [turner] = useState(createPageTurner);
  const size = fittedPage(box, ratios[page - 1], zoom);
  const place: PagePlace = {
    page,
    ...size,
    left: Math.max(PAGE_MARGIN, (box.width - size.width) / 2),
    top: Math.max(PAGE_MARGIN, (box.height - size.height) / 2),
  };
  useVisibleBookPages({
    tabId,
    book,
    ratios,
    first: page,
    last: page,
    width: size.width,
    onUnavailable,
  });

  // Where the page was last scrolled to. When the page gets smaller the browser cuts the scroll
  // position to the new end, so by the time an effect reads it the old one is gone.
  const lastScroll = useRef({ left: 0, top: 0 });
  const rememberScroll = (scroller: HTMLDivElement) => {
    lastScroll.current = { left: scroller.scrollLeft, top: scroller.scrollTop };
  };

  // A page is entered at its start; turned back by the wheel at its end, and from a search at the
  // place found.
  const entry = useRef<"start" | "end" | PageArea>("start");
  const enter = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const at = entry.current;
    entry.current = "start";
    if (at === "start" || at === "end") {
      scroller.scrollTop = at === "end" ? scroller.scrollHeight : 0;
    } else {
      const target = scrollToArea(at, place, box);
      scroller.scrollLeft = target.left;
      scroller.scrollTop = target.top;
    }
    rememberScroll(scroller);
  };
  const enterPage = useEffectEvent(enter);
  // Only another page is entered; a new size of the same one keeps its place below.
  useLayoutEffect(() => enterPage(), [page]);

  // What stays in place when the page changes its size: the point under the pointer, else the
  // middle of the view's top.
  const anchor = useRef<ViewAnchor | null>(null);
  const placeBefore = useRef<(PagePlace & { viewWidth: number }) | null>(null);
  const keepPlace = useEffectEvent(() => {
    const scroller = scrollerRef.current;
    const before = placeBefore.current;
    if (!scroller || place.width <= 0) return;
    if (!before) {
      // A page wider than the panel is first seen in its middle.
      scroller.scrollLeft = Math.max(0, place.left + place.width / 2 - box.width / 2);
      rememberScroll(scroller);
      return;
    }
    if (before.page !== page) return;
    const kept =
      anchor.current ?? anchorOf(before, lastScroll.current, { x: before.viewWidth / 2, y: 0 });
    const viewX = anchor.current ? kept.viewX : box.width / 2;
    anchor.current = null;
    const { left, top } = scrollFor({ ...kept, viewX }, place);
    scroller.scrollLeft = left;
    scroller.scrollTop = top;
    rememberScroll(scroller);
  });
  useLayoutEffect(() => keepPlace(), [page, size.width, size.height]);
  // After every render: a wider panel moves the page without changing its size.
  useLayoutEffect(() => {
    if (place.width > 0) placeBefore.current = { ...place, viewWidth: box.width };
  });

  useBookWheel(scrollerRef, {
    onZoom: (pixels, pointer) => {
      const scroller = scrollerRef.current!;
      anchor.current = anchorOf(
        place,
        { left: scroller.scrollLeft, top: scroller.scrollTop },
        pointer,
      );
      if (!onWheelZoom(pixels)) anchor.current = null;
    },
    onWheel: (pixels, event) => {
      const scroller = scrollerRef.current!;
      const edge = {
        start: scroller.scrollTop <= SCROLL_SLACK,
        end: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - SCROLL_SLACK,
      };
      const direction = turner(pixels, edge, event.timeStamp);
      const next = page + direction;
      if (direction === 0 || next < 1 || next > ratios.length) return;
      event.preventDefault();
      entry.current = direction === -1 ? "end" : "start";
      onPage(next);
    },
  });

  useImperativeHandle(ref, () => ({
    goTo: (target, area) => {
      entry.current = area ?? "start";
      if (target === page) enter();
      else onPage(target);
    },
  }));

  // A fitted page needs no scrolling, and rounding must not bring scroll bars for a pixel.
  const fits =
    size.width <= box.width - 2 * PAGE_MARGIN + SCROLL_SLACK &&
    size.height <= box.height - 2 * PAGE_MARGIN + SCROLL_SLACK;
  return (
    <div
      ref={scrollerRef}
      className={classes.scroller}
      style={{ overflow: fits ? "hidden" : "auto" }}
      onScroll={(event) => rememberScroll(event.currentTarget)}
      data-testid="book-pages"
      data-fit="page"
    >
      <div
        className={classes.sheet}
        style={{ width: size.width + 2 * place.left, height: size.height + 2 * place.top }}
      >
        <BookPageView
          key={page}
          tabId={tabId}
          book={book}
          page={page}
          width={size.width}
          height={size.height}
          style={{ position: "absolute", left: place.left, top: place.top }}
          selecting={selecting}
          marks={marks.get(page)}
          onPickDiagram={onPickDiagram}
          onRegion={onRegion}
        />
      </div>
    </div>
  );
}
