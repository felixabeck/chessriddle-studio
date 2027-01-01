import { Button, Group, Loader, Stack, Text } from "@mantine/core";
import { useSetAtom } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BookInfo } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { errorUnlessCancelled, isMissingOrReplacedFile } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { forgetRecentBookAtom } from "@/state/atoms";
import {
  disposeBookPages,
  forgetBookInfo,
  rememberBookInfo,
  rememberedBookInfo,
} from "@/state/bookPages";
import { useOwnerTab } from "@/state/tabScope";
import type { TabBook } from "@/state/workspaceTypes";
import { effectivePage } from "@/utils/book";
import { pickBook } from "@/utils/openBook";
import type { Tab } from "@/utils/tabs";
import { bookFailureMessage } from "./bookFailure";
import { BookPages } from "./BookPages";

type InfoState =
  | { status: "loading" }
  | { status: "ready"; info: BookInfo }
  | { status: "unavailable" }
  | { status: "failed"; error: unknown };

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
  const forgetRecentBook = useSetAtom(forgetRecentBookAtom);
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
          isMissingOrReplacedFile(error) ? { status: "unavailable" } : { status: "failed", error },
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
      const info = await pickBook(controller.signal);
      if (controller.signal.aborted) return;
      // Pages kept from before, a failed one included, belong to the file that went away. The
      // same file picked again keeps its handle, so this reader stays and shows it at once.
      disposeBookPages(tab.value);
      // The reader records the file picked now, with the page and view kept from before.
      forgetRecentBook(book.handle);
      setInfoState({ status: "ready", info });
      setTab((current) =>
        current.book
          ? {
              ...current,
              book: {
                ...current.book,
                handle: info.handle,
                page: effectivePage(current.book.page, info.pageRatios.length),
              },
            }
          : current,
      );
    } catch (error) {
      if (!controller.signal.aborted)
        notifyUnlessCancelled(t("Common.Error"), error, undefined, t("Book.Unreadable"));
    }
  }, [book.handle, forgetRecentBook, setTab, t, tab.value]);

  const onUnavailable = useCallback(() => {
    // Neither the description nor a failed page outlives this, or the file could come back and the
    // panel would still call it gone.
    forgetBookInfo(book.handle);
    disposeBookPages(tab.value);
    setInfoState({ status: "unavailable" });
  }, [book.handle, tab.value]);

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
          {bookFailureMessage(infoState.error, t)}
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
