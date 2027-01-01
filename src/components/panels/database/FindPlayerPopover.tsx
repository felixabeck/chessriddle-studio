import { Button, Group, Select, Stack, Text, TextInput } from "@mantine/core";
import { Search } from "lucide-react";
import { type ReactElement, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle, Player } from "@/bindings";
import AppPopover, { FORM_POPOVER_WIDTH } from "@/components/common/AppPopover";
import { databaseDisplayName } from "@/components/databases/databaseLookup";
import { playerSource } from "@/components/databases/PlayerSearchInput";
import { useDatabaseNameSearch } from "@/components/databases/useDatabaseNameSearch";
import { databaseHandleFromKey, databaseHandleKey, type ManagedDatabaseInfo } from "@/utils/db";
import { formatNumber } from "@/utils/format";
import { MAX_SHOWN_PLAYERS } from "@/utils/pathCapabilities";

// The popover's own dropdowns stay inside it, so using one is not a click outside it.
const NESTED = { withinPortal: false } as const;

/** One database's player search with a W and a B button per result. */
function PlayerResults({
  database,
  canAdd,
  onPick,
}: {
  database: DatabaseHandle;
  canAdd: boolean;
  onPick: (database: DatabaseHandle, player: Player, color: "white" | "black") => void;
}) {
  const { t, i18n } = useTranslation();
  // The field only searches: a result is added with W or B, never kept as the field's value.
  const search = useDatabaseNameSearch({
    file: database,
    value: undefined,
    setValue: () => undefined,
    source: playerSource,
  });
  const reason = canAdd ? undefined : t("Board.Database.Players.Full", { max: MAX_SHOWN_PLAYERS });
  return (
    <Stack gap="xs">
      <TextInput
        data-autofocus
        leftSection={<Search size="1rem" />}
        placeholder={t("Board.Database.Players.SearchName")}
        aria-label={t("Board.Database.Players.SearchName")}
        value={search.text}
        onChange={(event) => search.change(event.currentTarget.value)}
      />
      {reason && (
        <Text fz="xs" c="dimmed">
          {reason}
        </Text>
      )}
      <Stack gap={4} role="list" aria-label={t("Board.Database.Players.Results")}>
        {search.data.map((player) => (
          <Group key={player.id} gap="xs" wrap="nowrap" role="listitem" data-player-result>
            <Stack gap={0} miw={0} flex={1}>
              <Text fz="sm" truncate data-tooltip={player.name ?? undefined}>
                {player.name}
              </Text>
              <Text fz="xs" c="dimmed">
                {[
                  player.elo ? String(player.elo) : null,
                  t("Files.GameCountSuffix", {
                    number: formatNumber(player.game_count ?? 0, i18n.language),
                  }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </Stack>
            {(["white", "black"] as const).map((color) => (
              <Button
                key={color}
                size="compact-sm"
                variant="default"
                disabled={!canAdd}
                data-tooltip={reason}
                aria-description={reason}
                aria-label={t(
                  color === "white"
                    ? "Board.Database.Players.AddAsWhite"
                    : "Board.Database.Players.AddAsBlack",
                  { name: player.name ?? "" },
                )}
                onClick={() => onPick(database, player, color)}
              >
                {t(
                  color === "white"
                    ? "Board.Database.Players.WhiteShort"
                    : "Board.Database.Players.BlackShort",
                )}
              </Button>
            ))}
          </Group>
        ))}
      </Stack>
    </Stack>
  );
}

/**
 * Find Player: a database and a name, then W or B on a result adds that player's tab and closes
 * the popover. `target` is what it opens below; the caller opens it, so a menu item can as well.
 */
function FindPlayerPopover({
  target,
  opened,
  onClose,
  databases,
  defaultDatabase,
  canAdd,
  onPick,
}: {
  target: ReactElement;
  opened: boolean;
  onClose: () => void;
  databases: readonly ManagedDatabaseInfo[];
  defaultDatabase: DatabaseHandle | null;
  canAdd: boolean;
  onPick: (database: DatabaseHandle, player: Player, color: "white" | "black") => void;
}) {
  const { t } = useTranslation();
  const readable = databases.filter((database) => database.type === "success");
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const isReadable = (key: string) =>
    readable.some((database) => databaseHandleKey(database.file) === key);
  const defaultKey =
    defaultDatabase && isReadable(databaseHandleKey(defaultDatabase))
      ? databaseHandleKey(defaultDatabase)
      : readable[0]
        ? databaseHandleKey(readable[0].file)
        : null;
  // The choice outlives the popover, so a database since removed or unreadable falls back.
  const databaseKey = chosenKey && isReadable(chosenKey) ? chosenKey : defaultKey;
  const database = databaseHandleFromKey(readable, databaseKey);
  return (
    <AppPopover
      opened={opened}
      onChange={(next) => {
        if (!next) onClose();
      }}
      position="bottom-start"
      shadow="md"
      width={FORM_POPOVER_WIDTH}
      withinPortal
    >
      <AppPopover.Target>{target}</AppPopover.Target>
      <AppPopover.Dropdown data-find-player>
        <Stack gap="sm">
          <Text fz="sm" fw={600}>
            {t("Board.Database.Players.Find")}
          </Text>
          <Select
            aria-label={t("Board.Database.Players.Database")}
            data={readable.map((info) => ({
              value: databaseHandleKey(info.file),
              label: databaseDisplayName(info),
            }))}
            value={databaseKey}
            onChange={setChosenKey}
            allowDeselect={false}
            comboboxProps={NESTED}
          />
          {database ? (
            // A new database starts a new search.
            <PlayerResults
              key={databaseHandleKey(database)}
              database={database}
              canAdd={canAdd}
              onPick={(...pick) => {
                onPick(...pick);
                onClose();
              }}
            />
          ) : (
            <Text fz="sm" c="dimmed">
              {t("Board.Database.Players.NoDatabase")}
            </Text>
          )}
        </Stack>
      </AppPopover.Dropdown>
    </AppPopover>
  );
}

export default FindPlayerPopover;
