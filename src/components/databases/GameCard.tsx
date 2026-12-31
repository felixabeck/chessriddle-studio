import { Box, Divider, Group, Paper, Stack, Text } from "@mantine/core";
import { Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useContext } from "react";
import { DatabaseLayoutContext } from "@/state/databaseLayout";
import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import { OpenGameButton } from "@/components/common/gameOpen";
import { IconAction } from "@/components/common/IconAction";
import ConfirmModal from "@/components/common/ConfirmModal";
import GameInfo from "../common/GameInfo";
import GamePreview from "./GamePreview";
import classes from "./GridLayout.module.css";
import { useDeleteDatabaseGame } from "./useDeleteDatabaseGame";

function GameCard({
  game,
  file,
  databaseTitle,
  onOpen,
  onOpenInBackground,
  onEdit,
  pending,
  onDeleted,
  onDeleteRefreshed,
}: {
  game?: NormalizedGame;
  file: DatabaseHandle;
  /** Names the database in the notices of a delete. */
  databaseTitle: string;
  onOpen: (game: NormalizedGame) => void | Promise<void>;
  onOpenInBackground?: (game: NormalizedGame) => void | Promise<void>;
  onEdit?: (game: NormalizedGame) => void;
  pending: boolean;
  onDeleted?: (file: DatabaseHandle, gameId: number) => void;
  onDeleteRefreshed?: (file: DatabaseHandle, gameId: number) => void;
}) {
  const { t } = useTranslation();
  const { compact } = useContext(DatabaseLayoutContext);
  const { requestDelete, deleting, confirmProps } = useDeleteDatabaseGame({
    onDeleted,
    onRefreshed: onDeleteRefreshed,
  });

  return (
    <Paper shadow="sm" p="sm" withBorder h={compact ? "auto" : "100%"} className={classes.gameCard}>
      <ConfirmModal {...confirmProps} />
      <Stack gap="xs" className={classes.gameCardStack}>
        <Group justify="left" className={classes.gameActions}>
          <OpenGameButton
            disabled={!game}
            pending={pending}
            onOpen={() => game && onOpen(game)}
            onOpenInBackground={
              onOpenInBackground && (() => (game ? onOpenInBackground(game) : undefined))
            }
          />

          <IconAction
            label={
              game?.linked ? t("Databases.Game.EditLinkedDisabled") : t("Databases.Game.EditData")
            }
            variant="subtle"
            disabled={!game || Boolean(game.linked)}
            onClick={() => game && !game.linked && onEdit?.(game)}
          >
            <Pencil size="1.2rem" strokeWidth={2} />
          </IconAction>

          <IconAction
            label={t("Databases.Game.Delete")}
            variant="subtle"
            color="danger"
            disabled={!game}
            pending={deleting}
            onClick={() => game && requestDelete(game, { file, title: databaseTitle })}
          >
            <Trash2 size="1.2rem" strokeWidth={2} />
          </IconAction>
        </Group>
        <Divider />
        {game ? (
          <>
            <Box className={classes.gameMetadata}>
              <GameInfo headers={game} />
            </Box>
            <Divider />
            <GamePreview pgn={game.moves} headers={game} showOpening adaptive />
          </>
        ) : (
          <Text>{t("Databases.Game.NoSelection")}</Text>
        )}
      </Stack>
    </Paper>
  );
}

export default GameCard;
