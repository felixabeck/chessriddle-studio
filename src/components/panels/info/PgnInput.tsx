import { useOwnerTabId, useTabAtom } from "@/state/tabScope";
import { Box, Button, rem, Stack, Text, Textarea } from "@mantine/core";
import { Check, Copy } from "lucide-react";
import deepEqual from "fast-deep-equal";
import { useAtom } from "jotai";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useClipboardCopy } from "@/hooks/useClipboardCopy";
import { useStore } from "zustand";
import { isTreeViewDeferred, useTreeView } from "@/state/deferredTreeView";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { IconAction } from "@/components/common/IconAction";
import { CheckboxRow } from "@/components/common/CheckboxRow";
import { closingTabsAtom, pgnOptionsFamily, tabsAtom } from "@/state/atoms";
import { getCachedTreeStore, type TreeStore } from "@/state/store/tree";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { getPGN, parsePGNWithLossReport } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import { formatMoveNumber } from "@/utils/format";
import type { TreeNode } from "@/utils/treeReducer";
import { isTreeTab, loadTreeTabSave, sameTabOwner, useTabActions } from "@/utils/tabs";

// Accepted edits belong to the cached document across panel remounts. One pending edit per
// store is retired by newer intent or document changes, and releases every subscription.
const pendingPgnEdits = new WeakMap<TreeStore, { retire: () => void }>();

/**
 * Why the edited text cannot replace the game with the start position `currentFen`, or null when
 * the parsed tree holds all of it. A game that already starts from an illegal position may keep it
 * as long as nothing else is lost.
 */
function refusalReason(
  {
    tree,
    losses,
    moveLegalityFailures: [failure],
  }: Awaited<ReturnType<typeof parsePGNWithLossReport>>,
  currentFen: string,
  t: TFunction,
): string | null {
  const [start] = positionFromFen(tree.root.fen);
  if (!start && (losses.length > 0 || tree.root.fen !== currentFen))
    return t("PgnInput.IllegalStart");
  if (failure) {
    const move = `${formatMoveNumber(failure.halfMoves)} ${failure.text}`;
    return t("PgnInput.IllegalMove", { move });
  }
  return losses.length > 0 ? t("PgnInput.ContentLost") : null;
}

type EditorDraft = {
  text: string;
  root: TreeNode;
  base: string;
  /** Why the last Update of this text was refused. */
  refusal?: string;
};

function PgnInput() {
  const store = useContext(TreeStateContext)!;
  const tabId = useOwnerTabId();
  const { workspace, getTab } = useTabActions();
  const mounted = useRef(false);
  const { root, headers } = useTreeView(store);
  const applyPgnEdit = useStore(store, (s) => s.applyPgnEdit);
  // A repertoire in Read shows its PGN but takes no edit of it (the store refuses one too).
  const reading = useStore(store, (s) => s.editMode === "read");
  const [options, setOptions] = useAtom(useTabAtom(pgnOptionsFamily));
  const { t } = useTranslation();
  const { copied, copy } = useClipboardCopy(t("Board.CopyFailed"));

  const realPGN = useMemo(() => {
    if (isTreeViewDeferred(store)) return "";
    return getPGN(root, {
      headers: headers,
      glyphs: true,
      comments: true,
      variations: true,
      extraMarkups: true,
    });
  }, [root, headers, store]);

  const pgn = useMemo(() => {
    if (isTreeViewDeferred(store)) return "";
    return getPGN(root, {
      headers: headers,
      glyphs: options.glyphs,
      comments: options.comments,
      variations: options.variations,
      extraMarkups: options.extraMarkups,
    });
  }, [root, headers, options, store]);

  const hidesContent = pgn !== realPGN;

  const [editor, setEditor] = useState<EditorDraft>({ text: pgn, root, base: pgn });
  const tmp = editor.text;
  const setTmp = (text: string) => setEditor((current) => ({ text, root, base: current.base }));
  const serializedPgn = useRef(pgn);
  const draftIsComplete = editor.base === realPGN;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    // Root identity changes when analysis stores a score. The serialized PGN often
    // does not. Only a new serialization replaces the draft; the editor still follows
    // the root that produced the text the user is looking at.
    const serializedChanged = !Object.is(serializedPgn.current, pgn);
    serializedPgn.current = pgn;
    setEditor((current) => {
      if (serializedChanged) return { text: pgn, root, base: pgn };
      return current.root === root ? current : { ...current, root };
    });
  }, [pgn, root]);

  const controls = (
    <>
      <Text component="label" htmlFor="pgn-editor" fw="bold">
        {t("PgnInput.Editor", { defaultValue: "PGN editor" })}
      </Text>
      <CheckboxRow my="sm">
        <CheckboxRow.Item
          label={t("PgnInput.Comments")}
          checked={options.comments}
          onChange={() => setOptions({ ...options, comments: !options.comments })}
        />
        <CheckboxRow.Item
          label={t("PgnInput.Glyphs")}
          checked={options.glyphs}
          onChange={() => setOptions({ ...options, glyphs: !options.glyphs })}
        />
        <CheckboxRow.Item
          label={t("PgnInput.Variations")}
          checked={options.variations}
          onChange={() => setOptions({ ...options, variations: !options.variations })}
        />
        <CheckboxRow.Item
          label={t("PgnInput.ExtraMarkups")}
          checked={options.extraMarkups}
          onChange={() => setOptions({ ...options, extraMarkups: !options.extraMarkups })}
        />
      </CheckboxRow>
      {hidesContent && (
        <Text size="xs" c="dimmed">
          {t("PgnInput.FilteredReadOnly")}
        </Text>
      )}
    </>
  );

  async function updatePgn() {
    if (hidesContent || !draftIsComplete) return;
    if (root !== store.getState().root || editor.root !== store.getState().root) return;
    const owner = getTab(tabId);
    if (!owner || getCachedTreeStore(tabId) !== store || workspace.get(closingTabsAtom).has(tabId))
      return;
    pendingPgnEdits.get(store)?.retire();
    const captured = store.getState();
    const source = {
      linkedSource: captured.linkedSource,
      sourceStamp: captured.sourceStamp,
      appendAttempted: captured.appendAttempted,
    };
    const controller = new AbortController();
    const subscriptions: Array<() => void> = [];
    const operation = {
      retire: () => {
        if (pendingPgnEdits.get(store) === operation) pendingPgnEdits.delete(store);
        for (const stop of subscriptions.splice(0)) stop();
        controller.abort();
      },
    };
    const isCurrent = () => {
      const current = getTab(tabId);
      const live = store.getState();
      return (
        pendingPgnEdits.get(store) === operation &&
        !controller.signal.aborted &&
        sameTabOwner(current, owner) &&
        deepEqual(current.gameOrigin, owner.gameOrigin) &&
        !workspace.get(closingTabsAtom).has(tabId) &&
        getCachedTreeStore(tabId) === store &&
        live.root === captured.root &&
        live.headers === captured.headers &&
        live.sourceStamp === source.sourceStamp &&
        live.linkedSource === source.linkedSource &&
        live.appendAttempted === source.appendAttempted
      );
    };
    const retireChangedDocument = () => {
      if (!isCurrent()) operation.retire();
    };
    pendingPgnEdits.set(store, operation);
    try {
      subscriptions.push(store.subscribe(retireChangedDocument));
      subscriptions.push(workspace.sub(tabsAtom, retireChangedDocument));
      subscriptions.push(workspace.sub(closingTabsAtom, retireChangedDocument));
      if (!isCurrent()) return;
      const resolveEdit = isTreeTab(owner) ? (await loadTreeTabSave()).resolveTreeTabEdit : null;
      const report = await parsePGNWithLossReport(tmp, undefined, { signal: controller.signal });
      if (!isCurrent()) return;
      const reason = refusalReason(report, captured.root.fen, t);
      if (reason !== null) {
        const refusal = `${reason} ${t("PgnInput.NotUpdated")}`;
        if (mounted.current)
          setEditor((current) => (current.text === tmp ? { ...current, refusal } : current));
        else notifyUnlessCancelled(t("Common.Error"), { category: "validation", message: refusal });
        return;
      }
      const parsed = report.tree;
      const next = resolveEdit
        ? resolveEdit(parsed, captured)
        : deepEqual(parsed.root, captured.root) && deepEqual(parsed.headers, captured.headers)
          ? null
          : parsed;
      // Release before publishing so our own accepted edit cannot retire its operation.
      operation.retire();
      if (next) {
        applyPgnEdit({
          ...next,
          linkedSource: source.linkedSource,
          sourceStamp: source.sourceStamp,
          appendAttempted: source.appendAttempted,
          dirty: true,
          position: [],
        });
      } else if (mounted.current) setTmp(pgn);
    } catch (error) {
      if (isCurrent()) notifyUnlessCancelled(t("Common.Error"), error);
    } finally {
      operation.retire();
    }
  }

  const pgnArea = (
    <Box style={{ position: "relative" }}>
      <Textarea
        id="pgn-editor"
        aria-label={t("Common.PGNGame")}
        autosize
        readOnly={hidesContent || reading}
        description={reading ? t("Repertoire.Mode.SwitchToEdit") : undefined}
        error={editor.refusal !== undefined}
        value={tmp}
        onChange={(e) => {
          pendingPgnEdits.get(store)?.retire();
          setTmp(e.currentTarget.value);
        }}
      />
      <IconAction
        label={copied ? t("Common.Copied") : t("Menu.Edit.Copy")}
        color={copied ? "success" : "gray"}
        variant="subtle"
        onClick={() => void copy(tmp)}
        style={{ position: "absolute", top: 15, right: 15 }}
      >
        {copied ? <Check style={{ width: rem(16) }} /> : <Copy style={{ width: rem(16) }} />}
      </IconAction>
      {!hidesContent && !reading && draftIsComplete && realPGN !== tmp && (
        <Button style={{ position: "absolute", bottom: 15, right: 15 }} onClick={() => updatePgn()}>
          {t("Common.Update")}
        </Button>
      )}
    </Box>
  );

  return (
    <Stack gap={0}>
      {controls}
      {pgnArea}
      {/* Below the box Update is placed in: the field's own error text would lie under the button. */}
      {editor.refusal !== undefined && (
        <Text size="sm" c="danger" role="alert" style={{ overflowWrap: "anywhere" }}>
          {editor.refusal}
        </Text>
      )}
    </Stack>
  );
}

export default PgnInput;
