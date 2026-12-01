import { Group, Text, UnstyledButton } from "@mantine/core";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { isTreeViewDeferred, useTreeView } from "@/state/deferredTreeView";
import type { TreeStore } from "@/state/store/tree";
import { getStats } from "@/utils/repertoire";
import { doubleReplyPaths } from "@/utils/treeReducer";
import { releasePointerFocus } from "./MoveCell";
import { useVariationJump } from "./TreeStateContext";

const DEFERRED_STATS = { total: 0, leafs: 0, depth: 0, openVariations: 0 };

// While a file install defers the view, skip the tree walk; release re-renders with real counts.
export function useTreeStats(store: TreeStore) {
  const view = useTreeView(store);
  return isTreeViewDeferred(store) ? DEFERRED_STATS : getStats(view);
}

/** Positions with a double reply for the tree's orientation and Start; 0 while the view is deferred. */
function useDoubleReplyCount(store: TreeStore, enabled: boolean): number {
  const view = useTreeView(store);
  const deferred = isTreeViewDeferred(store);
  const { root } = view;
  const { orientation, start } = view.headers;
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
  const stats = useTreeStats(store);
  const goToNextOpenVariation = useVariationJump(store, "goToNextOpenVariation");
  const doubleReplies = useDoubleReplyCount(store, repertoire);
  const goToNextDoubleReply = useVariationJump(store, "goToNextDoubleReply");
  const openVariationsLabel = `${t("TreeStats.OpenVariations")}: ${stats.openVariations}`;
  const doubleRepliesLabel = `${t("TreeStats.DoubleReplies")}: ${doubleReplies}`;
  return (
    <Group gap="md">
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
