import { Button, Group } from "@mantine/core";
import { X } from "lucide-react";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import type { PlayerEntry } from "@/state/explorerPlayers";
import { playerIdentity, samePlayerIdentity } from "@/utils/pathCapabilities";
import { usePlayerName } from "./usePlayerName";

/** A tab's result from the player's side: Won, Lost or Draw. */
export function playerResultLabel(t: TFunction, result: Exclude<PlayerEntry["result"], "any">) {
  switch (result) {
    case "won":
      return t("Board.Database.Players.ResultWon");
    case "lost":
      return t("Board.Database.Players.ResultLost");
    case "draw":
      return t("Board.Database.Players.ResultDraw");
  }
}

/** In a narrow column a label is cut short rather than pushed past the column's edge. */
const TRUNCATED_LABEL = { label: { overflow: "hidden", textOverflow: "ellipsis" } } as const;

/** A player tab's name with the colour searched, e.g. "Gukesh D (B)". */
export function playerTabLabel(
  t: TFunction,
  name: string | undefined,
  color: PlayerEntry["color"],
): string {
  return t(
    color === "white" ? "Board.Database.Players.TabWhite" : "Board.Database.Players.TabBlack",
    {
      name: name || t("Board.Database.Local.Player"),
    },
  );
}

function PlayerTab({
  entry,
  selected,
  onSelect,
  onClose,
}: {
  entry: PlayerEntry;
  selected: boolean;
  onSelect: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const label = playerTabLabel(t, usePlayerName(entry.database, entry.player), entry.color);
  return (
    <Group gap={0} wrap="nowrap" miw={0} maw="100%" data-player-tab>
      <Button
        size="compact-sm"
        variant={selected ? "light" : "subtle"}
        aria-pressed={selected}
        miw={0}
        maw="12rem"
        onClick={onSelect}
        data-tooltip={label}
        styles={TRUNCATED_LABEL}
      >
        {label}
      </Button>
      <IconAction
        label={t("Board.Database.Players.Close", { name: label })}
        variant="subtle"
        size="sm"
        onClick={onClose}
      >
        <X size="0.75rem" />
      </IconAction>
    </Group>
  );
}

/** The players column's tabs: one per shown player, then `actions` (adding a tab). */
export function PlayerTabStrip({
  shown,
  selected,
  onSelect,
  onClose,
  actions,
}: {
  shown: readonly PlayerEntry[];
  selected: PlayerEntry;
  onSelect: (entry: PlayerEntry) => void;
  onClose: (entry: PlayerEntry) => void;
  actions: ReactNode;
}) {
  const { t } = useTranslation();
  const selectedIdentity = playerIdentity(selected);
  return (
    <Group
      gap={4}
      wrap="wrap"
      miw={0}
      flex={1}
      role="group"
      aria-label={t("Board.Database.Players.Tabs")}
    >
      {shown.map((entry) => {
        const identity = playerIdentity(entry);
        return (
          <PlayerTab
            key={`${identity.database}:${identity.player}:${identity.color}`}
            entry={entry}
            selected={samePlayerIdentity(identity, selectedIdentity)}
            onSelect={() => onSelect(entry)}
            onClose={() => onClose(entry)}
          />
        );
      })}
      {actions}
    </Group>
  );
}

/** One-click colour and result of the selected player tab. */
export function PlayerTabButtons({
  entry,
  onChange,
}: {
  entry: PlayerEntry;
  onChange: (change: Partial<Pick<PlayerEntry, "color" | "result">>) => void;
}) {
  const { t } = useTranslation();
  const results = (["any", "won", "lost", "draw"] as const).map(
    (result) =>
      [result, result === "any" ? t("Common.All") : playerResultLabel(t, result)] as const,
  );
  const button = (pressed: boolean, label: string, onClick: () => void) => (
    <Button
      key={label}
      size="compact-sm"
      variant={pressed ? "filled" : "subtle"}
      aria-pressed={pressed}
      miw={0}
      maw="100%"
      data-tooltip={label}
      styles={TRUNCATED_LABEL}
      onClick={onClick}
    >
      {label}
    </Button>
  );
  return (
    <Group gap="xs" wrap="wrap">
      <Group
        gap={2}
        wrap="wrap"
        miw={0}
        role="group"
        aria-label={t("Board.Database.Players.Colour")}
      >
        {button(entry.color === "white", t("Fen.White"), () => onChange({ color: "white" }))}
        {button(entry.color === "black", t("Fen.Black"), () => onChange({ color: "black" }))}
      </Group>
      <Group gap={2} wrap="wrap" miw={0} role="group" aria-label={t("Board.Database.Local.Result")}>
        {results.map(([result, label]) =>
          button(entry.result === result, label, () => onChange({ result })),
        )}
      </Group>
    </Group>
  );
}
