import { Anchor, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { type RefObject, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { LinkedGameLocator, NormalizedGame } from "@/bindings";
import {
  NotebookEntryDialog,
  type NotebookDialogCreateOrigin,
} from "@/components/coach/NotebookEntryDialog";
import { storedGameOfTab, type StoredGameMissReason } from "@/components/coach/openGameNote";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { shownTree } from "@/state/store/shownTree";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { coachRouteSearch } from "@/routes/coach";
import { isCancelledError } from "@/utils/coach/sourceListing";
import {
  buildLessonDefaultsFromTree,
  lessonOriginLabel,
  lessonOriginWhite,
  originFromLoadedGame,
} from "@/utils/coach/notebook";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { getDatabases } from "@/utils/db";
import type { GameOrigin } from "@/utils/tabs";
import { type GameHeaders, getBoardState, locateBoardState } from "@/utils/treeReducer";

// Longer than default so the user has time to click the action link to the Lessons tab.
const SAVED_NOTICE_AUTO_CLOSE_MS = 6000;

type PrefetchedStoredGame =
  | { status: "found"; sourceId: string; game: NormalizedGame }
  | { status: "miss"; reason: StoredGameMissReason }
  | { status: "cancelled" }
  | { status: "load-failed"; message: string };

const EMPTY_ORIGIN: NotebookDialogCreateOrigin = {
  sourceId: null,
  contentId: null,
  rowNumberHint: null,
  originLabel: null,
  originWhite: null,
};

/** Mounted only while it is open: one mount is one opening. */
export default function SavePositionToNotebookModal({
  onClose,
  gameOrigin,
}: {
  onClose: () => void;
  gameOrigin?: GameOrigin;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const store = useContext(TreeStateContext)!;
  const headers = useStore(store, (s) => s.headers);
  const linkedSource = useStore(store, (s) => s.linkedSource);
  const [groups, setGroups] = useState<string[]>([]);
  const storedRef = useRef<Promise<PrefetchedStoredGame> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Snapshot the selected move, orientation, following line and headers read-only on open (D7). It is
  // taken once: a stored game read again while the dialog is open (the Coach changed its details)
  // must not fill the dialog anew, which would empty what the player typed.
  const [initialDraft] = useState(() => {
    const state = store.getState();
    // The position on the board, a move played in Read beside a repertoire included.
    const shown = shownTree(state);
    const defaults = buildLessonDefaultsFromTree({
      root: shown.root,
      position: shown.position,
      headers: state.headers,
    });
    return {
      positionFen: defaults.positionFen,
      orientation: defaults.orientation,
      lineText: defaults.lineText,
      source: defaults.source,
    };
  });

  useEffect(() => {
    let cancelled = false;
    void tauri
      .notebookListEntries({
        kind: "lesson",
        includeArchived: false,
        search: null,
        limit: 1,
        offset: 0,
      })
      .then((result) => {
        if (!cancelled) {
          setGroups(result.groups);
        }
      })
      .catch(() => {
        // N4: If the groups in use cannot be loaded, the dialog opens without suggestions.
        if (!cancelled) {
          setGroups([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // One signal per opening, set up before the look-up below uses it.
  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    return () => {
      controller.abort();
    };
  }, []);

  // Looked up again when the stored game is read again, because the lesson's link covers the game's
  // comments. A save that waits for the earlier look-up goes on to this one (`latestStoredGame`).
  useEffect(() => {
    const signal = abortRef.current?.signal;
    if (!signal) return;
    storedRef.current = prefetchStoredGame({
      gameOrigin,
      linkedSource: linkedSource ?? null,
      headers,
      signal,
    });
  }, [gameOrigin, linkedSource, headers]);

  const getCreateOrigin = useCallback(
    async (positionFen: string | null): Promise<NotebookDialogCreateOrigin> => {
      return resolveLessonOrigin({
        storedRef,
        positionFen: positionFen ?? undefined,
        signal: abortRef.current?.signal,
        originKind: gameOrigin?.kind ?? "none",
      });
    },
    [gameOrigin],
  );

  const handleSaved = useCallback(() => {
    onClose();
    const notificationId = `notebook-lesson-saved-${Date.now()}`;
    notifications.show({
      id: notificationId,
      color: "success",
      autoClose: SAVED_NOTICE_AUTO_CLOSE_MS,
      message: (
        <Group gap="xs" wrap="wrap" align="center">
          <Text size="sm">{t("Board.Action.SavedToNotebook")}</Text>
          <Anchor
            component="button"
            type="button"
            size="sm"
            fw={600}
            onClick={() => {
              notifications.hide(notificationId);
              void navigate({
                to: "/coach",
                search: coachRouteSearch("notebook", "lesson"),
              });
            }}
            data-testid="notebook-saved-open-link"
          >
            {t("Board.Action.OpenNotebookLessons")}
          </Anchor>
        </Group>
      ),
    });
  }, [navigate, onClose, t]);

  return (
    <NotebookEntryDialog
      opened
      mode="create"
      initialKind="lesson"
      lockKind
      entry={null}
      initialDraft={initialDraft}
      getCreateOrigin={getCreateOrigin}
      groups={groups}
      onClose={onClose}
      onSaved={handleSaved}
    />
  );
}

function storedGameMissCause(reason: StoredGameMissReason): string {
  switch (reason) {
    case "no-stored-origin":
      return "no stored game origin";
    case "no-linked-source":
      return "no linked source";
    case "no-unique-listing-match":
      return "listing has no unique match";
    case "row-missing":
      return "row missing";
    case "collection-not-ready":
      return "collection is not ready";
  }
}

async function prefetchStoredGame(params: {
  gameOrigin?: GameOrigin;
  linkedSource: LinkedGameLocator | null;
  headers: GameHeaders;
  signal: AbortSignal;
}): Promise<PrefetchedStoredGame> {
  try {
    const list = await getDatabases({ signal: params.signal });
    if (params.signal.aborted) return { status: "cancelled" };
    return await storedGameOfTab({
      gameOrigin: params.gameOrigin,
      tree: { headers: params.headers, linkedSource: params.linkedSource },
      deps: {
        databases: list.databases,
        getDbGame: (database, gameId, linked, options) =>
          tauri.getDbGame(database, gameId, linked, options),
        signal: params.signal,
      },
    });
  } catch (error) {
    if (params.signal.aborted || isCancelledError(error)) return { status: "cancelled" };
    return { status: "load-failed", message: safeFailureContext(error).message };
  }
}

/** What the newest look-up found, also when it started while an earlier one was awaited. */
async function latestStoredGame(
  storedRef: RefObject<Promise<PrefetchedStoredGame> | null>,
): Promise<PrefetchedStoredGame | null> {
  for (;;) {
    const lookup = storedRef.current;
    const stored = await lookup;
    if (lookup === storedRef.current) return stored;
  }
}

async function resolveLessonOrigin(params: {
  storedRef: RefObject<Promise<PrefetchedStoredGame> | null>;
  positionFen: string | undefined;
  signal?: AbortSignal;
  originKind: string;
}): Promise<NotebookDialogCreateOrigin> {
  const warn = (cause: string) => {
    warnSafely(`Save position: ${cause} (${params.originKind})`);
  };
  const cancelled = () => {
    warn("cancelled");
    return EMPTY_ORIGIN;
  };
  if (!params.positionFen) {
    warn("no saved position");
    return EMPTY_ORIGIN;
  }
  if (params.signal?.aborted) return cancelled();
  try {
    const stored = await latestStoredGame(params.storedRef);
    if (!stored) {
      warn("no stored game origin");
      return EMPTY_ORIGIN;
    }
    if (params.signal?.aborted || stored.status === "cancelled") return cancelled();
    if (stored.status === "load-failed") {
      warnSafely(`Save position: load failed (${params.originKind}) (${stored.message})`);
      return EMPTY_ORIGIN;
    }
    if (stored.status === "miss") {
      warn(storedGameMissCause(stored.reason));
      return EMPTY_ORIGIN;
    }
    const tree = await databaseGameToTree(
      stored.game,
      undefined,
      params.signal ? { signal: params.signal } : undefined,
    );
    if (params.signal?.aborted) return cancelled();
    const found = locateBoardState(tree.root, [], getBoardState(params.positionFen));
    if (!found) {
      warn("position not in stored game");
      return EMPTY_ORIGIN;
    }
    const triple = await originFromLoadedGame(stored.sourceId, stored.game);
    if (!triple) {
      warn("hash failed");
      return EMPTY_ORIGIN;
    }
    return {
      sourceId: triple.sourceId,
      contentId: triple.contentId,
      rowNumberHint: triple.rowNumberHint,
      originLabel: lessonOriginLabel(stored.game),
      originWhite: lessonOriginWhite(stored.game),
    };
  } catch (error) {
    if (params.signal?.aborted || isCancelledError(error)) return cancelled();
    warnSafely(
      `Save position: load failed (${params.originKind}) (${safeFailureContext(error).message})`,
    );
    return EMPTY_ORIGIN;
  }
}
