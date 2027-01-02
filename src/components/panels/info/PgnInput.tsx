import { useOwnerTabId, useTabAtom } from "@/state/tabScope";
import { Box, Button, rem, Stack, Text, Textarea } from "@mantine/core";
import { Check, Copy } from "lucide-react";
import deepEqual from "fast-deep-equal";
import { useAtom } from "jotai";
import { useContext, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useClipboardCopy } from "@/hooks/useClipboardCopy";
import { createStore, type StoreApi, useStore } from "zustand";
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
import { isTreeTab, loadTreeTabSave, sameTabOwner, useTabActions } from "@/utils/tabs";

// Accepted edits belong to the cached document across panel remounts. One pending edit per
// store is retired by newer intent or document changes, and releases every subscription.
const pendingPgnEdits = new WeakMap<TreeStore, { retire: () => void }>();

type EditorDraft = {
  text: string;
  /** The document and its PGN the text was typed over: shown only while both are the present ones. */
  documentId: number;
  base: string;
  /** Why the last Update of this text was refused. */
  refusal?: string;
};
type DraftStore = StoreApi<{ draft: EditorDraft | null }>;

// Typed text not yet taken with Update belongs to the document too: every way to leave the panel
// unmounts the editor. At most one draft per tree store, gone with it.
const pgnDrafts = new WeakMap<TreeStore, DraftStore>();

function draftStoreOf(store: TreeStore): DraftStore {
  let draftStore = pgnDrafts.get(store);
  if (!draftStore) {
    draftStore = createStore(() => ({ draft: null }));
    pgnDrafts.set(store, draftStore);
  }
  return draftStore;
}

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

function PgnInput() {
  const store = useContext(TreeStateContext)!;
  const tabId = useOwnerTabId();
  const { workspace, getTab } = useTabActions();
  const mounted = useRef(false);
  const root = useTreeView(store, (s) => s.root);
  const headers = useTreeView(store, (s) => s.headers);
  const documentId = useTreeView(store, (s) => s.documentId);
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

  const draftStore = draftStoreOf(store);
  const kept = useStore(draftStore, (s) => s.draft);
  // Compared by text, not by root: showing a stored review gives the tree a new root without
  // changing the PGN. A changed game or filter only hides the draft, so Undo brings it back. Read
  // shows the game itself.
  const draft = !reading && kept?.documentId === documentId && kept.base === pgn ? kept : null;
  const text = draft?.text ?? pgn;
  const refusal = draft?.refusal;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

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
    if (hidesContent) return;
    if (root !== store.getState().root) return;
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
    const refuse = (reason: string) => {
      const message = `${reason} ${t("PgnInput.NotUpdated")}`;
      draftStore.setState(({ draft: current }) =>
        current?.text === text ? { draft: { ...current, refusal: message } } : {},
      );
      if (!mounted.current || store.getState().editMode === "read")
        notifyUnlessCancelled(t("Common.Error"), { category: "validation", message });
    };
    pendingPgnEdits.set(store, operation);
    try {
      subscriptions.push(store.subscribe(retireChangedDocument));
      subscriptions.push(workspace.sub(tabsAtom, retireChangedDocument));
      subscriptions.push(workspace.sub(closingTabsAtom, retireChangedDocument));
      if (!isCurrent()) return;
      const resolveEdit = isTreeTab(owner) ? (await loadTreeTabSave()).resolveTreeTabEdit : null;
      const report = await parsePGNWithLossReport(text, undefined, { signal: controller.signal });
      if (!isCurrent()) return;
      const reason = refusalReason(report, captured.root.fen, t);
      if (reason !== null) {
        refuse(reason);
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
        // The store takes no edit when the repertoire went to Read meanwhile: keep the text.
        if (store.getState().root === captured.root) {
          refuse(t("Repertoire.Mode.SwitchToEdit"));
          return;
        }
      }
      draftStore.setState({ draft: null });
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
        error={refusal !== undefined}
        value={text}
        onChange={(e) => {
          pendingPgnEdits.get(store)?.retire();
          const typed = e.currentTarget.value;
          draftStore.setState({
            draft: typed === pgn ? null : { text: typed, documentId, base: pgn },
          });
        }}
      />
      <IconAction
        label={copied ? t("Common.Copied") : t("Menu.Edit.Copy")}
        color={copied ? "success" : "gray"}
        variant="subtle"
        onClick={() => void copy(text)}
        style={{ position: "absolute", top: 15, right: 15 }}
      >
        {copied ? <Check style={{ width: rem(16) }} /> : <Copy style={{ width: rem(16) }} />}
      </IconAction>
      {!hidesContent && draft && (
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
      {refusal !== undefined && (
        <Text size="sm" c="danger" role="alert" style={{ overflowWrap: "anywhere" }}>
          {refusal}
        </Text>
      )}
    </Stack>
  );
}

export default PgnInput;
