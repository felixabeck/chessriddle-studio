import { Box, Group, Loader, Stack, Text, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle, NormalizedGame, Player, SiteTimeControls } from "@/bindings";
import { openControlProps } from "@/utils/openGesture";
import { useOpenDatabaseGame } from "@/components/common/useOpenDatabaseGame";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { useSameSubjectSWR } from "@/hooks/useSameSubjectSWR";
import { errorUnlessCancelled } from "@/platform/errors";
import { failureSentence } from "@/components/files/notifyError";
import { useDatabaseContentRevision } from "@/state/linkedCollections";
import { query_games } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";
import classes from "./LastGamesList.module.css";

const LAST_GAMES_LIMIT = 10;

function LastGamesList({
  player,
  file,
  timeControls,
}: {
  player: Pick<Player, "id">;
  file: DatabaseHandle;
  /** The time controls the panel's filters leave; absent lists every game. */
  timeControls?: SiteTimeControls;
}) {
  const { t } = useTranslation();
  const gameOpen = useOpenDatabaseGame((game: NormalizedGame) => ({ game, database: file }));
  const { revision, unavailable } = useDatabaseContentRevision(file);
  const requestKey =
    revision && !unavailable
      ? (["player-last-games", file, player.id, timeControls, ...revision] as const)
      : null;
  const requestOwner = useNativeRequestOwner(requestKey);
  const { data, error, isLoading } = useSameSubjectSWR(
    requestKey,
    `${capabilityKey(file)}:${player.id}:${JSON.stringify(timeControls)}`,
    ([, database, playerId, siteTimeControls]) =>
      requestOwner!.run((signal) =>
        query_games(
          database,
          {
            player1: playerId,
            sides: "Any",
            siteTimeControls,
            options: {
              sort: "newest",
              direction: "desc",
              pageSize: LAST_GAMES_LIMIT,
              page: 1,
              skipCount: true,
            },
          },
          { signal },
        ),
      ),
    { shouldRetryOnError: false },
  );

  const visibleError = error ? errorUnlessCancelled(error) : null;
  // A cancellation with nothing cached and nothing loading renders nothing; cached games and a
  // resumed fetch's loading state stay visible.
  if (error && visibleError === null && !isLoading && !data) return null;
  const loading = !data && (isLoading || revision === null);

  return (
    <Stack gap="xs" data-last-games>
      <Text fw={500}>{t("Home.Personal.Overview.LastGames")}</Text>
      {unavailable && (
        <Text c="danger" size="sm">
          {t("Collections.Unavailable", {
            defaultValue:
              "The search index is unavailable. Retry, or select the collection's source file again.",
          })}
        </Text>
      )}
      {visibleError && !unavailable && (
        <Text c="danger" size="sm">
          {t("Home.Personal.Overview.LastGamesError", {
            error: failureSentence(visibleError, t, "database"),
          })}
        </Text>
      )}
      {!unavailable && !visibleError && loading && (
        <Group gap="xs">
          <Loader size="sm" />
          <Text size="sm">{t("Common.Loading")}</Text>
        </Group>
      )}
      {!unavailable && !visibleError && !loading && data?.data.length === 0 && (
        <Text c="dimmed" size="sm">
          {t("Databases.Game.NoGamesFound")}
        </Text>
      )}
      {!unavailable &&
        !visibleError &&
        !loading &&
        data?.data.map((game) => (
          <LastGameRow
            key={game.id}
            game={game}
            player={player}
            pending={gameOpen.pending}
            onOpen={() => void gameOpen.activate(game)}
            onOpenInBackground={() => void gameOpen.openInBackground(game)}
          />
        ))}
    </Stack>
  );
}

function LastGameRow({
  game,
  player,
  pending,
  onOpen,
  onOpenInBackground,
}: {
  game: NormalizedGame;
  player: Pick<Player, "id">;
  pending: boolean;
  onOpen: () => void;
  onOpenInBackground: () => void;
}) {
  const { t } = useTranslation();
  const isWhite = game.white_id === player.id;
  const opponent = isWhite ? game.black : game.white;
  const opponentElo = isWhite ? game.black_elo : game.white_elo;
  const result = playerPerspectiveResult(game, isWhite);
  const resultLabel =
    result === "win"
      ? t("Home.Personal.Overview.ResultWin")
      : result === "draw"
        ? t("Board.Analysis.Tablebase.Draw")
        : result === "loss"
          ? t("Home.Personal.Overview.ResultLoss")
          : "*";
  const opening = game.eco ?? "";

  return (
    <UnstyledButton
      className={classes.row}
      aria-busy={pending}
      {...openControlProps(onOpen, onOpenInBackground)}
    >
      <Group gap="xs" wrap="wrap" justify="space-between">
        <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
          <Box
            className={classes.swatch}
            aria-label={isWhite ? t("Fen.White") : t("Fen.Black")}
            style={{
              background: isWhite ? "var(--cf-eval-bar-light)" : "var(--cf-eval-bar-dark)",
            }}
          />
          <Text size="sm" truncate>
            {game.date ?? "????.??.??"}
          </Text>
          <Text size="sm" truncate>
            {opponent}
            {/* 0 is the database's unrated value ("-" or "0" in the PGN). */}
            {opponentElo != null && opponentElo > 0 ? ` (${opponentElo})` : ""}
          </Text>
        </Group>
        <Group gap="xs" wrap="nowrap">
          <Text size="sm">{resultLabel}</Text>
          {opening !== "" && (
            <Text size="sm" c="dimmed">
              {opening}
            </Text>
          )}
        </Group>
      </Group>
    </UnstyledButton>
  );
}

function playerPerspectiveResult(
  game: NormalizedGame,
  isWhite: boolean,
): "win" | "draw" | "loss" | "unknown" {
  if (game.result === "1/2-1/2") return "draw";
  if (game.result === "1-0") return isWhite ? "win" : "loss";
  if (game.result === "0-1") return isWhite ? "loss" : "win";
  return "unknown";
}

export default LastGamesList;
