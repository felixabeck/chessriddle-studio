import { Anchor, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LinkedGameLocator } from "@/bindings";
import {
  NotebookEntryDialog,
  type NotebookDialogCreateOrigin,
} from "@/components/coach/NotebookEntryDialog";
import { storedGameOfTab, type StoredGameMissReason } from "@/components/coach/openGameNote";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { coachRouteSearch } from "@/routes/coach";
import { isCancelledError } from "@/utils/coach/backgroundReviewer";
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

export default function SavePositionToNotebookModal({
  opened,
  onClose,
  gameOrigin,
  linkedSource,
  headers,
}: {
  opened: boolean;
  onClose: () => void;
  gameOrigin?: GameOrigin;
  linkedSource?: LinkedGameLocator | null;
  headers?: GameHeaders;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const store = useContext(TreeStateContext)!;
  const [groups, setGroups] = useState<string[]>([]);
  const originRef = useRef<Promise<NotebookDialogCreateOrigin | null> | null>(null);

  // Snapshot the selected move, orientation, following line and headers read-only on open (D7).
  const initialDraft = useMemo(() => {
    if (!opened) return undefined;
    const state = store.getState();
    const defaults = buildLessonDefaultsFromTree({
      root: state.root,
      position: state.position,
      headers: headers ?? state.headers,
    });
    return {
      positionFen: defaults.positionFen,
      orientation: defaults.orientation,
      lineText: defaults.lineText,
      source: defaults.source,
    };
  }, [opened, store, headers]);

  useEffect(() => {
    if (!opened) {
      originRef.current = null;
      return;
    }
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
  }, [opened]);

  useEffect(() => {
    if (!opened) return;
    const positionFen = initialDraft?.positionFen;
    const originKind = gameOrigin?.kind ?? "none";
    const controller = new AbortController();
    originRef.current = resolveLessonOrigin({
      gameOrigin,
      linkedSource: linkedSource ?? store.getState().linkedSource ?? null,
      headers: headers ?? store.getState().headers,
      positionFen,
      signal: controller.signal,
      originKind,
    });
    return () => {
      controller.abort();
    };
  }, [opened, gameOrigin, linkedSource, headers, initialDraft?.positionFen, store]);

  const getCreateOrigin = useCallback(async () => {
    return (await originRef.current) ?? null;
  }, []);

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
      opened={opened}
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

async function resolveLessonOrigin(params: {
  gameOrigin?: GameOrigin;
  linkedSource: LinkedGameLocator | null;
  headers: GameHeaders;
  positionFen: string | undefined;
  signal: AbortSignal;
  originKind: string;
}): Promise<NotebookDialogCreateOrigin | null> {
  const empty: NotebookDialogCreateOrigin = {
    sourceId: null,
    contentId: null,
    rowNumberHint: null,
    originLabel: null,
    originWhite: null,
  };
  const warn = (cause: string) => {
    warnSafely(`Save position: ${cause} (${params.originKind})`);
  };
  if (!params.positionFen) {
    warn("no saved position");
    return empty;
  }
  try {
    const list = await getDatabases({ signal: params.signal });
    if (params.signal.aborted) return empty;
    const stored = await storedGameOfTab({
      gameOrigin: params.gameOrigin,
      tree: { headers: params.headers, linkedSource: params.linkedSource },
      deps: {
        databases: list.databases,
        getDbGame: (database, gameId, linked, options) =>
          tauri.getDbGame(database, gameId, linked, options),
        signal: params.signal,
      },
    });
    if (params.signal.aborted) return empty;
    if (stored.status !== "found") {
      warn(storedGameMissCause(stored.reason));
      return empty;
    }
    const tree = await databaseGameToTree(stored.game, undefined, { signal: params.signal });
    if (params.signal.aborted) return empty;
    const found = locateBoardState(tree.root, [], getBoardState(params.positionFen));
    if (!found) {
      warn("position not in stored game");
      return empty;
    }
    const triple = await originFromLoadedGame(stored.sourceId, stored.game);
    if (!triple) {
      warn("hash failed");
      return empty;
    }
    return {
      sourceId: triple.sourceId,
      contentId: triple.contentId,
      rowNumberHint: triple.rowNumberHint,
      originLabel: lessonOriginLabel(stored.game),
      originWhite: lessonOriginWhite(stored.game),
    };
  } catch (error) {
    if (params.signal.aborted || isCancelledError(error)) return empty;
    warnSafely(
      `Save position: load failed (${params.originKind}) (${safeFailureContext(error).message})`,
    );
    return empty;
  }
}
