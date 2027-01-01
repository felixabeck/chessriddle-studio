import {
  Avatar,
  Badge,
  Button,
  Card,
  Center,
  Divider,
  Group,
  Loader,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useAtom, useStore } from "jotai";
import { ExternalLink, Search } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import useSWR from "swr/immutable";
import { IconAction } from "@/components/common/IconAction";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { RetryableLazyPanel } from "@/components/common/PanelErrorBoundary";
import type { RatedPlayer, RatingSystem } from "@/components/home/ratingSystems";
import { fideRatingSystem } from "@/components/home/ratingSystems/fide";
import { type RatingGameFacts, ratingForGame } from "@/components/home/ratingSystems/ratingAtGame";
import {
  RatingKindSwitch,
  usePublishedKinds,
  useShownRatingKind,
} from "@/components/home/ratingSystems/RatingKindSwitch";
import {
  useLinkedRatingId,
  useLoadRatingHistory,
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

/** A player chosen for a game: the rating system's spelling of the name and its ID. */
type ChosenPlayer = { id: string; name: string };

/**
 * The game a player is chosen for: the facts its rating is picked by, and where the choice goes.
 * `rating` is the system's rating at the game's date, or `null` when there is none to give.
 */
export type FideGameTarget = {
  facts: RatingGameFacts;
  onUse: (choice: { name: string; rating: number | null }) => void;
};

/** "Use for this game" on a player: which one is loading, and what choosing one does. */
type GameAction = {
  pendingId: string | undefined;
  onUse: (player: ChosenPlayer) => void;
};

function UseForGameButton({ action, player }: { action: GameAction; player: ChosenPlayer }) {
  const { t } = useTranslation();
  return (
    <Button
      size="xs"
      variant="light"
      loading={action.pendingId === player.id}
      disabled={action.pendingId !== undefined && action.pendingId !== player.id}
      onClick={() => action.onUse(player)}
      data-use-for-game={player.id}
    >
      {t("Databases.FIDE.UseForGame")}
    </Button>
  );
}

// The names and the flags load with the first player shown, not with the board route.
const loadFederations = () => import("@/components/home/ratingSystems/fideFederations");
const LOAD_ONCE = { shouldRetryOnError: false };

/**
 * The name of a player's federation in the app's language, and its flag when the flag pack has one.
 * The name does not wait for the flag, and one that fails to load is left out. Called only while the dialog is open: closed, it renders no
 * player.
 */
function useFederation(code: string | null | undefined) {
  const { t, i18n } = useTranslation();
  const { data: federations } = useSWR(["fide-federations"], loadFederations, LOAD_ONCE);
  const { data: flags } = useSWR(["fide-flagpack"], loadFlagpack, LOAD_ONCE);
  const name = federations?.federationName(t, code, i18n.language);
  const region = code ? federations?.FEDERATION_REGIONS[code] : undefined;
  const Flag = region ? flags?.find((flag) => flag.region === region)?.component : undefined;
  return { name, Flag };
}

function PlayerHeader({ player, linkedFor }: { player: RatedPlayer; linkedFor?: string }) {
  const { t } = useTranslation();
  const { name: federation, Flag } = useFederation(player.federation);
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
        {federation && (
          <Group gap="xs" data-player-federation>
            {Flag && <Flag w={30} />}
            <Text c="dimmed">{federation}</Text>
          </Group>
        )}
        {player.birthYear && (
          <Text size="sm" c="dimmed">
            {t("Databases.FIDE.Born", { year: player.birthYear })}
          </Text>
        )}
        {linkedFor !== undefined && player.name !== linkedFor && (
          <Text c="dimmed" fz="xs">
            {t("Databases.FIDE.LinkedFor", { name: linkedFor })}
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

function RatingHistorySection({ system, id }: { system: RatingSystem; id: string }) {
  const { t } = useTranslation();
  const { data: history, error, isLoading, mutate } = useRatingHistory(system, id);
  const kinds = usePublishedKinds(system, history);
  const { shown, choose } = useShownRatingKind(kinds);
  if (!system.history) return null;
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
          <RatingKindSwitch kinds={kinds} shown={shown} onChange={choose} />
          <RetryableLazyPanel
            load={loadHistoryChart}
            panelProps={{ points: history?.[shown.id] ?? [], name: shown.label(t) }}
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

function PlayerRecord({
  system,
  id,
  linkedFor,
  onChange,
  onUnlink,
  gameAction,
}: {
  system: RatingSystem;
  id: string;
  /** The name this record belongs to; absent for a record looked up by its ID alone. */
  linkedFor?: string;
  /** Absent where the search field is shown anyway. */
  onChange?: () => void;
  /** Absent for a record the games name, which the user did not link. */
  onUnlink?: () => void;
  /** Game mode: offered once the record has loaded, for the record's own name. */
  gameAction?: GameAction;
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
          <PlayerHeader player={player} linkedFor={linkedFor} />
          <Divider />
          <CurrentRatings system={system} player={player} />
          <RatingHistorySection system={system} id={player.id} />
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
        {gameAction && player && (
          <UseForGameButton action={gameAction} player={{ id: player.id, name: player.name }} />
        )}
        {onChange && (
          <Button variant="default" size="xs" onClick={onChange}>
            {t("Databases.FIDE.Change")}
          </Button>
        )}
        {onUnlink && (
          <Button variant="subtle" color="danger" size="xs" onClick={onUnlink}>
            {t("Databases.FIDE.Unlink")}
          </Button>
        )}
      </Group>
    </Stack>
  );
}

function CancelRow({ onCancel }: { onCancel: () => void }) {
  const { t } = useTranslation();
  return (
    <Group justify="flex-end">
      <Button variant="default" size="xs" onClick={onCancel}>
        {t("Common.Cancel")}
      </Button>
    </Group>
  );
}

/** What a candidate row offers: linking the name to it, or using it for a game. */
type CandidateChoice =
  | {
      link: {
        linkedId: string | undefined;
        /** Whether the store accepts this candidate for the name; no pick is offered otherwise. */
        canPick: (candidate: RatedPlayer) => boolean;
        onPick: (candidate: RatedPlayer) => void;
      };
    }
  | { game: GameAction };

function CandidateList({
  system,
  name,
  choice,
}: {
  system: RatingSystem;
  name: string;
  choice: CandidateChoice;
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
          {canLink && "link" in choice && (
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
                  {"game" in choice ? (
                    <UseForGameButton
                      action={choice.game}
                      player={{ id: candidate.id, name: candidate.name }}
                    />
                  ) : (
                    candidate.id !== choice.link.linkedId &&
                    choice.link.canPick(candidate) && (
                      <Button
                        size="xs"
                        variant="light"
                        onClick={() => choice.link.onPick(candidate)}
                      >
                        {t("Databases.FIDE.ThisIsThePlayer")}
                      </Button>
                    )
                  )}
                </Group>
              </Card>
            ))}
          </Stack>
        </>
      )}
    </Stack>
  );
}

/** What to look up for this text: nothing for a placeholder such as "?", which names nobody. */
function lookupText(text: string): string {
  return /[\p{L}\p{N}]/u.test(text) ? text.trim() : "";
}

type PendingChoice = ChosenPlayer & { failure?: unknown };

/**
 * The dialog's body in game mode, mounted only while the dialog is open, so closing it by any
 * route drops a choice whose rating is still loading. The user can search under a corrected name,
 * or type an ID, which loads that record; an empty field shows no result. Choosing a player loads
 * their rating history, links the player's own spelling to their ID, hands the name and the rating
 * at the game's date to the game, and closes. A failed history is shown with Retry and "Use
 * without rating"; nothing is written until the user picks one.
 */
function GamePicker({
  system,
  name,
  game,
  onClose,
}: {
  system: RatingSystem;
  name: string;
  game: FideGameTarget;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const store = useStore();
  const loadHistory = useLoadRatingHistory();
  const linkedId = useLinkedRatingId(system, name);
  const initialQuery = lookupText(name);
  const [draft, setDraft] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const [choosing, setChoosing] = useState(false);
  const [pending, setPending] = useState<PendingChoice | null>(null);
  // Each choice gets a number; a history that arrives for an older one, or after the body
  // unmounted, is ignored.
  const attempt = useRef(0);
  // The game's latest facts and hand-over, never the ones captured when the choice started.
  const latestGame = useRef(game);
  useLayoutEffect(() => {
    latestGame.current = game;
  });
  // At commit, not in a later passive flush: a history arriving in between must already be stale.
  useLayoutEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );

  function dropPending() {
    attempt.current += 1;
    setPending(null);
  }

  function finish(player: ChosenPlayer, rating: number | null) {
    // A refused link (a name or ID the store would not keep, or a full entry) still fills the game.
    const change = withRatingId(
      store.get(playerRatingLinksAtom),
      player.name,
      system.id,
      player.id,
    );
    if (change.ok) store.set(playerRatingLinksAtom, change.links);
    latestGame.current.onUse({ name: player.name, rating });
    onClose();
  }

  async function choose(player: ChosenPlayer) {
    attempt.current += 1;
    const current = attempt.current;
    // A retry starts clean: the earlier failure no longer shows while the request runs.
    setPending({ id: player.id, name: player.name });
    try {
      const history = await loadHistory(system, player.id);
      if (attempt.current !== current) return;
      const rating = history
        ? (ratingForGame(system, history, latestGame.current.facts)?.rating ?? null)
        : null;
      finish(player, rating);
    } catch (failure) {
      if (attempt.current !== current) return;
      setPending({ ...player, failure: failure ?? new Error("history failed") });
    }
  }

  function search() {
    dropPending();
    setChoosing(true);
    setQuery(lookupText(draft));
  }

  const failed = pending?.failure !== undefined ? pending : null;
  const action: GameAction = {
    pendingId: pending && !failed ? pending.id : undefined,
    onUse: (player) => void choose(player),
  };

  return (
    <Stack gap="md" data-fide-game-picker>
      {linkedId !== undefined && !choosing ? (
        <PlayerRecord
          system={system}
          id={linkedId}
          linkedFor={name}
          onChange={() => {
            dropPending();
            setChoosing(true);
          }}
          onUnlink={() => {
            dropPending();
            store.set(
              playerRatingLinksAtom,
              withoutRatingId(store.get(playerRatingLinksAtom), name, system.id),
            );
          }}
          gameAction={action}
        />
      ) : (
        <>
          <Group gap="xs" wrap="nowrap" align="flex-end">
            <TextInput
              style={{ flex: 1 }}
              label={t("Databases.FIDE.SearchName")}
              value={draft}
              onChange={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                search();
              }}
              data-autofocus
            />
            <Button
              type="button"
              variant="default"
              leftSection={<Search size="1rem" />}
              onClick={search}
            >
              {t("Common.Search")}
            </Button>
          </Group>
          {system.isValidId(query) ? (
            <PlayerRecord system={system} id={query} gameAction={action} />
          ) : (
            query !== "" && <CandidateList system={system} name={query} choice={{ game: action }} />
          )}
          {linkedId !== undefined && (
            <CancelRow
              onCancel={() => {
                dropPending();
                setChoosing(false);
              }}
            />
          )}
        </>
      )}
      {failed && (
        <Group gap="xs" data-fide-game-history-error>
          <Text size="sm">
            {inlineFailureMessage(failed.failure, undefined, t("Databases.FIDE.HistoryError"))}
          </Text>
          <Button size="compact-sm" variant="subtle" onClick={() => void choose(failed)}>
            {t("Common.Retry")}
          </Button>
          <Button size="compact-sm" variant="subtle" onClick={() => finish(failed, null)}>
            {t("Databases.FIDE.UseWithoutRating")}
          </Button>
        </Group>
      )}
    </Stack>
  );
}

/**
 * The official ratings of a player name. A player the user linked shows that record by its ID,
 * with the rating history; an unlinked player shows the candidates for the name, and choosing
 * one stores the link. Nothing is linked without the user's choice; `gamesId`, the ID the player's
 * games name, only shows that record, and choosing another player overrides it. With `game`, the dialog picks
 * the player for that game instead (`GamePicker`).
 */
function FideInfo({
  opened,
  setOpened,
  name,
  gamesId,
  game,
}: {
  opened: boolean;
  setOpened: (opened: boolean) => void;
  name: string;
  gamesId?: string;
  game?: FideGameTarget;
}) {
  const { t } = useTranslation();
  const system = fideRatingSystem;
  const [links, setLinks] = useAtom(playerRatingLinksAtom);
  const linkedId = useLinkedRatingId(system, name);
  const [choosing, setChoosing] = useState(false);
  const recordId = linkedId ?? gamesId;
  const shownId = opened && !choosing && !game ? recordId : undefined;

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
      {!opened ? null : game ? (
        <GamePicker system={system} name={name} game={game} onClose={() => setOpened(false)} />
      ) : shownId ? (
        <PlayerRecord
          system={system}
          id={shownId}
          linkedFor={name}
          onChange={() => setChoosing(true)}
          onUnlink={
            linkedId === undefined
              ? undefined
              : () => setLinks(withoutRatingId(links, name, system.id))
          }
        />
      ) : (
        <Stack gap="sm">
          <CandidateList
            system={system}
            name={name}
            choice={{
              link: {
                linkedId,
                canPick: (candidate) => withRatingId(links, name, system.id, candidate.id).ok,
                onPick: pick,
              },
            }}
          />
          {recordId && <CancelRow onCancel={() => setChoosing(false)} />}
        </Stack>
      )}
    </AppModal>
  );
}

export default FideInfo;
