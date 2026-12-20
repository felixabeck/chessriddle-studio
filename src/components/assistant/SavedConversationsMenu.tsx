import { Button, Group, Loader, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import { useAtomValue, useStore } from "jotai";
import { Check, History, Pencil, Search, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SavedConversationEntry, SavedConversationError } from "@/bindings";
import AppPopover from "@/components/common/AppPopover";
import ConfirmModal from "@/components/common/ConfirmModal";
import { IconAction } from "@/components/common/IconAction";
import { savedConversationErrorCode } from "@/platform/coach";
import { personalConversationAtom } from "@/state/personalCoach";
import {
  conversationLabel,
  deleteSavedConversation,
  MAX_TITLE_CHARS,
  refreshSavedConversations,
  renameSavedConversation,
  resumeSavedConversation,
  savedConversationResumeErrorAtom,
  savedConversationListAtom,
  unreadableConversationsAtom,
} from "@/state/savedConversations";
import { formatRelativeTime } from "@/utils/format";
import { isPlainEscape } from "@/utils/keyboardOwnership";
import {
  type ConversationPeriod,
  groupConversations,
  matchingConversations,
} from "./savedConversationGroups";
import classes from "./SavedConversationsMenu.module.css";

/** 28rem, but never wider than the window. */
const LIST_WIDTH = "min(28rem, calc(100vw - 16px))";
/** The search is offered from this many conversations on; fewer are seen at a glance. */
const SEARCH_FROM_CONVERSATIONS = 9;

function errorText(
  t: ReturnType<typeof useTranslation>["t"],
  code: SavedConversationError | "unreadable",
  failed = t("Coach.Conversations.Failed"),
): string {
  if (code === "unreadable") return t("Coach.Conversations.Unreadable");
  if (code === "notFound") return t("Coach.Conversations.Gone");
  if (code === "unavailable") return t("Coach.Conversations.Unavailable");
  return failed;
}

function periodText(t: ReturnType<typeof useTranslation>["t"], period: ConversationPeriod): string {
  if (period === "today") return t("Coach.Conversations.Today");
  if (period === "yesterday") return t("Coach.Conversations.Yesterday");
  if (period === "lastSevenDays") return t("Coach.Conversations.LastSevenDays");
  return t("Coach.Conversations.Older");
}

/** The name field in place of a row's title. Escape is handled by the dropdown. */
function RenameForm({
  conversation,
  when,
  saving,
  onSave,
  onClose,
}: {
  conversation: SavedConversationEntry;
  when: string;
  saving: boolean;
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(() => conversationLabel(conversation));
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const save = async () => {
    if (saving) return;
    setError(null);
    try {
      await onSave(name);
      onClose();
    } catch (cause) {
      setError(
        errorText(t, savedConversationErrorCode(cause), t("Coach.Conversations.RenameFailed")),
      );
    }
  };

  return (
    <form
      className={classes.form}
      onSubmit={(event) => {
        event.preventDefault();
        // The list is rendered in a portal, but its events still reach the forms around the menu.
        event.stopPropagation();
        void save();
      }}
    >
      <TextInput
        ref={inputRef}
        size="sm"
        aria-label={t("Coach.Conversations.Name")}
        placeholder={conversation.title}
        maxLength={MAX_TITLE_CHARS}
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
        readOnly={saving}
        error={error}
      />
      <div className={classes.meta}>
        <Text size="xs" c="dimmed" className={classes.when}>
          {when}
        </Text>
        <IconAction
          label={t("Common.Save")}
          type="submit"
          size="sm"
          variant="subtle"
          pending={saving}
        >
          <Check size="0.875rem" />
        </IconAction>
        <IconAction
          label={t("Common.Cancel")}
          size="sm"
          variant="subtle"
          color="gray"
          disabled={saving}
          onClick={onClose}
        >
          <X size="0.875rem" />
        </IconAction>
      </div>
    </form>
  );
}

function Row({
  conversation,
  now,
  current,
  unreadable,
  renaming,
  savingName,
  onResume,
  onRename,
  onRenameStart,
  onRenameEnd,
  onDelete,
}: {
  conversation: SavedConversationEntry;
  now: number;
  current: boolean;
  unreadable: boolean;
  renaming: boolean;
  savingName: boolean;
  onResume: () => void;
  onRename: (name: string) => Promise<void>;
  onRenameStart: () => void;
  onRenameEnd: () => void;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation();
  const openRef = useRef<HTMLButtonElement>(null);
  const wasRenaming = useRef(false);
  const title = conversationLabel(conversation);
  const when = formatRelativeTime(Math.min(conversation.updatedAt, now), now, i18n.language);

  // The name field takes the focus with it when it goes: the row keeps it.
  useEffect(() => {
    if (wasRenaming.current && !renaming) {
      const page = openRef.current?.ownerDocument ?? document;
      const active = page.activeElement;
      if (active === null || active === page.body) openRef.current?.focus();
    }
    wasRenaming.current = renaming;
  }, [renaming]);

  return (
    <div
      className={classes.row}
      data-current={current || undefined}
      data-testid="saved-conversation"
    >
      {renaming ? (
        <RenameForm
          conversation={conversation}
          when={when}
          saving={savingName}
          onSave={onRename}
          onClose={onRenameEnd}
        />
      ) : (
        <>
          <UnstyledButton
            ref={openRef}
            className={classes.open}
            // The open one stays enabled, so the first focus is not one of its actions.
            disabled={unreadable}
            onClick={onResume}
            aria-label={t("Coach.Conversations.Open", { title })}
            aria-current={current || undefined}
          >
            <Text size="sm" lineClamp={2} className={classes.title}>
              {title}
            </Text>
            <Text size="xs" c="dimmed" component="div" className={classes.meta}>
              {unreadable
                ? t("Coach.Conversations.Unreadable")
                : current
                  ? t("Coach.Conversations.Current", { when })
                  : when}
            </Text>
          </UnstyledButton>
          <Group gap={4} wrap="nowrap" className={classes.actions}>
            {!unreadable && (
              <IconAction
                label={t("Coach.Conversations.Rename", { title })}
                size="sm"
                variant="subtle"
                color="gray"
                onClick={onRenameStart}
              >
                <Pencil size="0.875rem" />
              </IconAction>
            )}
            <IconAction
              label={t("Coach.Conversations.Delete", { title })}
              size="sm"
              variant="subtle"
              color="gray"
              onClick={onDelete}
            >
              <Trash2 size="0.875rem" />
            </IconAction>
          </Group>
        </>
      )}
    </div>
  );
}

/**
 * The saved conversations beside "New conversation": the most recently changed first, by day, the
 * current one marked. Choosing one resumes it; each can be named, and deleted after a
 * confirmation. A longer list can be searched.
 */
export function SavedConversationsMenu() {
  const { t } = useTranslation();
  const atoms = useStore();
  const headingId = useId();
  const list = useAtomValue(savedConversationListAtom);
  const resumeError = useAtomValue(savedConversationResumeErrorAtom);
  const unreadable = useAtomValue(unreadableConversationsAtom);
  const currentId = useAtomValue(personalConversationAtom).id;
  const [opened, setOpened] = useState(false);
  // The time the list was opened: every row's age and day is told from it. The rows are built
  // while the list is closed too, so it is a real time from the start.
  const [now, setNow] = useState(() => Date.now());
  const [query, setQuery] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [savingName, setSavingName] = useState(false);
  const [deleting, setDeleting] = useState<SavedConversationEntry | null>(null);

  const conversations = list.status === "loaded" ? list.conversations : [];
  const searchable = conversations.length >= SEARCH_FROM_CONVERSATIONS;
  const shown = searchable ? matchingConversations(conversations, query) : conversations;

  // A name on its way to the store keeps its field, so a failure has a place to show.
  const cancelRename = () => {
    if (!savingName) setRenamingId(null);
  };

  const rename = async (conversation: SavedConversationEntry, name: string) => {
    setSavingName(true);
    try {
      await renameSavedConversation(atoms, conversation, name);
    } finally {
      setSavingName(false);
    }
  };

  const open = (next: boolean) => {
    setOpened(next);
    if (!next) return;
    setNow(Date.now());
    setQuery("");
    setRenamingId(null);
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
        <AppPopover.Dropdown
          data-testid="saved-conversations"
          onKeyDownCapture={(event) => {
            // Escape leaves the name field first; the next one closes the list.
            if (renamingId === null || !isPlainEscape(event.nativeEvent)) return;
            event.preventDefault();
            event.stopPropagation();
            cancelRename();
          }}
        >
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
          ) : conversations.length === 0 ? (
            <Text size="sm" c="dimmed">
              {t("Coach.Conversations.Empty")}
            </Text>
          ) : (
            <>
              {searchable && (
                <TextInput
                  type="search"
                  size="sm"
                  mb="xs"
                  aria-label={t("Coach.Conversations.Search")}
                  placeholder={t("Coach.Conversations.Search")}
                  leftSection={<Search size="1rem" aria-hidden />}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.currentTarget.value);
                    cancelRename();
                  }}
                />
              )}
              {shown.length === 0 ? (
                <Text size="sm" c="dimmed" role="status">
                  {t("Common.NoResults")}
                </Text>
              ) : (
                <div className={classes.list}>
                  {groupConversations(shown, now).map(({ period, conversations: rows }) => (
                    <div
                      key={period}
                      role="group"
                      aria-labelledby={`${headingId}-${period}`}
                      className={classes.group}
                    >
                      <Text
                        id={`${headingId}-${period}`}
                        size="xs"
                        c="dimmed"
                        className={classes.period}
                      >
                        {periodText(t, period)}
                      </Text>
                      {rows.map((conversation) => (
                        <Row
                          key={conversation.id}
                          conversation={conversation}
                          now={now}
                          current={conversation.id === currentId}
                          unreadable={unreadable.has(conversation.id)}
                          renaming={conversation.id === renamingId}
                          savingName={savingName}
                          onResume={() => {
                            void resumeSavedConversation(atoms, conversation.id).then(() => {
                              if (atoms.get(personalConversationAtom).id === conversation.id) {
                                setOpened(false);
                              }
                            });
                          }}
                          onRename={(name) => rename(conversation, name)}
                          onRenameStart={() => {
                            if (!savingName) setRenamingId(conversation.id);
                          }}
                          onRenameEnd={() =>
                            setRenamingId((id) => (id === conversation.id ? null : id))
                          }
                          onDelete={() => setDeleting(conversation)}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </>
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
        description={t("Coach.Conversations.DeleteBody", {
          title: deleting ? conversationLabel(deleting) : "",
        })}
        confirmLabel={t("Common.Delete")}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (deleting) await deleteSavedConversation(atoms, deleting.id);
        }}
      />
    </>
  );
}
