import { Button, Group, Menu } from "@mantine/core";
import { Camera, ChevronDown, FileInput, Plus } from "lucide-react";
import { useAtomValue, useSetAtom } from "jotai";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useStartNewGame } from "@/components/boards/NewGameButton";
import { IconAction } from "@/components/common/IconAction";
import ExplainedAction from "@/components/library/ExplainedAction";
import { libraryButtonProps } from "@/components/library/presentation";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { openPhotoGameDialogAtom } from "@/state/photoGame";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { useAddGamesToDatabase } from "./useAddGamesToDatabase";

type AddGameAction = { key: string; label: string; icon: ReactNode; run: () => void };

/**
 * The ways to add games to an open database, as the Library offers them for it: a new game typed
 * in, and for a database of its own (not a linked collection, whose games come from its source
 * file) a game read from a photo while the Coach is on, and the games of a PGN file. The first
 * entry is always the new game.
 */
export function useDatabaseAddGameActions(database: SuccessDatabaseInfo): AddGameAction[] {
  const { t } = useTranslation();
  const startNewGame = useStartNewGame();
  const openPhotoGame = useSetAtom(openPhotoGameDialogAtom);
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const addGames = useAddGamesToDatabase();
  const origin = { kind: "databaseDraft", database: database.file } as const;
  const actions: AddGameAction[] = [
    {
      key: "new",
      label: t("Databases.NewGame", { defaultValue: "New game" }),
      icon: <Plus size="0.875rem" />,
      run: () => startNewGame(origin),
    },
  ];
  if (database.collection) return actions;
  if (coachEnabled)
    actions.push({
      key: "photo",
      label: t("Databases.AddGame.FromPhoto", { defaultValue: "Game from photo…" }),
      icon: <Camera size="0.875rem" />,
      run: () => openPhotoGame({ origin }),
    });
  actions.push({
    key: "file",
    label: t("Databases.AddGame.FromFile", { defaultValue: "Add games from file…" }),
    icon: <FileInput size="0.875rem" />,
    run: () => addGames(database),
  });
  return actions;
}

/**
 * "New game" in an open database's header, so a game can be entered right after checking the list
 * for it. Its arrow lists the other ways to add games; a database with no other way shows none.
 */
export function DatabaseAddGameButton({ database }: { database: SuccessDatabaseInfo }) {
  const { t } = useTranslation();
  const [newGame, ...others] = useDatabaseAddGameActions(database);
  return (
    // Shrinks to the row at narrow widths and large text: the label wraps, the arrow keeps its size.
    <Group gap={0} wrap="nowrap" miw={0} maw="100%">
      <ExplainedAction explanation={t("Databases.NewGame.Desc")}>
        <Button
          {...libraryButtonProps}
          variant="default"
          leftSection={<Plus size="1rem" />}
          onClick={newGame.run}
          miw={0}
          style={
            others.length > 0
              ? { flexShrink: 1, borderTopRightRadius: 0, borderBottomRightRadius: 0 }
              : { flexShrink: 1 }
          }
        >
          {newGame.label}
        </Button>
      </ExplainedAction>
      {others.length > 0 && (
        <Menu position="bottom-end" shadow="md" withinPortal>
          <Menu.Target>
            <IconAction
              label={t("Databases.AddGame.More", { defaultValue: "More ways to add games" })}
              variant="default"
              size="input-sm"
              style={{
                flexShrink: 0,
                borderTopLeftRadius: 0,
                borderBottomLeftRadius: 0,
                borderLeftWidth: 0,
              }}
            >
              <ChevronDown size="1rem" />
            </IconAction>
          </Menu.Target>
          <Menu.Dropdown>
            {others.map((action) => (
              <Menu.Item key={action.key} leftSection={action.icon} onClick={action.run}>
                {action.label}
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
      )}
    </Group>
  );
}
