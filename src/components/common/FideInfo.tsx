import {
  Avatar,
  Badge,
  Button,
  Card,
  Center,
  Divider,
  Group,
  Loader,
  SegmentedControl,
  Stack,
  Text,
} from "@mantine/core";
import { useAtom } from "jotai";
import { ExternalLink } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import useSWR from "swr/immutable";
import { IconAction } from "@/components/common/IconAction";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { RetryableLazyPanel } from "@/components/common/PanelErrorBoundary";
import type { RatedPlayer, RatingHistory, RatingSystem } from "@/components/home/ratingSystems";
import { fideRatingSystem } from "@/components/home/ratingSystems/fide";
import {
  useLinkedRatingId,
  useRatedPlayer,
  useRatingCandidates,
  useRatingHistory,
} from "@/components/home/ratingSystems/useRatings";
import {
  isLinkablePlayerName,
  playerRatingLinksAtom,
  withoutRatingId,
  withRatingId,
} from "@/state/playerRatingLinks";
import AppModal from "./AppModal";
import { loadFlagpack } from "./flagpack";

// The chart library loads with the first history shown, not with the board route.
const loadHistoryChart = () => import("@/components/home/ratingSystems/RatingHistoryChart");

// Called only while the dialog is open: closed, it renders no player.
function useFlag(federation: string | null | undefined) {
  const { data: flagpack } = useSWR(["fide-flagpack"], loadFlagpack, {
    shouldRetryOnError: false,
  });
  const country = flagpack?.countries.find((c) => c.ioc === federation);
  const Flag = federation
    ? flagpack?.flags.find((f) => f.key === country?.a2)?.component
    : undefined;
  return { Flag, countryName: country?.name };
}

function PlayerHeader({ player, name }: { player: RatedPlayer; name: string }) {
  const { t } = useTranslation();
  const { Flag, countryName } = useFlag(player.federation);
  return (
    <Group wrap="nowrap" align="flex-start">
      {player.photo && <Avatar src={player.photo} size={80} radius="sm" />}
      <Stack gap={4} style={{ flex: 1 }}>
        <Group gap="xs">
          <Text fz="xl" fw="bold">
            {player.name}
          </Text>
          {player.title && <Badge>{player.title}</Badge>}
        </Group>
        {Flag && countryName && (
          <Group gap="xs">
            <Flag w={30} />
            <Text c="dimmed">{countryName}</Text>
          </Group>
        )}
        {player.birthYear && (
          <Text size="sm" c="dimmed">
            {t("Databases.FIDE.Born", { year: player.birthYear })}
          </Text>
        )}
        {player.name !== name && (
          <Text c="dimmed" fz="xs">
            {t("Databases.FIDE.LinkedFor", { name })}
          </Text>
        )}
      </Stack>
    </Group>
  );
}

function CurrentRatings({ system, player }: { system: RatingSystem; player: RatedPlayer }) {
  const { t } = useTranslation();
  return (
    <Group grow>
      {system.kinds.map((kind) => (
        <Card p="sm" key={kind.id}>
          <Text fw="bold">{kind.label(t)}</Text>
          <Text fz="sm">{player.ratings[kind.id] || t("Databases.FIDE.NotRated")}</Text>
        </Card>
      ))}
    </Group>
  );
}

/** The kinds that have published ratings, in the system's order; the first is shown first. */
function historyKinds(system: RatingSystem, history: RatingHistory) {
  return system.kinds.filter((kind) => (history[kind.id]?.length ?? 0) > 0);
}

function RatingHistorySection({ system, id }: { system: RatingSystem; id: string }) {
  const { t } = useTranslation();
  const { data: history, error, isLoading, mutate } = useRatingHistory(system, id);
  const kinds = useMemo(() => (history ? historyKinds(system, history) : []), [system, history]);
  const [chosen, setChosen] = useState<string | null>(null);
  if (!system.history) return null;
  const shown = kinds.find((kind) => kind.id === chosen) ?? kinds[0];
  return (
    <Stack gap="xs" data-rating-history>
      <Text fw="bold">{t("Databases.FIDE.History")}</Text>
      {isLoading ? (
        <Center>
          <Loader size="sm" />
        </Center>
      ) : error ? (
        <Group gap="xs" data-rating-history-error>
          <Text size="sm" c="dimmed">
            {t("Databases.FIDE.HistoryError")}
          </Text>
          <Button size="compact-sm" variant="subtle" onClick={() => void mutate()}>
            {t("Common.Retry")}
          </Button>
        </Group>
      ) : !shown ? (
        <Text size="sm" c="dimmed">
          {t("Databases.FIDE.HistoryEmpty")}
        </Text>
      ) : (
        <>
          {kinds.length > 1 && (
            <SegmentedControl
              size="xs"
              value={shown.id}
              onChange={setChosen}
              data={kinds.map((kind) => ({ value: kind.id, label: kind.label(t) }))}
            />
          )}
          <RetryableLazyPanel
            load={loadHistoryChart}
            panelProps={{ points: history?.[shown.id] ?? [] }}
            operation="rating-history-chart-load"
            logLabel="Rating history chart failed to load"
            loadFailedText={t("Databases.FIDE.HistoryError")}
            retryLabel={t("Common.Retry")}
          />
        </>
      )}
    </Stack>
  );
}

function LinkedPlayer({
  system,
  id,
  name,
  onChange,
  onUnlink,
}: {
  system: RatingSystem;
  id: string;
  name: string;
  onChange: () => void;
  onUnlink: () => void;
}) {
  const { t } = useTranslation();
  const { data: player, error, isLoading, mutate } = useRatedPlayer(system, id);
  return (
    <Stack gap="md">
      {isLoading ? (
        <Center>
          <Group gap="xs">
            <Loader size="sm" />
            <Text size="sm">{t("Common.Loading")}</Text>
          </Group>
        </Center>
      ) : player ? (
        <>
          <PlayerHeader player={player} name={name} />
          <Divider />
          <CurrentRatings system={system} player={player} />
          <RatingHistorySection system={system} id={id} />
        </>
      ) : (
        <Group gap="xs" data-rating-player-error>
          <Text>{inlineFailureMessage(error, undefined, t("Databases.FIDE.PlayerError"))}</Text>
          <Button size="compact-sm" variant="subtle" onClick={() => void mutate()}>
            {t("Common.Retry")}
          </Button>
        </Group>
      )}
      <Group justify="flex-end" gap="xs">
        <Button variant="default" size="xs" onClick={onChange}>
          {t("Databases.FIDE.Change")}
        </Button>
        <Button variant="subtle" color="danger" size="xs" onClick={onUnlink}>
          {t("Databases.FIDE.Unlink")}
        </Button>
      </Group>
    </Stack>
  );
}

function CandidateList({
  system,
  name,
  linkedId,
  canPick,
  onPick,
  onCancel,
}: {
  system: RatingSystem;
  name: string;
  linkedId: string | undefined;
  /** Whether the store accepts this candidate for the name; no pick action is offered otherwise. */
  canPick: (candidate: RatedPlayer) => boolean;
  onPick: (candidate: RatedPlayer) => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const { data: candidates, error, isLoading, mutate } = useRatingCandidates(system, name);
  const canLink = isLinkablePlayerName(name);
  const mainKind = system.kinds[0];
  return (
    <Stack gap="sm">
      {isLoading ? (
        <Center>
          <Group gap="xs">
            <Loader size="sm" />
            <Text size="sm">{t("Common.Loading")}</Text>
          </Group>
        </Center>
      ) : error ? (
        <Group gap="xs" data-rating-search-error>
          <Text>
            {inlineFailureMessage(error, undefined, t("Databases.FIDE.SearchError", { name }))}
          </Text>
          <Button size="compact-sm" variant="subtle" onClick={() => void mutate()}>
            {t("Common.Retry")}
          </Button>
        </Group>
      ) : !candidates?.length ? (
        <Text>{t("Databases.FIDE.PlayerNotFound")}</Text>
      ) : (
        <>
          {canLink && (
            <Text size="sm" c="dimmed">
              {t("Databases.FIDE.ChoosePlayer", { name })}
            </Text>
          )}
          <Stack gap="xs" data-rating-candidates>
            {candidates.map((candidate) => (
              <Card key={candidate.id} p="sm" withBorder data-rating-candidate={candidate.id}>
                <Group justify="space-between" wrap="nowrap" gap="sm">
                  <Stack gap={2} miw={0}>
                    <Group gap="xs" wrap="nowrap">
                      <Text fw={500} className="wrap-anywhere">
                        {candidate.name}
                      </Text>
                      {candidate.title && <Badge size="sm">{candidate.title}</Badge>}
                    </Group>
                    <Text size="sm" c="dimmed">
                      {[
                        candidate.federation,
                        candidate.birthYear &&
                          t("Databases.FIDE.Born", { year: candidate.birthYear }),
                        mainKind &&
                          `${mainKind.label(t)} ${
                            candidate.ratings[mainKind.id] || t("Databases.FIDE.NotRated")
                          }`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  </Stack>
                  {candidate.id !== linkedId && canPick(candidate) && (
                    <Button size="xs" variant="light" onClick={() => onPick(candidate)}>
                      {t("Databases.FIDE.ThisIsThePlayer")}
                    </Button>
                  )}
                </Group>
              </Card>
            ))}
          </Stack>
        </>
      )}
      {onCancel && (
        <Group justify="flex-end">
          <Button variant="default" size="xs" onClick={onCancel}>
            {t("Common.Cancel")}
          </Button>
        </Group>
      )}
    </Stack>
  );
}

/**
 * The official ratings of a player name. A player the user linked shows that record by its ID,
 * with the rating history; an unlinked player shows the candidates for the name, and choosing
 * one stores the link. Nothing is linked without the user's choice.
 */
function FideInfo({
  opened,
  setOpened,
  name,
}: {
  opened: boolean;
  setOpened: (opened: boolean) => void;
  name: string;
}) {
  const { t } = useTranslation();
  const system = fideRatingSystem;
  const [links, setLinks] = useAtom(playerRatingLinksAtom);
  const linkedId = useLinkedRatingId(system, name);
  const [choosing, setChoosing] = useState(false);
  const shownId = opened && !choosing ? linkedId : undefined;

  function pick(candidate: RatedPlayer) {
    const change = withRatingId(links, name, system.id, candidate.id);
    if (change.ok) {
      setLinks(change.links);
      setChoosing(false);
    }
  }

  return (
    <AppModal
      styles={{
        title: {
          flex: 1,
        },
      }}
      title={
        <Group>
          <b>{t("Databases.FIDE.Title")}</b>
          {shownId && (
            <IconAction label={t("Databases.FIDE.OpenProfile")} href={system.profileUrl(shownId)}>
              <ExternalLink />
            </IconAction>
          )}
        </Group>
      }
      opened={opened}
      onClose={() => {
        setChoosing(false);
        setOpened(false);
      }}
    >
      {!opened ? null : shownId ? (
        <LinkedPlayer
          system={system}
          id={shownId}
          name={name}
          onChange={() => setChoosing(true)}
          onUnlink={() => setLinks(withoutRatingId(links, name, system.id))}
        />
      ) : (
        <CandidateList
          system={system}
          name={name}
          linkedId={linkedId}
          canPick={(candidate) => withRatingId(links, name, system.id, candidate.id).ok}
          onPick={pick}
          onCancel={linkedId ? () => setChoosing(false) : undefined}
        />
      )}
    </AppModal>
  );
}

export default FideInfo;
