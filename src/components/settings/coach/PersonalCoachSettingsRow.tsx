import { Button, Loader, Stack, Text } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PersonalCoachNoticeModal } from "@/components/coach/PersonalCoachNoticeModal";
import { SwitchRow } from "@/components/common/SwitchRow";
import { coachConnectionsAtom } from "@/state/coach";
import { coachConnectionHandlesAtom } from "@/state/coachAvailability";
import {
  personalCoachNoticeAcceptedAtom,
  isPersonalCoachNoticeChangedAtom,
  turnOffPersonalCoachAtom,
  withPersonalCoachNoticeAccepted,
} from "@/state/personalCoach";
import {
  personalCoachChangedCardDismissedAtom,
  personalCoachIntroDismissedAtom,
} from "@/state/personalCoachIntro";
import { usePersonalCoachErrorMessages } from "./useCoachErrorMessages";

/**
 * Inner body split out from `PersonalCoachSettingsRow` so `coachConnectionsAtom` (and its
 * keyring read) is deferred until `coachConnectionHandlesAtom` resolves in the wrapper.
 */
function PersonalCoachSettingsRowBody() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const errors = usePersonalCoachErrorMessages();
  const [connectionsState, reloadConnections] = useAtom(coachConnectionsAtom);
  const [accepted, setAccepted] = useAtom(personalCoachNoticeAcceptedAtom);
  const isChanged = useAtomValue(isPersonalCoachNoticeChangedAtom);
  const turnOff = useSetAtom(turnOffPersonalCoachAtom);
  const setIntroDismissed = useSetAtom(personalCoachIntroDismissedAtom);
  const setChangedCardDismissed = useSetAtom(personalCoachChangedCardDismissedAtom);
  // The connection whose notice is open: switching a connection on asks first.
  const [noticeFor, setNoticeFor] = useState<string | null>(null);

  if (connectionsState.status === "loading") {
    return <Loader size="xs" data-testid="personal-coach-settings-loading" />;
  }

  if (connectionsState.status === "failed") {
    return (
      <Stack gap="xs" align="flex-start" data-testid="personal-coach-settings-error">
        <Text size="sm" c="danger" role="alert">
          {errors[connectionsState.error]}
        </Text>
        <Button variant="default" size="xs" onClick={() => void reloadConnections()}>
          {t("Common.Retry")}
        </Button>
      </Stack>
    );
  }

  const { connections } = connectionsState;
  const anyOn = connections.some((connection) => accepted.includes(connection.handle));
  const noticeConnection =
    noticeFor === null
      ? undefined
      : connections.find((connection) => connection.handle === noticeFor);

  return (
    <Stack gap="sm" w="100%" align="stretch">
      {connections.length > 0 && (
        <Stack gap="xs" w="100%" data-testid="personal-coach-settings-list">
          {connections.map((connection) => {
            const on = accepted.includes(connection.handle);
            return (
              <SwitchRow
                key={connection.handle}
                label={connection.label}
                description={
                  isChanged(connection.handle)
                    ? t("Settings.Coach.PersonalCoach.NoticeChanged")
                    : undefined
                }
                checked={on}
                onChange={(checked) => {
                  if (checked) {
                    // Turning on goes through the notice; only accepting it turns the Coach on.
                    setNoticeFor(connection.handle);
                  } else {
                    turnOff(connection.handle);
                  }
                }}
              />
            );
          })}
        </Stack>
      )}
      {!anyOn && (
        <Stack gap="xs" align="flex-start" data-testid="personal-coach-settings-empty">
          <Text size="sm" c="dimmed">
            {t("Settings.Coach.PersonalCoach.NoneOn")}
          </Text>
          <Button
            variant="default"
            size="xs"
            onClick={() => {
              setIntroDismissed(false);
              setChangedCardDismissed(null);
              void navigate({ to: "/coach", search: { section: "games" } });
            }}
          >
            {t("Settings.Coach.PersonalCoach.ShowIntro")}
          </Button>
        </Stack>
      )}
      {noticeConnection && (
        <PersonalCoachNoticeModal
          provider={noticeConnection.label}
          onCancel={() => setNoticeFor(null)}
          onAccept={() => {
            setAccepted(withPersonalCoachNoticeAccepted(accepted, noticeConnection.handle));
            setNoticeFor(null);
          }}
        />
      )}
    </Stack>
  );
}

/**
 * Settings → AI row "Personal coach" (C1, C6; step 8, R4).
 * Waits for the initial handle check before reading connections, then lists every connection with
 * a switch (`SwitchRow`): turning one on opens the notice for it and only accepting turns the
 * Coach on; turning one off turns it off at once. A connection whose acceptance a new notice text
 * dropped says so under its name (step 8b). Shows loading/error states truthfully; while the
 * Coach is on for no connection, offers "Show the introduction" below the list.
 */
export function PersonalCoachSettingsRow() {
  const handles = useAtomValue(coachConnectionHandlesAtom);
  if (handles === null) {
    return <Loader size="xs" data-testid="personal-coach-settings-loading" />;
  }
  return <PersonalCoachSettingsRowBody />;
}
