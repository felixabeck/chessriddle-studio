import { Button, Group, Stack, Text } from "@mantine/core";
import { useAtom, useSetAtom, useStore as useJotaiStore } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { currentTabAtom, tabsAtom, updateTabById } from "@/state/atoms";
import { failureSentence } from "@/components/files/notifyError";
import type { TreeStore } from "@/state/store/tree";
import {
  isDraftGameOrigin,
  isRepertoireTab,
  sameTabOwner,
  saveToFile,
  type Tab,
  type UpdateTab,
} from "@/utils/tabs";
import { getFileFreshness, saveFileConflictVersion, useFileFreshness } from "@/state/fileFreshness";
import AppModal from "../common/AppModal";
import { GameNameFields } from "../boards/GameNameModal";
import { useTabCommands, type RetireIntent } from "./TabCommands";
import {
  applyGameNames,
  initialGameNames,
  withGameNames,
  type GameNames,
} from "../boards/gameNames";

/** What follows the answer: the end of the tab's owner, another game shown, or a game added. */
type ConfirmIntent = RetireIntent | "switchGame" | "addGame";

/**
 * What waits for the answer. `intent` "close": the tab closes; "newAnalysis": its game is replaced
 * by a new analysis; "paste": by a pasted game; "switchGame": the tab shows another game;
 * "addGame": a game is added to the tab's file after the save.
 */
type PendingChange<Intent extends ConfirmIntent> = {
  tabId: string;
  store: TreeStore;
  intent: Intent;
};

function ConfirmChangesModal({
  pendingClose,
  tab,
  updateTab,
  onCancel,
  onDiscard,
  onSaved,
}: {
  tab?: Tab;
  updateTab?: UpdateTab;
  onCancel: () => void;
  onSaved: () => void;
} & (
  | {
      pendingClose: PendingChange<Exclude<ConfirmIntent, "addGame">> | null;
      /** Goes on without the changes. */
      onDiscard: () => void;
    }
  // Adding a game needs the save, so the button beside it cancels.
  | { pendingClose: PendingChange<"addGame"> | null; onDiscard?: undefined }
)) {
  const { t } = useTranslation();
  const { showTab } = useTabCommands();
  const [currentTab] = useAtom(currentTabAtom);
  const setTabs = useSetAtom(tabsAtom);
  const jotaiStore = useJotaiStore();
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [savePending, setSavePending] = useState(false);
  const targetTab = tab ?? currentTab;
  const targetStore = pendingClose?.store;
  const modalOpen = pendingClose !== null;
  // The dialog keeps its wording while it fades out after pendingClose has been cleared.
  const [shownIntent, setShownIntent] = useState<ConfirmIntent>("close");
  if (pendingClose && pendingClose.intent !== shownIntent) setShownIntent(pendingClose.intent);
  const intent = pendingClose?.intent ?? shownIntent;
  const freshness = useFileFreshness(targetTab?.value ?? "");
  // A new game is named before its first save here too, with the fields of the Save dialog.
  const naming = !!targetTab && isDraftGameOrigin(targetTab.gameOrigin) && !!targetStore;
  const [names, setNames] = useState<GameNames | null>(null);
  if (modalOpen && naming && names === null)
    setNames(initialGameNames(targetStore!.getState().headers));
  if (!modalOpen && names !== null) setNames(null);
  // A failed save's reason belongs to the question it was shown under.
  if (!modalOpen && saveMessage !== null) setSaveMessage(null);
  // Admission needs the workspace's committed tab and its callback, as BoardAnalysis passes them.
  const updateTabs: UpdateTab =
    updateTab ?? ((tabId, update, onAdmitted) => updateTabById(setTabs, tabId, update, onAdmitted));

  async function save() {
    if (!targetTab || !targetStore) return;
    if (savePending) return;
    setSavePending(true);
    setSaveMessage(null);
    if (freshness.state === "unavailable") {
      try {
        const saved = await saveFileConflictVersion(targetTab.value);
        if (saved === "unregistered") {
          showTab(targetTab.value);
          onCancel();
          return;
        }
        const current = jotaiStore
          .get(tabsAtom)
          .find((candidate) => candidate.value === targetTab.value);
        const currentOwner = sameTabOwner(current, targetTab);
        const dirty = targetStore.getState().dirty;
        if (saved && currentOwner && !dirty) {
          onSaved();
        } else {
          setSaveMessage(
            t(
              currentOwner && dirty && getFileFreshness(targetTab.value).state === "verified"
                ? "Tab.SaveSuperseded"
                : "FileFreshness.SaveAsNewGameFailed",
            ),
          );
        }
      } catch (error) {
        setSaveMessage(failureSentence(error, t) ?? null);
      } finally {
        setSavePending(false);
      }
      return;
    }
    if (naming && names)
      applyGameNames({
        store: targetStore,
        tab: targetTab,
        updateTab: updateTabs,
        next: withGameNames(targetStore.getState().headers, names),
      });
    const result = await saveToFile({
      updateTab: updateTabs,
      getTab: (tabId) => jotaiStore.get(tabsAtom).find((candidate) => candidate.value === tabId),
      tab: targetTab,
      store: targetStore,
      isUserSave: true,
    });
    if (result === "saved") {
      setSavePending(false);
      onSaved();
      return;
    }
    if (result === "conflict") {
      setSavePending(false);
      showTab(targetTab.value);
      onCancel();
      return;
    }
    if (result === "superseded") {
      setSaveMessage(t("Tab.SaveSuperseded"));
      setSavePending(false);
      return;
    }
    if (typeof result === "object" && result.status === "failed") {
      setSaveMessage(failureSentence(result.error, t) ?? null);
    }
    setSavePending(false);
  }

  const context = isRepertoireTab(targetTab) ? "chapter" : undefined;
  const textsByIntent: Record<ConfirmIntent, { question: string; discard: string; save: string }> =
    {
      close: {
        question: t("Tab.UnsavedChangesConfirm"),
        discard: t("Tab.CloseWithoutSaving"),
        save: t("Tab.SaveAndClose"),
      },
      newAnalysis: {
        question: t("Tab.UnsavedChangesConfirmNewAnalysis"),
        discard: t("Tab.StartNewWithoutSaving"),
        save: t("Tab.SaveAndStartNew"),
      },
      paste: {
        question: t("Tab.UnsavedChangesConfirmPaste"),
        discard: t("Tab.ReplaceWithoutSaving"),
        save: t("Tab.SaveAndReplace"),
      },
      switchGame: {
        question: t("Tab.UnsavedChangesConfirmSwitchGame", { context }),
        discard: t("Tab.ContinueWithoutSaving"),
        save: t("Tab.SaveAndContinue"),
      },
      addGame: {
        question: t("Tab.UnsavedChangesConfirmAddGame", { context }),
        discard: t("Common.Cancel"),
        save: t("Tab.SaveAndAddGame", { context }),
      },
    };
  const texts = textsByIntent[intent];

  return (
    <AppModal
      opened={modalOpen}
      onClose={onCancel}
      pending={savePending}
      title={t("Tab.UnsavedChanges")}
    >
      <Stack>
        <div>
          <Text>{texts.question}</Text>
          {saveMessage && (
            <Text c="danger" role="alert">
              {saveMessage}
            </Text>
          )}
        </div>
        {naming && names && (
          <GameNameFields
            names={names}
            onChange={setNames}
            repertoire={isRepertoireTab(targetTab)}
          />
        )}

        <Group justify="right">
          <Button variant="default" onClick={onDiscard ?? onCancel} disabled={savePending}>
            {texts.discard}
          </Button>
          <Button onClick={() => void save()} disabled={savePending}>
            {texts.save}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}

export default ConfirmChangesModal;
