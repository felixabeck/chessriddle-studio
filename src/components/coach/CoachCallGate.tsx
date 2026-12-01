import { Button, Group, Stack, Text } from "@mantine/core";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CoachError } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import {
  AiConnectionGate,
  AiModelButton,
  aiSelectionHint,
  useAiModelSelection,
} from "@/components/panels/coach/AiModelSelection";
import { AiSelectionHint } from "@/components/panels/coach/AiSelectionHint";
import { useTabCommands } from "@/components/tabs/TabCommands";
import { assistantDockModeAtom, assistantPanelOpenAtom } from "@/state/coachAvailability";
import { personalCoachNoticeAcceptedAtom } from "@/state/personalCoach";
import { requestSettingsNavigation } from "@/state/settingsNavigation";

/**
 * The states of a Coach dialog that sends something to a provider (Coach 5a, 5b): no connection
 * (with the way to Settings), a connection to choose, and the personal Coach off for the chosen
 * connection (with the way to the Coach). Only when the personal Coach is on for the chosen
 * connection are the children shown, with the provider's name; nothing is sent before that.
 */
export function CoachCallGate({
  errors,
  noConnectionText,
  coachOffText,
  testIdPrefix,
  onClose,
  children,
}: {
  errors: Record<CoachError, string>;
  noConnectionText: string;
  coachOffText: (provider: string) => string;
  /** `<prefix>-choose-connection` and `<prefix>-coach-off` name the two states for tests. */
  testIdPrefix: string;
  onClose: () => void;
  children: (provider: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const store = useStore();
  const { showPageTab } = useTabCommands();
  const modelSelection = useAiModelSelection();
  const { connectionsState, connections, reloadConnections, chosen } = modelSelection;
  const accepted = useAtomValue(personalCoachNoticeAcceptedAtom);
  const setDockMode = useSetAtom(assistantDockModeAtom);
  const setDockOpen = useSetAtom(assistantPanelOpenAtom);

  const openAiSettings = () => {
    onClose();
    requestSettingsNavigation({ kind: "category", category: "coach" }, store);
    void showPageTab("settings");
  };
  const openCoach = () => {
    onClose();
    setDockMode("coach");
    setDockOpen(true);
  };

  const personalCoachOff = Boolean(
    chosen.connection && !accepted.includes(chosen.connection.handle),
  );

  return (
    <AiConnectionGate
      connectionsState={connectionsState}
      readyConnections={connections}
      errors={errors}
      noConnectionText={noConnectionText}
      onReload={() => void reloadConnections()}
      onOpenSettings={openAiSettings}
    >
      {!chosen.connection ? (
        <Stack gap="xs" align="flex-start" data-testid={`${testIdPrefix}-choose-connection`}>
          <AiModelButton state={modelSelection} errors={errors} position="top-start" />
          <AiSelectionHint
            text={aiSelectionHint(modelSelection, errors, t) ?? t("Coach.Hint.ChooseConnection")}
            onRetry={modelSelection.retryModels}
          />
        </Stack>
      ) : personalCoachOff ? (
        <Stack gap="sm" align="flex-start" data-testid={`${testIdPrefix}-coach-off`}>
          <Text size="sm">{coachOffText(chosen.connection.label)}</Text>
          <Group gap="xs">
            <Button variant="default" onClick={openCoach}>
              {t("Coach.Import.OpenCoach")}
            </Button>
            {connections.length > 1 && (
              <AiModelButton state={modelSelection} errors={errors} position="top-start" />
            )}
          </Group>
        </Stack>
      ) : (
        children(chosen.connection.label)
      )}
    </AiConnectionGate>
  );
}

/** The question before a run with something in it is discarded (Coach 5a, 5b). */
export function DiscardQuestion({
  opened,
  title,
  body,
  keepLabel,
  confirmLabel,
  testId,
  onKeep,
  onDiscard,
}: {
  opened: boolean;
  title: string;
  body: string;
  keepLabel: string;
  confirmLabel: string;
  /** The modal's test id; its buttons are `<testId>-keep` and `<testId>-confirm`. */
  testId: string;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  return (
    <AppModal
      opened={opened}
      onClose={onKeep}
      title={title}
      size="sm"
      centered
      data-testid={testId}
    >
      <Stack gap="md">
        <Text size="sm">{body}</Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={onKeep} data-testid={`${testId}-keep`}>
            {keepLabel}
          </Button>
          <Button color="danger" onClick={onDiscard} data-testid={`${testId}-confirm`}>
            {confirmLabel}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
