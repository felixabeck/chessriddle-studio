import { Button, Loader, Stack, Text } from "@mantine/core";
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import type { BookDiagram, BookPage, PageBox } from "@/bindings";
import { normalizeError } from "@/platform/errors";
import {
  bookPageEntry,
  requestBookPage,
  sharpBookPicture,
  subscribeBookPages,
} from "@/state/bookPages";
import type { TabBook } from "@/state/workspaceTypes";
import { dragArea, type PageArea } from "@/utils/book";
import type { BookMark } from "./bookPagesView";
import classes from "./BookPanel.module.css";

const NO_MARKS: readonly BookMark[] = [];

/**
 * One page: its picture with the diagrams found on it, or the layer a box is drawn on. The sharp
 * picture lies over the ordinary one, so the page never flashes while it is replaced.
 */
export function BookPageView({
  tabId,
  book,
  page,
  width,
  height,
  style,
  selecting,
  marks = NO_MARKS,
  onPickDiagram,
  onRegion,
}: {
  tabId: string;
  book: TabBook;
  page: number;
  width: number;
  height: number;
  /** Where the page stands in its view. */
  style?: CSSProperties;
  selecting: boolean;
  marks?: readonly BookMark[];
  onPickDiagram: (rendered: BookPage, page: number, diagram: BookDiagram, area: PageArea) => void;
  onRegion: (rendered: BookPage, page: number, area: PageBox) => void;
}) {
  const { t } = useTranslation();
  const entry = useSyncExternalStore(subscribeBookPages, () =>
    bookPageEntry(tabId, book.handle, page),
  );
  const sharp = useSyncExternalStore(subscribeBookPages, () =>
    sharpBookPicture(tabId, book.handle, page),
  );
  const [drag, setDrag] = useState<{
    start: { x: number; y: number };
    end: { x: number; y: number };
  } | null>(null);

  const point = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  return (
    <div className={classes.page} style={{ ...style, width, height }} data-book-page={page}>
      {entry?.status === "ready" ? (
        <>
          <img
            src={entry.page.picture}
            alt={t("Book.PageAlt", { page })}
            className={classes.picture}
            draggable={false}
          />
          {sharp && (
            <img
              src={sharp}
              alt=""
              className={classes.sharpPicture}
              draggable={false}
              data-testid="book-sharp-page"
            />
          )}
          {marks.map((mark, index) => (
            <div
              key={index}
              className={classes.mark}
              style={areaStyle(mark.area)}
              data-current={mark.current || undefined}
              data-testid="book-mark"
            />
          ))}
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
