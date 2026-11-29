import { Button, Loader, Stack, Text } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { SwitchRow } from "@/components/common/SwitchRow";
import { coachConnectionsAtom } from "@/state/coach";
import { coachConnectionHandlesAtom } from "@/state/coachAvailability";
import {
  personalCoachNoticeAcceptedAtom,
  withoutPersonalCoachNoticeAccepted,
} from "@/state/personalCoach";
import { personalCoachIntroDismissedAtom } from "@/state/personalCoachIntro";
import { usePersonalCoachErrorMessages } from "./useCoachErrorMessages";

/**
 * Settings → AI row "Personal coach" (C1, C6).
 * Lists existing connections for which the personal coach is on (using `SwitchRow`) and lets
 * the user turn each one off. Shows loading/error states truthfully; when ready and on for no
 * existing connection, offers "Show the introduction".
 */
function PersonalCoachSettingsRowBody() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const errors = usePersonalCoachErrorMessages();
  const [connectionsState, reloadConnections] = useAtom(coachConnectionsAtom);
  const [accepted, setAccepted] = useAtom(personalCoachNoticeAcceptedAtom);
  const setIntroDismissed = useSetAtom(personalCoachIntroDismissedAtom);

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

  const enabledConnections = connectionsState.connections.filter((connection) =>
    accepted.includes(connection.handle),
  );

  if (enabledConnections.length === 0) {
    return (
      <Stack gap="xs" align="flex-start" data-testid="personal-coach-settings-empty">
        <Text size="sm" c="dimmed">
          {t("Settings.Coach.PersonalCoach.NoneOn")}
        </Text>
        <Button
          variant="default"
          size="xs"
          onClick={() => {
            setIntroDismissed(false);
            void navigate({ to: "/coach", search: { section: "games" } });
          }}
        >
          {t("Settings.Coach.PersonalCoach.ShowIntro")}
        </Button>
      </Stack>
    );
  }

  return (
    <Stack gap="xs" w="100%" data-testid="personal-coach-settings-list">
      {enabledConnections.map((connection) => (
        <SwitchRow
          key={connection.handle}
          label={connection.label}
          checked
          onChange={(checked) => {
            if (!checked) {
              setAccepted(withoutPersonalCoachNoticeAccepted(accepted, connection.handle));
            }
          }}
        />
      ))}
    </Stack>
  );
}

/**
 * Settings → AI row "Personal coach" (C1, C6).
 * Waits for the initial handle check before reading connections, then lists existing connections
 * for which the personal coach is on (using `SwitchRow`) and lets the user turn each one off.
 * Shows loading/error states truthfully; when ready and on for no existing connection, offers
 * "Show the introduction".
 */
export function PersonalCoachSettingsRow() {
  const handles = useAtomValue(coachConnectionHandlesAtom);
  if (handles === null) {
    return <Loader size="xs" data-testid="personal-coach-settings-loading" />;
  }
  return <PersonalCoachSettingsRowBody />;
}
