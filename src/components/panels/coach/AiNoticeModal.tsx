import { Button, Group, Stack, Text } from "@mantine/core";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";
import classes from "./AiNoticeModal.module.css";

/** Mantine's static class of the dialog's content box, the element that scrolls. */
const MODAL_SCROLLER_SELECTOR = ".mantine-Modal-content";

/** A content box at most this much taller than its view counts as fitting: fractional layout
 * sizes round, and a dialog that fits must not draw the separator. */
const SCROLL_OVERFLOW_TOLERANCE_PX = 1;

/**
 * Whether the dialog's content box around `element` is taller than its view, kept current while
 * the window or the content changes size. Without a `ResizeObserver` it is measured once. It takes
 * the element itself, not a ref: the dialog's portal mounts its content after the dialog's own first
 * effect, so the measuring starts when the element exists.
 */
function useScrollableModalContent(element: HTMLElement | null): boolean {
  const [scrollable, setScrollable] = useState(false);
  useEffect(() => {
    const scroller = element?.closest<HTMLElement>(MODAL_SCROLLER_SELECTOR);
    if (!scroller) return;
    const update = () =>
      setScrollable(scroller.scrollHeight > scroller.clientHeight + SCROLL_OVERFLOW_TOLERANCE_PX);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    for (const child of Array.from(scroller.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [element]);
  return scrollable;
}

/**
 * First-use disclosure dialog shown before sending the first question to a connection. A text
 * body is one paragraph; a notice with sections passes its own content and a wider `size`. The
 * button row stays in view however long the content is: the content scrolls behind it.
 */
export function AiNoticeModal({
  title,
  body,
  size,
  acceptLabel,
  onCancel,
  onAccept,
}: {
  title: string;
  body: string | ReactNode;
  /** The dialog's width; absent keeps the default size. */
  size?: "lg";
  acceptLabel: string;
  onCancel: () => void;
  onAccept: () => void;
}) {
  const { t } = useTranslation();
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const scrollable = useScrollableModalContent(footer);
  return (
    <AppModal opened onClose={onCancel} title={title} size={size}>
      <Stack>
        {typeof body === "string" ? <Text>{body}</Text> : body}
        <Group
          ref={setFooter}
          justify="right"
          className={classes.footer}
          data-scrollable={scrollable || undefined}
          data-testid="ai-notice-footer"
        >
          <Button variant="default" onClick={onCancel}>
            {t("Common.Cancel")}
          </Button>
          <Button onClick={onAccept}>{acceptLabel}</Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
