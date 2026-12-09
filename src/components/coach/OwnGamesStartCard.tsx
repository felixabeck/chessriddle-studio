import { Button, Card, Group, Stack, Text, Title } from "@mantine/core";
import { Plus, UserPlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import classes from "./CoachPage.module.css";

interface OwnGamesStartCardProps {
  onConnectAccount: () => void;
  onAddName: () => void;
}

/**
 * The Coach page's first step while Studio does not know which games are the player's: what the
 * page does without any AI connection, and the two ways to name the player's games.
 */
export function OwnGamesStartCard({ onConnectAccount, onAddName }: OwnGamesStartCardProps) {
  const { t } = useTranslation();

  return (
    <Card
      withBorder
      radius="lg"
      p="md"
      className={`${classes.card} wrap-anywhere`}
      data-testid="coach-own-games-start"
    >
      <Stack gap="sm">
        <Title order={2} size="h4">
          {t("Coach.Start.Title")}
        </Title>
        <Text size="sm" className={classes.introBody}>
          {t("Coach.Start.Body")}
        </Text>
        <Text size="sm" className={classes.introBody}>
          {t("Coach.Start.FirstStep")}
        </Text>
        <Group gap="sm" wrap="wrap">
          <Button leftSection={<UserPlus size="1rem" />} onClick={onConnectAccount}>
            {t("Coach.Start.ConnectAccount")}
          </Button>
          <Button variant="default" leftSection={<Plus size="1rem" />} onClick={onAddName}>
            {t("Coach.Start.AddName")}
          </Button>
        </Group>
      </Stack>
    </Card>
  );
}
