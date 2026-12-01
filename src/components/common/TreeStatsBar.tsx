import { Group, Text, UnstyledButton } from "@mantine/core";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSettledTree, useTreeViewDeferred } from "@/state/deferredTreeView";
import type { TreeStore } from "@/state/store/tree";
import { getTreeStats } from "@/utils/repertoire";
import { doubleReplyPaths } from "@/utils/treeReducer";
import { releasePointerFocus } from "./MoveCell";
import { useVariationJump } from "./TreeStateContext";

const DEFERRED_STATS = { total: 0, leafs: 0, depth: 0, openVariations: 0 };

type SettledTree = ReturnType<typeof useSettledTree>;

// While a file install defers the view, skip the tree walk; release re-renders with real counts.
// The counts follow the settled tree, so an edit paints before the whole tree is walked.
function useTreeStats({ root }: SettledTree, deferred: boolean) {
  return useMemo(() => (deferred ? DEFERRED_STATS : getTreeStats(root)), [deferred, root]);
}

/** Positions with a double reply for the tree's orientation and Start; 0 while the view is deferred. */
function useDoubleReplyCount({ root, headers }: SettledTree, deferred: boolean, enabled: boolean) {
  const { orientation, start } = headers;
  return useMemo(
    () =>
      enabled && !deferred ? doubleReplyPaths(root, orientation ?? "white", start ?? []).length : 0,
    [deferred, enabled, orientation, root, start],
  );
}

export function TreeStatsBar({
  store,
  repertoire = false,
}: {
  store: TreeStore;
  /** A repertoire's tree: the line also counts double replies and jumps to the next one. */
  repertoire?: boolean;
}) {
  const { t } = useTranslation();
  const settled = useSettledTree(store);
  // A hook, not a read at render: the React Compiler would cache a plain read per store.
  const deferred = useTreeViewDeferred(store);
  const stats = useTreeStats(settled, deferred);
  const goToNextOpenVariation = useVariationJump(store, "goToNextOpenVariation");
  const doubleReplies = useDoubleReplyCount(settled, deferred, repertoire);
  const goToNextDoubleReply = useVariationJump(store, "goToNextDoubleReply");
  const openVariationsLabel = `${t("TreeStats.OpenVariations")}: ${stats.openVariations}`;
  const doubleRepliesLabel = `${t("TreeStats.DoubleReplies")}: ${doubleReplies}`;
  return (
    // While the counts are for the tree before the last edit, they are marked busy.
    <Group gap="md" aria-busy={settled.pending || undefined}>
      <Text fz="xs" c="dimmed">
        {t("TreeStats.Variations")}: {stats.leafs}
      </Text>
      <Text fz="xs" c="dimmed">
        {t("TreeStats.MaxDepth")}: {stats.depth}
      </Text>
      <Text fz="xs" c="dimmed">
        {t("TreeStats.TotalMoves")}: {stats.total}
      </Text>
      <JumpStat
        label={openVariationsLabel}
        count={stats.openVariations}
        title={t("TreeStats.NextOpenVariation")}
        onJump={goToNextOpenVariation}
      />
      {repertoire && (
        <JumpStat
          label={doubleRepliesLabel}
          count={doubleReplies}
          title={t("TreeStats.NextDoubleReply")}
          onJump={goToNextDoubleReply}
          data-double-replies={doubleReplies}
        />
      )}
    </Group>
  );
}

/** A count that becomes a jump control while something is left to do. */
function JumpStat({
  label,
  count,
  title,
  onJump,
  ...data
}: {
  label: string;
  count: number;
  title: string;
  onJump: () => void;
  "data-double-replies"?: number;
}) {
  if (count === 0) {
    return (
      <Text fz="xs" c="dimmed" {...data}>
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
      title={title}
      {...data}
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
