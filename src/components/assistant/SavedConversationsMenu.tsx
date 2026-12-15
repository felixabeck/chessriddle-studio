import { Button, Group, Loader, Stack, Text, UnstyledButton } from "@mantine/core";
import { useAtomValue, useStore } from "jotai";
import { History, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SavedConversationError, SavedConversationSummary } from "@/bindings";
import AppPopover from "@/components/common/AppPopover";
import ConfirmModal from "@/components/common/ConfirmModal";
import { IconAction } from "@/components/common/IconAction";
import { personalConversationAtom } from "@/state/personalCoach";
import {
  deleteSavedConversation,
  refreshSavedConversations,
  resumeSavedConversation,
  savedConversationResumeErrorAtom,
  savedConversationListAtom,
  unreadableConversationsAtom,
} from "@/state/savedConversations";
import { formatRelativeTime } from "@/utils/format";
import classes from "./SavedConversationsMenu.module.css";

/** 20rem, but never wider than the window. */
const LIST_WIDTH = "min(20rem, calc(100vw - 16px))";

function errorText(
  t: ReturnType<typeof useTranslation>["t"],
  code: SavedConversationError | "unreadable",
): string {
  if (code === "unreadable") return t("Coach.Conversations.Unreadable");
  if (code === "notFound") return t("Coach.Conversations.Gone");
  if (code === "unavailable") return t("Coach.Conversations.Unavailable");
  return t("Coach.Conversations.Failed");
}

function Row({
  conversation,
  current,
  unreadable,
  onResume,
  onDelete,
}: {
  conversation: SavedConversationSummary;
  current: boolean;
  unreadable: boolean;
  onResume: () => void;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation();
  const when = formatRelativeTime(conversation.updatedAt, Date.now(), i18n.language);
  return (
    <Group
      gap={4}
      wrap="nowrap"
      className={classes.row}
      data-current={current || undefined}
      data-testid="saved-conversation"
    >
      <UnstyledButton
        className={classes.open}
        // The open one stays enabled, so the first focus is not its Delete button.
        disabled={unreadable}
        onClick={onResume}
        aria-label={t("Coach.Conversations.Open", { title: conversation.title })}
        aria-current={current || undefined}
      >
        <Text size="sm" truncate className={classes.title}>
          {conversation.title}
        </Text>
        <Text size="xs" c="dimmed">
          {unreadable
            ? t("Coach.Conversations.Unreadable")
            : current
              ? t("Coach.Conversations.Current", { when })
              : when}
        </Text>
      </UnstyledButton>
      <IconAction
        label={t("Coach.Conversations.Delete", { title: conversation.title })}
        variant="subtle"
        color="gray"
        onClick={onDelete}
      >
        <Trash2 size="0.875rem" />
      </IconAction>
    </Group>
  );
}

/**
 * The saved conversations beside "New conversation": the most recently changed first, the
 * current one marked. Choosing one resumes it; each can be deleted after a confirmation.
 */
export function SavedConversationsMenu() {
  const { t } = useTranslation();
  const atoms = useStore();
  const list = useAtomValue(savedConversationListAtom);
  const resumeError = useAtomValue(savedConversationResumeErrorAtom);
  const unreadable = useAtomValue(unreadableConversationsAtom);
  const currentId = useAtomValue(personalConversationAtom).id;
  const [opened, setOpened] = useState(false);
  const [deleting, setDeleting] = useState<SavedConversationSummary | null>(null);

  const open = (next: boolean) => {
    setOpened(next);
    if (!next) return;
    atoms.set(savedConversationResumeErrorAtom, null);
    void refreshSavedConversations(atoms);
  };

  return (
    <>
      <AppPopover
        opened={opened}
        onChange={open}
        position="top"
        width={LIST_WIDTH}
        shadow="md"
        withinPortal
      >
        <AppPopover.Target>
          <IconAction
            label={t("Coach.Conversations")}
            variant="subtle"
            color="gray"
            onClick={() => open(!opened)}
          >
            <History size="1rem" />
          </IconAction>
        </AppPopover.Target>
        <AppPopover.Dropdown data-testid="saved-conversations">
          <Text size="xs" fw={600} c="dimmed" mb={4}>
            {t("Coach.Conversations")}
          </Text>
          {list.status === "failed" ? (
            <Stack gap={4} align="flex-start">
              <Text size="sm" c="danger" role="status">
                {errorText(t, list.code)}
              </Text>
              <Button
                size="xs"
                variant="default"
                onClick={() => void refreshSavedConversations(atoms)}
              >
                {t("Common.Retry")}
              </Button>
            </Stack>
          ) : list.status !== "loaded" ? (
            <Loader size="xs" aria-label={t("Coach.Conversations.Loading")} />
          ) : list.conversations.length === 0 ? (
            <Text size="sm" c="dimmed">
              {t("Coach.Conversations.Empty")}
            </Text>
          ) : (
            <Stack gap={0} className={classes.list}>
              {list.conversations.map((conversation) => (
                <Row
                  key={conversation.id}
                  conversation={conversation}
                  current={conversation.id === currentId}
                  unreadable={unreadable.has(conversation.id)}
                  onResume={() => {
                    void resumeSavedConversation(atoms, conversation.id).then(() => {
                      if (atoms.get(personalConversationAtom).id === conversation.id) {
                        setOpened(false);
                      }
                    });
                  }}
                  onDelete={() => setDeleting(conversation)}
                />
              ))}
            </Stack>
          )}
          {resumeError && (
            <Text size="xs" c="danger" mt={4} role="status" data-testid="saved-conversations-error">
              {errorText(t, resumeError)}
            </Text>
          )}
        </AppPopover.Dropdown>
      </AppPopover>
      <ConfirmModal
        opened={deleting !== null}
        title={t("Coach.Conversations.DeleteTitle")}
        description={t("Coach.Conversations.DeleteBody", { title: deleting?.title ?? "" })}
        confirmLabel={t("Common.Delete")}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (deleting) await deleteSavedConversation(atoms, deleting.id);
        }}
      />
    </>
  );
}
