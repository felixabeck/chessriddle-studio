import { savedPreparationsAtom } from "@/state/preparationPreferences";
import { Button, Group, Stack, Text } from "@mantine/core";
import { ExternalLink, Trash2 } from "lucide-react";
import { useAtomValue, useSetAtom } from "jotai";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import { deckCountable } from "@/components/library/useLibraryDueCounts";
import type { PracticeDeckValue } from "@/state/practiceStorage";
import { type SavedPreparation, withoutSavedPreparation } from "@/state/savedPreparations";
import { preparationProgress } from "@/utils/preparationProgress";

/** Preparations shown in the popover; the older ones are reached through the player's card. */
const SHOWN = 5;

/**
 * The preparations trained last: opponent, colour and how many of their positions were trained
 * since. `decks` are all repertoire decks, `null` while one is still read.
 */
export default function SavedPreparations({
  decks,
  onContinue,
  onOpen,
}: {
  decks: ReadonlyMap<string, PracticeDeckValue> | null;
  onContinue: (entry: SavedPreparation) => void;
  onOpen: (entry: SavedPreparation) => void;
}) {
  const { t } = useTranslation();
  const entries = useAtomValue(savedPreparationsAtom);
  const setEntries = useSetAtom(savedPreparationsAtom);
  const shown = useMemo(() => entries.slice(-SHOWN).reverse(), [entries]);
  const progress = useMemo(() => {
    const read = decks && [...decks.values()];
    if (!read?.every(deckCountable)) return null;
    return shown.map((entry) =>
      preparationProgress(
        entry,
        read.map((deck) => deck.positions),
      ),
    );
  }, [decks, shown]);
  if (shown.length === 0) return null;
  return (
    <Stack gap={4} role="list" aria-label={t("Home.Prepare.Saved")} data-saved-preparations>
      <Text size="sm" fw={600}>
        {t("Home.Prepare.Saved")}
      </Text>
      {shown.map((entry, index) => {
        const done = progress?.[index];
        const color = t(
          entry.opponentColor === "white" ? "Home.Prepare.PlaysWhite" : "Home.Prepare.PlaysBlack",
        );
        return (
          <Group key={entry.id} gap="xs" wrap="nowrap" role="listitem" data-saved-preparation>
            <Stack gap={0} miw={0} flex={1}>
              <Text fz="sm" truncate data-tooltip={entry.playerName}>
                {entry.playerName}
              </Text>
              <Text fz="xs" c="dimmed">
                {color}
              </Text>
              {done && done.total > 0 && (
                <Text fz="xs" c="dimmed">
                  {t("Home.Prepare.Progress", done)}
                </Text>
              )}
            </Stack>
            <Button
              size="compact-sm"
              variant="default"
              aria-label={`${t("Home.Prepare.Continue")}: ${entry.playerName}, ${color}`}
              onClick={() => onContinue(entry)}
            >
              {t("Home.Prepare.Continue")}
            </Button>
            <IconAction label={t("Home.Prepare.Open")} onClick={() => onOpen(entry)}>
              <ExternalLink size={16} />
            </IconAction>
            <IconAction
              label={t("Home.Prepare.Remove")}
              onClick={() => setEntries((list) => withoutSavedPreparation(list, entry.id))}
            >
              <Trash2 size={16} />
            </IconAction>
          </Group>
        );
      })}
    </Stack>
  );
}
