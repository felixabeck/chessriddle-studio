import { Group, Text, UnstyledButton } from "@mantine/core";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSettledTree, useTreeViewDeferred } from "@/state/deferredTreeView";
import type { TreeStore } from "@/state/store/tree";
import { getTreeStats } from "@/utils/repertoire";
import { releasePointerFocus } from "./MoveCell";
import {
  useMarksOpenVariations,
  useOpenVariationCheck,
  useVariationJump,
} from "@/hooks/openVariationHooks";

const DEFERRED_STATS = { total: 0, leafs: 0, depth: 0, openVariations: 0 };

type SettledTree = ReturnType<typeof useSettledTree>;

// While a file install defers the view, skip the tree walk; release re-renders with real counts.
// The counts follow the settled tree, so an edit paints before the whole tree is walked. Open
// variations follow the notation frame's rule, the file's other chapters included.
function useTreeStats({ root }: SettledTree, deferred: boolean, store: TreeStore) {
  const isOpen = useOpenVariationCheck(root, store);
  return useMemo(
    () => (deferred ? DEFERRED_STATS : getTreeStats(root, isOpen)),
    [deferred, root, isOpen],
  );
}

/** The tree's counts and the jump to its next open variation. */
export type TreeFigures = {
  stats: ReturnType<typeof getTreeStats>;
  /** The counts are for the tree before the last edit. */
  pending: boolean;
  /** Only a repertoire marks open variations; it also calls its variations lines. */
  repertoire: boolean;
  goToNextOpenVariation: () => void;
};

export function useTreeFigures(store: TreeStore): TreeFigures {
  const settled = useSettledTree(store);
  // A hook, not a read at render: the React Compiler would cache a plain read per store.
  const deferred = useTreeViewDeferred(store);
  const stats = useTreeStats(settled, deferred, store);
  const repertoire = useMarksOpenVariations();
  const goToNextOpenVariation = useVariationJump(store);
  return { stats, pending: settled.pending, repertoire, goToNextOpenVariation };
}

export function TreeStatsBar({ store }: { store: TreeStore }) {
  return <TreeStatsLine figures={useTreeFigures(store)} withOpenVariations />;
}

/** The counts in one line; `withOpenVariations` adds the jump where no other control offers it. */
export function TreeStatsLine({
  figures: { stats, pending, repertoire, goToNextOpenVariation },
  withOpenVariations = false,
}: {
  figures: TreeFigures;
  withOpenVariations?: boolean;
}) {
  const { t } = useTranslation();
  const openVariationsLabel = `${t("TreeStats.OpenVariations")}: ${stats.openVariations}`;
  return (
    // While the counts are for the tree before the last edit, they are marked busy.
    <Group gap="md" aria-busy={pending || undefined} data-tree-stats>
      <Text fz="xs" c="dimmed">
        {repertoire ? t("Board.Practice.Build.Lines") : t("TreeStats.Variations")}: {stats.leafs}
      </Text>
      <Text fz="xs" c="dimmed">
        {repertoire ? t("TreeStats.LongestLine") : t("TreeStats.MaxDepth")}: {stats.depth}
      </Text>
      <Text fz="xs" c="dimmed">
        {t("TreeStats.TotalMoves")}: {stats.total}
      </Text>
      {withOpenVariations && repertoire && (
        <JumpStat
          label={openVariationsLabel}
          count={stats.openVariations}
          hint={t("TreeStats.NextOpenVariation")}
          onJump={goToNextOpenVariation}
        />
      )}
    </Group>
  );
}

/** A count that becomes a jump control while something is left to do. */
function JumpStat({
  label,
  count,
  hint,
  onJump,
}: {
  label: string;
  count: number;
  hint: string;
  onJump: () => void;
}) {
  if (count === 0) {
    return (
      <Text fz="xs" c="dimmed">
        {label}
      </Text>
    );
  }
  // Something is left to do, so the entry is a control in the open-variation mark's colour.
  return (
    <UnstyledButton
      fz="xs"
      c="var(--cf-open-variation)"
      td="underline"
      data-tooltip={hint}
      aria-description={hint}
      onClick={(event) => {
        // The jump moves the game elsewhere; a later key press must not ring this control.
        releasePointerFocus(event);
        onJump();
      }}
    >
      {label}
    </UnstyledButton>
  );
}
