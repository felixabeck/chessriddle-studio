import { Button, Group, Paper, Stack, Text } from "@mantine/core";
import { useId } from "react";
import { useTranslation } from "react-i18next";

type PersonalCoachSetupCardProps = {
  /** True while a start procedure runs; "Start" waits for it. */
  starting: boolean;
  onStart: () => void;
  onNotNow: () => void;
};

/**
 * The start card in the dock's empty personal Coach conversation (step 10, U1): says what the
 * setup conversation is, starts it, or is put away with "Not now". The panel's tier-2 inset
 * surface, like the proposal cards inside the same panel.
 */
export function PersonalCoachSetupCard({
  starting,
  onStart,
  onNotNow,
}: PersonalCoachSetupCardProps) {
  const { t } = useTranslation();
  const titleId = useId();
  return (
    <Paper
      component="section"
      variant="inset"
      withBorder
      p="sm"
      radius="md"
      aria-labelledby={titleId}
      data-testid="personal-coach-setup-card"
    >
      <Stack gap="xs">
        <Text component="h3" id={titleId} size="sm" fw={600} m={0}>
          {t("PersonalCoach.Setup.CardTitle")}
        </Text>
        <Text size="sm">{t("PersonalCoach.Setup.CardBody")}</Text>
        <Group gap="xs" wrap="wrap">
          <Button
            size="sm"
            variant="filled"
            disabled={starting}
            onClick={onStart}
            data-testid="personal-coach-setup-start"
          >
            {t("PersonalCoach.Setup.Start")}
          </Button>
          <Button
            size="sm"
            variant="subtle"
            onClick={onNotNow}
            data-testid="personal-coach-setup-not-now"
          >
            {t("PersonalCoach.Setup.NotNow")}
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}
