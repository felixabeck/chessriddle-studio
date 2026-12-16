import { Alert, Button, Card, Group, Paper, Stack, Text, Title } from "@mantine/core";
import { useAtom } from "jotai";
import { AlertCircle } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SwitchRow, SwitchRowLayout } from "@/components/common/SwitchRow";
import { coachLookupAtom } from "@/state/atoms";
import {
  DEFAULT_COACH_LOOKUP,
  isLookupOn,
  type LookupSource,
  lookupSourceKey,
  lookupSourceOf,
  MAX_LOOKUP_OFF,
  missingLookupSources,
  withLookup,
} from "@/state/coachLookup";
import { databaseHandleKey, type ManagedDatabaseInfo } from "@/utils/db";
import { databaseDisplayName } from "@/components/databases/databaseLookup";
import classes from "./CoachPage.module.css";

function missingTitle(source: LookupSource): string {
  switch (source.kind) {
    case "database":
      return source.fileName;
    case "collection":
      return source.id;
    case "opponent":
      return source.linkId;
  }
}

/** The switch result as the card shows it: a refused switch says why. */
export function useLookupSwitch() {
  const [preference, setPreference] = useAtom(coachLookupAtom);
  const [full, setFull] = useState(false);
  const toggle = (source: LookupSource, on: boolean) => {
    const next = withLookup(preference, source, on);
    setFull(next === "full");
    if (typeof next !== "string") setPreference(next);
  };
  return { preference, setPreference, toggle, full };
}

/**
 * The databases the Coach may look up (step 18, E): every database of the Library unless the
 * player switches it off here or in the Library, apart from the Game sources that decide which
 * games count as the player's own.
 */
export function LookupsCard({
  databases,
  unreadFileNames = [],
  loadError,
  onRetry,
}: {
  databases: readonly ManagedDatabaseInfo[] | null;
  /** Databases the listing could not read: their switches stay, they are not "missing". */
  unreadFileNames?: readonly string[];
  loadError: unknown;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const { preference, setPreference, toggle, full } = useLookupSwitch();
  // A database that failed to open keeps its switch: the switch is by name, not by content.
  const listed = databases ?? [];
  const missing = databases ? missingLookupSources(preference, databases, unreadFileNames) : [];

  return (
    <Card
      withBorder
      radius="lg"
      p="md"
      className={`${classes.card} wrap-anywhere`}
      data-testid="coach-lookups-card"
    >
      <Stack gap="md">
        <div className={classes.sectionHeading}>
          <Title order={2} size="h4">
            {t("Coach.Lookups.Title")}
          </Title>
        </div>
        <Text size="sm" c="dimmed">
          {t("Coach.Lookups.Intro")}
        </Text>
        {preference.unreadable ? (
          <Alert
            color="warning"
            variant="light"
            icon={<AlertCircle size="1rem" />}
            data-testid="coach-lookups-unreadable"
          >
            <Group justify="space-between" gap="sm" wrap="wrap">
              <Text size="sm">{t("Coach.Lookups.Unreadable")}</Text>
              <Button
                size="xs"
                variant="default"
                onClick={() => setPreference(DEFAULT_COACH_LOOKUP)}
              >
                {t("Coach.Lookups.Reset")}
              </Button>
            </Group>
          </Alert>
        ) : loadError ? (
          <Alert color="danger" variant="light" icon={<AlertCircle size="1rem" />}>
            <Group justify="space-between" gap="sm" wrap="wrap">
              <Text size="sm">{t("Coach.YourGames.SourcesLoadFailed")}</Text>
              <Button size="xs" variant="default" onClick={onRetry}>
                {t("Common.Retry")}
              </Button>
            </Group>
          </Alert>
        ) : listed.length === 0 && missing.length === 0 ? (
          <Text size="sm" c="dimmed">
            {databases ? t("Coach.Lookups.NoDatabases") : t("Common.Loading")}
          </Text>
        ) : (
          <Paper variant="inset" p="sm" radius="md">
            <Stack gap={0}>
              {listed.map((database) => {
                const source = lookupSourceOf(database);
                const title = database.collection?.name ?? databaseDisplayName(database);
                return (
                  <SwitchRow
                    key={databaseHandleKey(database.file)}
                    className={classes.sourceRow}
                    data-testid="coach-lookup-row"
                    label={title}
                    switchLabel={t("Coach.Lookups.Toggle", { name: title })}
                    checked={isLookupOn(preference, source)}
                    onChange={(on) => toggle(source, on)}
                  />
                );
              })}
              {missing.map((source) => (
                <SwitchRowLayout
                  key={lookupSourceKey(source)}
                  className={classes.sourceRow}
                  data-testid="coach-lookup-row"
                  label={missingTitle(source)}
                  end={
                    <Button size="xs" variant="subtle" onClick={() => toggle(source, true)}>
                      {t("Coach.YourGames.RemoveMissingSource")}
                    </Button>
                  }
                >
                  <Text size="xs" c="dimmed">
                    {t("Coach.Lookups.Missing")}
                  </Text>
                </SwitchRowLayout>
              ))}
            </Stack>
          </Paper>
        )}
        {full && (
          <Text size="xs" c="danger" data-testid="coach-lookups-full">
            {t("Coach.Lookups.Full", { max: MAX_LOOKUP_OFF })}
          </Text>
        )}
      </Stack>
    </Card>
  );
}
