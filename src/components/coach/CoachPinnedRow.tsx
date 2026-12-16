import { type ReactNode, useLayoutEffect, useRef } from "react";
import classes from "./CoachPage.module.css";

type PinnedRow = "header" | "tabs";

/**
 * A navigation row of the Coach page that stays in sight while the content scrolls: the page's
 * header, or the tab row of the shown section. The stylesheet decides when a row is pinned; the row
 * publishes the height it then covers on the page's scroller, because wrapping, the locale and the
 * font scale all change it.
 */
export function CoachPinnedRow({
  row,
  className,
  children,
  "data-testid": testId,
}: {
  row: PinnedRow;
  className?: string;
  children: ReactNode;
  "data-testid"?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const node = ref.current;
    const scroller = node?.closest<HTMLElement>("[data-coach-scroller]");
    if (!node || !scroller) return;
    const property = `--coach-pinned-${row}`;
    const publish = () => {
      const pinned = getComputedStyle(node).position === "sticky";
      scroller.style.setProperty(property, `${pinned ? node.getBoundingClientRect().height : 0}px`);
    };
    publish();
    // The scroller too: its height decides whether a row is pinned and does not resize the row.
    const observer = new ResizeObserver(publish);
    observer.observe(node);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
      scroller.style.removeProperty(property);
    };
  }, [row]);

  return (
    <div
      ref={ref}
      className={[classes.pinnedRow, className].filter(Boolean).join(" ")}
      data-coach-pinned={row}
      data-testid={testId}
    >
      {children}
    </div>
  );
}
