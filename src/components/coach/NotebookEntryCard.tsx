import { Badge, Card, Group, Stack, Text, Title } from "@mantine/core";
import { Archive, ArchiveRestore, Pencil, Target, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { NotebookEntry } from "@/bindings";
import { PlainMarkupBody } from "@/components/assistant/guide/GuideTopicBody";
import { IconAction } from "@/components/common/IconAction";
import classes from "./CoachPage.module.css";

export function NotebookEntryCard({
  entry,
  pending,
  onEdit,
  onToggleFocus,
  onToggleArchived,
  onRequestDelete,
}: {
  entry: NotebookEntry;
  pending: boolean;
  onEdit: (entry: NotebookEntry) => void;
  onToggleFocus: (entry: NotebookEntry) => void;
  onToggleArchived: (entry: NotebookEntry) => void;
  onRequestDelete: (entry: NotebookEntry) => void;
}) {
  const { t } = useTranslation();

  return (
    <Card
      withBorder
      radius="lg"
      padding="md"
      className={classes.card}
      data-testid={`notebook-entry-card-${entry.id}`}
    >
      <Stack gap="xs">
        <div className={classes.notebookCardHeader}>
          <Stack gap={4} className={classes.notebookCardTitleBlock}>
            <Group gap="xs" align="center" wrap="wrap">
              <Title order={4} size="h5" className={classes.notebookCardTitle}>
                {entry.title}
              </Title>
              {entry.archived && (
                <Badge size="sm" variant="light" color="gray">
                  {t("Coach.Notebook.Badge.Archived")}
                </Badge>
              )}
            </Group>
            {entry.source && (
              <Text size="xs" c="dimmed" className={classes.notebookCardSource}>
                {t("Coach.Notebook.Card.Source", { source: entry.source })}
              </Text>
            )}
          </Stack>

          <div className={classes.notebookCardActions}>
            {entry.kind === "principle" && !entry.archived && (
              <IconAction
                variant={entry.inFocus ? "light" : "subtle"}
                color={entry.inFocus ? "primary" : "gray"}
                size="md"
                label={
                  entry.inFocus
                    ? t("Coach.Notebook.Action.RemoveFocus")
                    : t("Coach.Notebook.Action.PutInFocus")
                }
                pressed={entry.inFocus}
                pending={pending}
                onClick={() => onToggleFocus(entry)}
                data-testid={`notebook-focus-${entry.id}`}
              >
                <Target size="1rem" strokeWidth={2} aria-hidden />
              </IconAction>
            )}

            <IconAction
              variant="subtle"
              color="gray"
              size="md"
              label={t("Coach.Notebook.Action.Edit")}
              disabled={pending}
              onClick={() => onEdit(entry)}
              data-testid={`notebook-edit-${entry.id}`}
            >
              <Pencil size="1rem" strokeWidth={2} aria-hidden />
            </IconAction>

            <IconAction
              variant="subtle"
              color="gray"
              size="md"
              label={
                entry.archived
                  ? t("Coach.Notebook.Action.Restore")
                  : t("Coach.Notebook.Action.Archive")
              }
              pending={pending}
              onClick={() => onToggleArchived(entry)}
              data-testid={`notebook-archive-${entry.id}`}
            >
              {entry.archived ? (
                <ArchiveRestore size="1rem" strokeWidth={2} aria-hidden />
              ) : (
                <Archive size="1rem" strokeWidth={2} aria-hidden />
              )}
            </IconAction>

            <IconAction
              variant="subtle"
              color="danger"
              size="md"
              label={t("Coach.Notebook.Action.Delete")}
              disabled={pending}
              onClick={() => onRequestDelete(entry)}
              data-testid={`notebook-delete-${entry.id}`}
            >
              <Trash2 size="1rem" strokeWidth={2} aria-hidden />
            </IconAction>
          </div>
        </div>

        {entry.body.trim().length > 0 && (
          <PlainMarkupBody body={entry.body} className={classes.notebookCardBody} />
        )}
      </Stack>
    </Card>
  );
}
