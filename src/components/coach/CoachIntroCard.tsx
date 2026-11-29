import { Button, Card, Group, Select, Stack, Text, Title } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AiConnectionGate } from "@/components/panels/coach/AiModelSelection";
import { usePersonalCoachErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import {
  coachConnectionsAtom,
  coachSelectionAtom,
  effectiveCoachConnection,
  selectCoachConnection,
} from "@/state/coach";
import {
  assistantDockModeAtom,
  assistantPanelOpenAtom,
  coachConnectionHandlesAtom,
  coachEnabledAtom,
} from "@/state/coachAvailability";
import {
  personalCoachNoticeAcceptedAtom,
  withPersonalCoachNoticeAccepted,
} from "@/state/personalCoach";
import { personalCoachIntroDismissedAtom } from "@/state/personalCoachIntro";
import classes from "./CoachPage.module.css";
import { PersonalCoachNoticeModal } from "./PersonalCoachNoticeModal";

/**
 * Inner body mounted only when the introduction card is actually shown (Coach available,
 * not dismissed, and not already accepted for the known chosen connection).
 * Reads `coachConnectionsAtom` without mounting `coachModelsAtom` (no model fetch).
 */
function CoachIntroCardBody() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const errors = usePersonalCoachErrorMessages();
  const setDismissed = useSetAtom(personalCoachIntroDismissedAtom);
  const [accepted, setAccepted] = useAtom(personalCoachNoticeAcceptedAtom);
  const setDockMode = useSetAtom(assistantDockModeAtom);
  const setDockOpen = useSetAtom(assistantPanelOpenAtom);
  const [connectionsState, reloadConnections] = useAtom(coachConnectionsAtom);
  const [selection, setSelection] = useAtom(coachSelectionAtom);
  const [noticeOpen, setNoticeOpen] = useState(false);

  const readyConnections =
    connectionsState.status === "ready"
      ? connectionsState.connections.filter((connection) => connection.status === "ready")
      : [];
  const chosenConnection = effectiveCoachConnection(selection.connection, readyConnections);

  if (connectionsState.status === "loading") return null;

  const isAcceptedForChosen = Boolean(
    chosenConnection && accepted.includes(chosenConnection.handle),
  );
  if (isAcceptedForChosen) return null;

  const openAiSettings = () => {
    void navigate({ to: "/settings", search: { category: "coach" } });
  };

  return (
    <Card withBorder radius="lg" p="md" data-testid="coach-intro-card">
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          <Title order={3} size="h4">
            {t("PersonalCoach.Intro.Title")}
          </Title>
          <Button variant="subtle" size="xs" onClick={() => setDismissed(true)}>
            {t("PersonalCoach.Intro.Dismiss")}
          </Button>
        </Group>
        <Text size="sm" className={classes.introBody}>
          {t("PersonalCoach.Intro.Body")}
        </Text>
        <AiConnectionGate
          connectionsState={connectionsState}
          readyConnections={readyConnections}
          errors={errors}
          noConnectionText={t("PersonalCoach.NoConnection")}
          onReload={() => void reloadConnections()}
          onOpenSettings={openAiSettings}
        >
          <Group gap="sm" align="flex-end" wrap="wrap">
            {readyConnections.length >= 2 && (
              <Select
                size="sm"
                aria-label={t("Coach.Connection")}
                placeholder={t("Coach.ChooseConnection")}
                value={chosenConnection?.handle ?? null}
                data={readyConnections.map((c) => ({ value: c.handle, label: c.label }))}
                onChange={(value) => {
                  if (!value) return;
                  setSelection(selectCoachConnection(value));
                }}
              />
            )}
            <Button disabled={!chosenConnection} onClick={() => setNoticeOpen(true)}>
              {t("PersonalCoach.TurnOn")}
            </Button>
          </Group>
        </AiConnectionGate>
        {noticeOpen && chosenConnection && (
          <PersonalCoachNoticeModal
            provider={chosenConnection.label}
            onCancel={() => setNoticeOpen(false)}
            onAccept={() => {
              setAccepted(withPersonalCoachNoticeAccepted(accepted, chosenConnection.handle));
              setNoticeOpen(false);
              setDockMode("coach");
              setDockOpen(true);
            }}
          />
        )}
      </Stack>
    </Card>
  );
}

/**
 * Introduction card shown at the top of the Coach page while the Coach is available, the card
 * has not been put away, and the personal coach is not turned on for the chosen connection (C6).
 * Never reads the keyring or fetches models while hidden.
 */
export function CoachIntroCard() {
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const dismissed = useAtomValue(personalCoachIntroDismissedAtom);
  const handles = useAtomValue(coachConnectionHandlesAtom);
  const accepted = useAtomValue(personalCoachNoticeAcceptedAtom);
  const selection = useAtomValue(coachSelectionAtom);

  if (!coachEnabled || dismissed || handles === null) return null;

  // Avoid a keyring read when the known chosen handle is already accepted.
  const knownChosenHandle =
    selection.connection && handles.includes(selection.connection)
      ? selection.connection
      : handles.length === 1
        ? handles[0]
        : null;
  if (knownChosenHandle && accepted.includes(knownChosenHandle)) {
    return null;
  }

  return <CoachIntroCardBody />;
}
