import { Button, Group, Text, UnstyledButton } from "@mantine/core";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { useNotationFocus } from "@/components/boards/useNotationFocus";
import { useSettledTree, useTreeViewDeferred } from "@/state/deferredTreeView";
import type { TreeStore } from "@/state/store/tree";
import { getTreeStats } from "@/utils/repertoire";
import { ownReplySummary } from "@/utils/treeReducer";
import { releasePointerFocus } from "./MoveCell";
import { resolveFocusPath } from "./notationRows";
import { useVariationJump } from "./TreeStateContext";

const DEFERRED_STATS = { total: 0, leafs: 0, depth: 0, openVariations: 0 };

type SettledTree = ReturnType<typeof useSettledTree>;

// While a file install defers the view, skip the tree walk; release re-renders with real counts.
// The counts follow the settled tree, so an edit paints before the whole tree is walked.
function useTreeStats({ root }: SettledTree, deferred: boolean) {
  return useMemo(() => (deferred ? DEFERRED_STATS : getTreeStats(root)), [deferred, root]);
}

export function TreeStatsBar({
  store,
  repertoire = false,
}: {
  store: TreeStore;
  /**
   * A repertoire's tree: the line also counts the positions with several of the player's replies,
   * jumps to the replies practice does not accept yet, and keeps one or all of them.
   */
  repertoire?: boolean;
}) {
  const { t } = useTranslation();
  const settled = useSettledTree(store);
  // A hook, not a read at render: the React Compiler would cache a plain read per store.
  const deferred = useTreeViewDeferred(store);
  const stats = useTreeStats(settled, deferred);
  const goToNextOpenVariation = useVariationJump(store, "goToNextOpenVariation");
  const openVariationsLabel = `${t("TreeStats.OpenVariations")}: ${stats.openVariations}`;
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
      {repertoire && !deferred && <OwnReplies store={store} settled={settled} />}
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
  "data-open-replies"?: number;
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

/**
 * Several own replies (`ownReplySummary`): the count of positions with several of the player's
 * replies; the replies practice does not accept yet, as a jump; "Keep this move" on such a reply
 * under the cursor; "Keep all" for the part in view (the notation's focus, else the whole tree).
 * Everything is computed on the settled tree and does nothing while it lags.
 */
function OwnReplies({ store, settled }: { store: TreeStore; settled: SettledTree }) {
  const { t } = useTranslation();
  const { root, headers, pending } = settled;
  const color = headers.orientation ?? "white";
  const start = useMemo(() => headers.start ?? [], [headers.start]);
  const position = useStore(store, (state) => state.position);
  const goToNextOpenReply = useVariationJump(store, "goToNextOpenReply");
  const { path: part, resolved } = useNotationFocus(root, store);
  const whole = useMemo(() => ownReplySummary(root, color, start), [color, root, start]);
  const inPart = useMemo(
    () =>
      part.length === 0
        ? whole.openReplies.length
        : ownReplySummary(root, color, start, part).openReplies.length,
    [color, part, root, start, whole],
  );
  const onOpenReply = useMemo(() => {
    const key = position.join(",");
    return whole.openReplies.some((path) => path.join(",") === key);
  }, [position, whole]);

  const keepThisMove = () => {
    const state = store.getState();
    // Only on the tree these controls were computed for, and only while the cursor still stands
    // on a reply practice does not accept.
    if (state.root !== root || state.headers !== headers) return;
    const key = state.position.join(",");
    if (!whole.openReplies.some((path) => path.join(",") === key)) return;
    state.setKeepBoth(state.position, true);
  };
  const keepAll = () => {
    const state = store.getState();
    // The part as it was shown: another document, or a focused line no longer there in full,
    // changes nothing instead of keeping a wider part.
    if (state.documentId !== resolved.documentId) return;
    const livePart = resolveFocusPath(state.root, resolved.tokens);
    if (livePart.length !== resolved.tokens.length) return;
    state.keepOpenReplies(livePart);
  };

  const open = whole.openReplies.length;
  return (
    <>
      <Text fz="xs" c="dimmed" data-several-replies={whole.severalReplies}>
        {t("TreeStats.SeveralReplies", { count: whole.severalReplies })}
      </Text>
      {open > 0 && (
        <JumpStat
          label={t("TreeStats.NotAccepted", { count: open })}
          count={open}
          title={t("TreeStats.NextNotAccepted")}
          onJump={goToNextOpenReply}
          data-open-replies={open}
        />
      )}
      {onOpenReply && (
        <Button size="compact-xs" variant="light" disabled={pending} onClick={keepThisMove}>
          {t("TreeStats.KeepThisMove")}
        </Button>
      )}
      {inPart > 0 && (
        <Button size="compact-xs" variant="subtle" disabled={pending} onClick={keepAll}>
          {t("TreeStats.KeepAll", { count: inPart })}
        </Button>
      )}
    </>
  );
}
