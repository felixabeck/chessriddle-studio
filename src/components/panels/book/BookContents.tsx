import { Button, Loader, ScrollArea, Stack, Text, UnstyledButton } from "@mantine/core";
import { List } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BookContentsEntry, PdfBookHandle } from "@/bindings";
import { AppPopover, FORM_POPOVER_WIDTH } from "@/components/common/AppPopover";
import { IconAction } from "@/components/common/IconAction";
import { errorUnlessCancelled, isMissingOrReplacedFile } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { bookFailureMessage } from "./bookFailure";
import classes from "./BookPanel.module.css";

type ContentsState =
  | { status: "loading" }
  | { status: "ready"; entries: BookContentsEntry[] }
  | { status: "failed"; error: unknown };

/** The book's table of contents: read when it is first opened, then kept while the panel shows it. */
export function BookContents({
  handle,
  pageInView,
  onPage,
  onUnavailable,
}: {
  handle: PdfBookHandle;
  pageInView: number;
  onPage: (page: number) => void;
  onUnavailable: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const [opened, setOpened] = useState(false);
  const [state, setState] = useState<ContentsState>({ status: "loading" });
  const wanted = opened && state.status === "loading";
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    tauri.bookContents(handle, { signal: controller.signal }).then(
      (entries) => {
        if (!controller.signal.aborted) setState({ status: "ready", entries });
      },
      (error: unknown) => {
        if (controller.signal.aborted || errorUnlessCancelled(error) === null) return;
        if (isMissingOrReplacedFile(error)) onUnavailable();
        else setState({ status: "failed", error });
      },
    );
    return () => controller.abort();
  }, [handle, onUnavailable, wanted]);

  // The chapter the player is in: the last one that starts on this page or before it.
  const entries = state.status === "ready" ? state.entries : [];
  const here = entries.findLastIndex((entry) => entry.page <= pageInView);
  return (
    <AppPopover
      opened={opened}
      onChange={setOpened}
      position="bottom-start"
      width={FORM_POPOVER_WIDTH}
    >
      <AppPopover.Target>
        <IconAction
          label={t("Book.Contents.Title")}
          variant="default"
          aria-expanded={opened}
          onClick={() => setOpened((value) => !value)}
        >
          <List size="1rem" />
        </IconAction>
      </AppPopover.Target>
      <AppPopover.Dropdown role="dialog" aria-labelledby={titleId}>
        <Stack gap="xs">
          <Text id={titleId} size="sm" fw={600}>
            {t("Book.Contents.Title")}
          </Text>
          {state.status === "loading" && (
            <Loader size="sm" role="status" aria-label={t("Common.Loading")} />
          )}
          {state.status === "failed" && (
            <>
              <Text size="sm" c="danger" role="alert">
                {bookFailureMessage(state.error, t)}
              </Text>
              <Button size="xs" variant="default" onClick={() => setState({ status: "loading" })}>
                {t("Book.TryAgain")}
              </Button>
            </>
          )}
          {state.status === "ready" && entries.length === 0 && (
            <Text size="sm">{t("Book.Contents.Empty")}</Text>
          )}
          {entries.length > 0 && (
            <ScrollArea.Autosize mah="24rem" type="auto" offsetScrollbars>
              {entries.map((entry, index) => (
                <UnstyledButton
                  key={index}
                  className={classes.contentsEntry}
                  style={{ paddingInlineStart: `${entry.level - 0.5}rem` }}
                  aria-current={index === here || undefined}
                  onClick={() => {
                    setOpened(false);
                    onPage(entry.page);
                  }}
                >
                  <Text size="sm" component="span" className={classes.contentsTitle}>
                    {entry.title}
                  </Text>
                  <Text size="sm" component="span" c="dimmed">
                    {entry.page}
                  </Text>
                </UnstyledButton>
              ))}
            </ScrollArea.Autosize>
          )}
        </Stack>
      </AppPopover.Dropdown>
    </AppPopover>
  );
}
