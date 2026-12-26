import { Text } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PagedPrintDocument, type PrintSnapshot } from "./PrintDocument";
import { PAGE_HEIGHT_MM, PAGE_MARGIN_MM, PAGE_WIDTH_MM, PX_PER_MM, screenZoom } from "./printPages";
import styles from "./PrintPreview.module.css";

/** A sheet on paper: the page box and its margins. */
const SHEET_WIDTH_PX = (PAGE_WIDTH_MM + 2 * PAGE_MARGIN_MM) * PX_PER_MM;
const SHEET_HEIGHT_PX = (PAGE_HEIGHT_MM + 2 * PAGE_MARGIN_MM) * PX_PER_MM;

/**
 * The printed pages, each sheet scaled to fit the pane whole; further pages scroll below. They are
 * the same pages the print lays out, drawn on sheets with their margin; the paged document's
 * diagrams are static, so scaling keeps them right.
 */
export function PrintPreview({ snapshot }: { snapshot: PrintSnapshot }) {
  const { t } = useTranslation();
  const paneRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);
  // The paged document is laid out this much larger on screen; the preview scales it back.
  const [zoom] = useState(screenZoom);
  const [height, setHeight] = useState(0);
  const [pageCount, setPageCount] = useState<number | null>(null);

  useEffect(() => {
    const pane = paneRef.current;
    const pages = pagesRef.current;
    if (!pane || !pages) return;
    const update = () => {
      // The pane's inner box less its own padding, so the sheet's shadow stays inside.
      const style = getComputedStyle(pane);
      const paneWidth =
        pane.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const paneHeight =
        pane.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      if (paneWidth > 0 && paneHeight > 0) {
        setScale(Math.min(paneWidth / SHEET_WIDTH_PX, paneHeight / SHEET_HEIGHT_PX));
      }
      setHeight(pages.offsetHeight);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(pane);
    observer.observe(pages);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={styles.pane} ref={paneRef} data-print-preview>
      <div
        className={styles.frame}
        style={{ width: SHEET_WIDTH_PX * scale, height: (height * scale) / zoom }}
      >
        <div
          className={styles.pages}
          data-print-preview-pages
          ref={pagesRef}
          style={{
            transform: `scale(${scale / zoom})`,
            width: SHEET_WIDTH_PX * zoom,
          }}
          aria-hidden="true"
          inert
        >
          <PagedPrintDocument snapshot={snapshot} sheets zoom={zoom} onPaginated={setPageCount} />
        </div>
      </div>
      {pageCount !== null && (
        <Text size="xs" c="dimmed" ta="center" mt="xs" data-print-page-count>
          {t("Print.PageCount", { count: pageCount })}
        </Text>
      )}
    </div>
  );
}
