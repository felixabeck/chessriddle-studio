import { Anchor, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { NotebookEntryDialog } from "@/components/coach/NotebookEntryDialog";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { tauri } from "@/platform/tauri";
import { coachRouteSearch } from "@/routes/coach";
import { buildLessonDefaultsFromTree } from "@/utils/coach/notebook";

// Longer than default so the user has time to click the action link to the Lessons tab.
const SAVED_NOTICE_AUTO_CLOSE_MS = 6000;

export default function SavePositionToNotebookModal({
  opened,
  onClose,
}: {
  opened: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const store = useContext(TreeStateContext)!;
  const [groups, setGroups] = useState<string[]>([]);

  // Snapshot the selected move, orientation, following line and headers read-only on open (D7).
  const initialDraft = useMemo(() => {
    if (!opened) return undefined;
    const state = store.getState();
    const defaults = buildLessonDefaultsFromTree({
      root: state.root,
      position: state.position,
      headers: state.headers,
    });
    return {
      positionFen: defaults.positionFen,
      orientation: defaults.orientation,
      lineText: defaults.lineText,
      source: defaults.source,
    };
  }, [opened, store]);

  useEffect(() => {
    if (!opened) return;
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
      groups={groups}
      onClose={onClose}
      onSaved={handleSaved}
    />
  );
}
