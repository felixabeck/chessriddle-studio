import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Paper,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { AlertCircle, Plus, TriangleAlert, X } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import { SwitchRow, SwitchRowLayout } from "@/components/common/SwitchRow";
import type { BackgroundReviewSourceStatus } from "@/state/atoms/backgroundReviewState";
import {
  addOwnName,
  effectiveOwnNames,
  excludeGameSource,
  includeGameSource,
  MAX_OWN_NAME_LENGTH,
  MAX_OWN_NAMES,
  markGameSource,
  normalizeOwnName,
  type OwnGamesIdentity,
  removeOwnName,
  unmarkGameSource,
} from "@/state/ownGamesIdentity";
import type { CatalogGameSource } from "@/utils/coach/gameSources";
import { collectNameSuggestions, SUGGESTION_MIN_SHARE } from "@/utils/coach/nameSuggestion";
import type { Session } from "@/utils/session";
import classes from "./CoachPage.module.css";

interface YourGamesCardProps {
  sessions: readonly Session[];
  identity: OwnGamesIdentity;
  onChangeIdentity: (next: OwnGamesIdentity) => void;
  sources: readonly CatalogGameSource[];
  sourceStatuses: Record<string, BackgroundReviewSourceStatus>;
  sourcesLoadError: unknown;
  onRetrySources: () => void;
}

function accountLabels(sessions: readonly Session[]): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  const push = (label: string) => {
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  };
  for (const session of sessions) {
    if (session.lichess?.username) {
      push(`${session.lichess.username} (Lichess)`);
    }
    if (session.chessCom?.username) {
      push(`${session.chessCom.username} (Chess.com)`);
    }
    if (!session.lichess?.username && !session.chessCom?.username && session.alias) {
      push(session.alias);
    }
  }
  return labels;
}

export function YourGamesCard({
  sessions,
  identity,
  onChangeIdentity,
  sources,
  sourceStatuses,
  sourcesLoadError,
  onRetrySources,
}: YourGamesCardProps) {
  const { t } = useTranslation();
  const [nameDraft, setNameDraft] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const accounts = accountLabels(sessions);
  const hasAnyName = accounts.length > 0 || identity.names.length > 0;
  const activeSources = sources.filter((s) => s.active && s.status !== "missing");
  const hasAnySource = activeSources.length > 0;

  let totalUnmatched = 0;
  for (const status of Object.values(sourceStatuses)) {
    if (status.kind === "ok") {
      totalUnmatched += status.unmatchedGames;
    }
  }

  // Offered until the name is one of the user's; the counts follow at the next listing.
  const nameSuggestions = collectNameSuggestions(
    sourceStatuses,
    effectiveOwnNames(identity.names, sessions),
  );
  // Named only when one player leads: no other name is as frequent, and it plays in at least
  // that share of all unmatched games.
  const [leadingSuggestion, nextSuggestion] = nameSuggestions;
  const mostFrequentName =
    leadingSuggestion !== undefined &&
    leadingSuggestion.games > (nextSuggestion?.games ?? 0) &&
    leadingSuggestion.games >= totalUnmatched * SUGGESTION_MIN_SHARE
      ? leadingSuggestion.name
      : null;

  /** Adds a typed or suggested name; a refused name shows its reason at the name field. */
  const addName = (rawName: string): boolean => {
    const trimmed = rawName.trim();
    if (!trimmed) return false;
    if (trimmed.length > MAX_OWN_NAME_LENGTH) {
      setNameError(t("Coach.YourGames.NameTooLong", { max: MAX_OWN_NAME_LENGTH }));
      return false;
    }
    if (normalizeOwnName(trimmed) === null) {
      setNameError(t("Coach.YourGames.NameInvalid"));
      return false;
    }
    if (identity.names.length >= MAX_OWN_NAMES) {
      setNameError(t("Coach.YourGames.NameLimitReached", { max: MAX_OWN_NAMES }));
      return false;
    }
    const next = addOwnName(identity, trimmed);
    if (next === identity) {
      setNameError(t("Coach.YourGames.NameDuplicate"));
      return false;
    }
    onChangeIdentity(next);
    setNameError(null);
    return true;
  };

  const handleAddName = () => {
    if (addName(nameDraft)) setNameDraft("");
  };

  return (
    <Card
      withBorder
      radius="lg"
      p="md"
      className={`${classes.card} wrap-anywhere`}
      data-testid="coach-your-games-card"
    >
      <Stack gap="md">
        <div className={classes.sectionHeading}>
          <Title order={2} size="h4">
            {t("Coach.YourGames.Title")}
          </Title>
        </div>

        {!hasAnyName && !hasAnySource && (
          <Alert color="info" variant="light" icon={<AlertCircle size="1rem" />}>
            <Text size="sm">{t("Coach.YourGames.EmptySetup")}</Text>
          </Alert>
        )}

        <Stack gap="xs">
          <Text size="sm" fw={500}>
            {t("Coach.YourGames.AccountsHeading")}
          </Text>
          {accounts.length > 0 ? (
            <Group gap="xs" wrap="wrap">
              {accounts.map((label) => (
                <Badge key={label} variant="light" size="md">
                  {label}
                </Badge>
              ))}
            </Group>
          ) : (
            <Text size="sm" c="dimmed">
              {t("Coach.YourGames.NoAccounts")}
            </Text>
          )}
        </Stack>

        <Stack gap="xs">
          <Text size="sm" fw={500}>
            {t("Coach.YourGames.OwnNamesHeading")}
          </Text>
          <Text size="xs" c="dimmed">
            {t("Coach.YourGames.OwnNamesDesc")}
          </Text>
          {identity.names.length > 0 && (
            <Group gap="xs" wrap="wrap">
              {identity.names.map((name) => (
                <span key={name} className={classes.nameChip}>
                  <span className="wrap-anywhere">{name}</span>
                  <IconAction
                    label={t("Coach.YourGames.RemoveName", { name })}
                    variant="subtle"
                    size="xs"
                    onClick={() => onChangeIdentity(removeOwnName(identity, name))}
                  >
                    <X size="0.75rem" />
                  </IconAction>
                </span>
              ))}
            </Group>
          )}
          <Group gap="xs" align="flex-start" wrap="wrap">
            <TextInput
              ref={nameInputRef}
              value={nameDraft}
              onChange={(event) => {
                setNameDraft(event.currentTarget.value);
                if (nameError) setNameError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleAddName();
                }
              }}
              placeholder={t("Coach.YourGames.AddNamePlaceholder")}
              aria-label={t("Coach.YourGames.AddNamePlaceholder")}
              error={nameError}
              style={{ flex: "1 1 12rem", minWidth: 0 }}
            />
            <Button
              variant="default"
              leftSection={<Plus size="0.875rem" />}
              onClick={handleAddName}
              disabled={!nameDraft.trim()}
            >
              {t("Coach.YourGames.AddName")}
            </Button>
          </Group>
        </Stack>

        {totalUnmatched > 0 && (
          <Alert color="warning" variant="light" icon={<TriangleAlert size="1rem" />}>
            <Group justify="space-between" gap="sm" wrap="wrap">
              <Text size="sm" style={{ flex: "1 1 12rem" }}>
                {t("Coach.YourGames.UnmatchedHint", { count: totalUnmatched })}
                {mostFrequentName !== null &&
                  ` ${t("Coach.YourGames.UnmatchedSuggestion", { name: mostFrequentName })}`}
              </Text>
              {nameSuggestions.length > 0 ? (
                <Group gap="xs" wrap="wrap" maw="100%">
                  {nameSuggestions.map((suggestion) => (
                    <Button
                      key={suggestion.name}
                      size="xs"
                      variant="default"
                      maw="100%"
                      onClick={() => addName(suggestion.name)}
                    >
                      {t("Coach.YourGames.AddSuggestedName", { name: suggestion.name })}
                    </Button>
                  ))}
                </Group>
              ) : (
                <Button size="xs" variant="default" onClick={() => nameInputRef.current?.focus()}>
                  {t("Coach.YourGames.AddNameAction")}
                </Button>
              )}
            </Group>
          </Alert>
        )}

        <Stack gap="xs">
          <Text size="sm" fw={500}>
            {t("Coach.YourGames.SourcesHeading")}
          </Text>
          {sourcesLoadError ? (
            <Alert color="danger" variant="light" icon={<AlertCircle size="1rem" />}>
              <Group justify="space-between" gap="sm" wrap="wrap">
                <Text size="sm">{t("Coach.YourGames.SourcesLoadFailed")}</Text>
                <Button size="xs" variant="default" onClick={onRetrySources}>
                  {t("Common.Retry")}
                </Button>
              </Group>
            </Alert>
          ) : sources.length === 0 ? (
            <Text size="sm" c="dimmed">
              {t("Coach.YourGames.NoSources")}
            </Text>
          ) : (
            <Paper variant="inset" p="sm" radius="md">
              <Stack gap={0}>
                {sources.map((source) => {
                  const status = sourceStatuses[source.sourceId];
                  const isMissing = source.status === "missing";
                  const isNotReady = source.status === "notReady";
                  const isFailed = !isMissing && !isNotReady && status?.kind === "failed";
                  const unreadableRows =
                    status && "unreadableRows" in status ? status.unreadableRows : 0;
                  const badges = (source.automatic || isNotReady || isMissing || isFailed) && (
                    <>
                      {source.automatic && (
                        <Badge size="xs" variant="default">
                          {t("Coach.YourGames.SourceAutomatic")}
                        </Badge>
                      )}
                      {isNotReady && (
                        <Badge size="xs" variant="default">
                          {t("Coach.YourGames.SourceNotReady")}
                        </Badge>
                      )}
                      {isMissing && (
                        <Badge size="xs" variant="default">
                          {t("Coach.YourGames.SourceMissing")}
                        </Badge>
                      )}
                      {isFailed && (
                        <Badge size="xs" color="danger" variant="filled">
                          {t("Coach.YourGames.SourceFailed")}
                        </Badge>
                      )}
                    </>
                  );
                  const statusLines = (
                    <>
                      {isNotReady && (
                        <Text size="xs" c="dimmed">
                          {t("Coach.YourGames.SourceNotReadyDesc")}
                        </Text>
                      )}
                      {isMissing && (
                        <Text size="xs" c="dimmed">
                          {t("Coach.YourGames.SourceMissingDesc")}
                        </Text>
                      )}
                      {isFailed && (
                        <Text size="xs" c="dimmed">
                          {t("Coach.YourGames.SourceFailedDesc")}
                        </Text>
                      )}
                      {!isFailed && unreadableRows > 0 && (
                        <Text size="xs" c="dimmed">
                          {t("Coach.YourGames.SourceUnreadableRows", { count: unreadableRows })}
                        </Text>
                      )}
                    </>
                  );
                  // A missing source has nothing to switch: it offers Remove in the switch's place.
                  if (!isMissing) {
                    return (
                      <SwitchRow
                        key={source.sourceId}
                        className={classes.sourceRow}
                        data-testid="coach-source-row"
                        label={source.title}
                        switchLabel={t("Coach.YourGames.ToggleSource", { name: source.title })}
                        badges={badges}
                        checked={source.active}
                        onChange={(nextChecked) => {
                          const change = source.automatic
                            ? nextChecked
                              ? includeGameSource
                              : excludeGameSource
                            : nextChecked
                              ? markGameSource
                              : unmarkGameSource;
                          onChangeIdentity(change(identity, source.markedSource));
                        }}
                      >
                        {statusLines}
                      </SwitchRow>
                    );
                  }
                  return (
                    <SwitchRowLayout
                      key={source.sourceId}
                      className={classes.sourceRow}
                      data-testid="coach-source-row"
                      label={source.title}
                      badges={badges}
                      end={
                        <Button
                          size="xs"
                          variant="subtle"
                          onClick={() =>
                            onChangeIdentity(unmarkGameSource(identity, source.markedSource))
                          }
                        >
                          {t("Coach.YourGames.RemoveMissingSource")}
                        </Button>
                      }
                    >
                      {statusLines}
                    </SwitchRowLayout>
                  );
                })}
              </Stack>
            </Paper>
          )}
        </Stack>
      </Stack>
    </Card>
  );
}
