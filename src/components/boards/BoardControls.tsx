import { useOwnerTab } from "@/state/tabScope";
import { useToggleOrientation } from "./useToggleOrientation";
import { Center, Group, Loader, Menu, Text, Tooltip, VisuallyHidden } from "@mantine/core";
import {
  Undo2,
  Bookmark,
  BookmarkPlus,
  Camera,
  Check,
  ClipboardPaste,
  Copy,
  Save,
  Database,
  Ellipsis,
  FileText,
  LayoutGrid,
  LayoutTemplate,
  ListPlus,
  NotebookPen,
  PanelTop,
  Pencil,
  PencilOff,
  Printer,
  ArrowUpDown,
  Target,
  ScanSearch,
  SquarePlus,
} from "lucide-react";
import { tauri } from "@/platform/tauri";
import domtoimage from "dom-to-image";
import { useAtomValue } from "jotai";
import { memo, useContext, useMemo, useRef } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { shownTree } from "@/state/store/shownTree";
import IconAction from "@/components/common/IconAction";
import { MenuCheckboxItem } from "@/components/common/MenuCheckboxItem";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { keyMapAtom } from "@/state/keybinds";
import { useAnalysisTabLayoutKind } from "@/state/boardLayoutKind";
import { enginesAtom } from "@/state/atoms";
import { boardLayoutFamily, boardLayoutListAtom, findActiveLayoutId } from "@/state/layoutStorage";
import { formatKeymap } from "@/utils/formatKeymap";
import { backgroundHotkeyOptions } from "@/utils/keyboardOwnership";
import { useTabCommands } from "@/components/tabs/TabCommands";
import { usePlayFromHere } from "./usePlayFromHere";
import { useBoardClipboardShortcuts } from "./useBoardClipboardShortcuts";
import { useGameInProgress } from "./pasteGame";

/** The autosave status box: the size of the sm IconAction buttons beside it (Mantine --ai-size-sm). */
const SAVE_STATUS_SIZE = "calc(1.375rem * var(--mantine-scale))";

interface BoardControlsProps {
  boardRef: React.RefObject<HTMLDivElement | null>;
  editingMode: boolean;
  toggleEditingMode: () => void;
  dirty: boolean;
  saveFile?: () => void;
  autoSaveActive?: boolean;
  autoSaveFailed?: boolean;
  saveTo?: () => void;
  /** "Print…"; offered on analysis boards only. */
  onPrint?: () => void;
  /** "Add lines to a repertoire…"; offered on analysis boards only. */
  onAddLines?: () => void;
  onSavePositionToNotebook?: () => void;
  onOpenGameNote?: () => void;
  canTakeBack?: boolean;
  onTakeBack?: () => void;
  takeBackPending?: boolean;
  disableVariations?: boolean;
  allowEditing?: boolean;
  onApplyLayout?: (layoutId: string) => void;
  onSaveLayoutAs?: () => void;
  onManageLayouts?: () => void;
  /** Present only while the analysis board's tab strip is hidden. */
  onShowTabs?: () => void;
}

function BoardControls({
  boardRef,
  editingMode,
  toggleEditingMode,
  dirty,
  saveFile,
  autoSaveActive = false,
  autoSaveFailed = false,
  saveTo,
  onPrint,
  onAddLines,
  onSavePositionToNotebook,
  onOpenGameNote,
  canTakeBack,
  onTakeBack,
  takeBackPending,
  disableVariations,
  allowEditing,
  onApplyLayout,
  onSaveLayoutAs,
  onManageLayouts,
  onShowTabs,
}: BoardControlsProps) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const headers = useStore(store, (s) => s.headers);
  const root = useStore(store, (s) => s.root);
  const copyPgn = useStore(store, (s) => s.copyPgn);
  // A repertoire in Read: its colour (the board orientation) and its position are not edited.
  const reading = useStore(store, (s) => s.editMode === "read");
  const drilling = useStore(store, (s) => s.practicePath !== null);

  const keyMap = useAtomValue(keyMapAtom);
  const layoutList = useAtomValue(boardLayoutListAtom);
  const [currentTab, setCurrentTab] = useOwnerTab();
  const layoutKind = useAnalysisTabLayoutKind(currentTab);
  const liveLayout = useAtomValue(boardLayoutFamily(layoutKind));
  const engines = useAtomValue(enginesAtom);
  const activeLayoutId = useMemo(
    () => findActiveLayoutId(liveLayout, layoutList, engines),
    [liveLayout, layoutList, engines],
  );
  const layoutShortcuts = [
    keyMap.APPLY_LAYOUT_1.keys,
    keyMap.APPLY_LAYOUT_2.keys,
    keyMap.APPLY_LAYOUT_3.keys,
  ];
  const playFromHere = usePlayFromHere();
  const { newAnalysis, pasteGame } = useTabCommands();
  const isAnalysis = currentTab?.type === "analysis";
  // A paste waits for a running game to end (see `isGameInProgress`).
  const pasteBlocked = useGameInProgress(currentTab);
  const snapshotInFlightRef = useRef(false);

  const toggleOrientation = useToggleOrientation();

  function playFromHereOrAnalyze() {
    if (isAnalysis) {
      // The game as the board shows it, moves played in Read beside a repertoire included.
      const shown = shownTree(store.getState());
      playFromHere(shown.root, headers.orientation, shown.position);
      return;
    }
    setCurrentTab((tab) => ({
      ...tab,
      type: "analysis",
    }));
  }

  const takeSnapshot = async () => {
    if (snapshotInFlightRef.current) return;
    const snapshotTarget = boardRef.current?.querySelector<HTMLElement>(".cg-wrap") ?? null;
    if (!snapshotTarget) return;

    snapshotInFlightRef.current = true;
    try {
      const blob = await domtoimage.toBlob(snapshotTarget);
      if (blob == null) return;

      const arrayBuffer = await blob.arrayBuffer();
      await tauri.saveBoardSnapshot(Array.from(new Uint8Array(arrayBuffer)));
    } catch (error) {
      notifyUnlessCancelled(t("Common.Error"), error);
    } finally {
      snapshotInFlightRef.current = false;
    }
  };

  // A practice drill plays on this board: in the position editor, dragging the answer would replace
  // the whole repertoire. `BoardAnalysis` closes an open editor when a drill starts.
  const canEdit = (!disableVariations || Boolean(allowEditing)) && !drilling;
  const showSave = Boolean(saveFile && dirty && (!autoSaveActive || autoSaveFailed));
  const showAutoSaveStatus = autoSaveActive && !autoSaveFailed;
  const showLayouts =
    currentTab?.type === "analysis" && Boolean(onApplyLayout && onSaveLayoutAs && onManageLayouts);

  useHotkeys(keyMap.EDIT_POSITION.keys, () => toggleEditingMode(), {
    ...backgroundHotkeyOptions,
    enabled: canEdit && !reading,
    preventDefault: true,
  });
  useHotkeys(
    keyMap.TAKE_SNAPSHOT.keys,
    () => {
      void takeSnapshot();
    },
    {
      ...backgroundHotkeyOptions,
      preventDefault: true,
    },
  );
  useHotkeys(keyMap.SAVE_TO_DATABASE.keys, () => saveTo?.(), {
    ...backgroundHotkeyOptions,
    enabled: Boolean(saveTo),
    preventDefault: true,
  });

  useBoardClipboardShortcuts({
    copyKeys: keyMap.COPY_PGN.keys,
    pasteKeys: keyMap.PASTE_GAME.keys,
    onCopy: () => void copyPgn(),
    onPaste: pasteGame,
    pasteEnabled: !pasteBlocked,
  });

  const saveStatusLabel = t(dirty ? "Board.SaveStatus.Saving" : "Board.SaveStatus.Saved");

  return (
    <Group gap={4} wrap="nowrap" miw={0} data-no-drag="true">
      {canTakeBack && onTakeBack && (
        <IconAction
          label={t("Board.Action.TakeBack", { defaultValue: "Take back" })}
          size="sm"
          variant="subtle"
          onClick={() => onTakeBack()}
          pending={takeBackPending}
        >
          <Undo2 size="1rem" />
        </IconAction>
      )}
      <IconAction
        label={t(isAnalysis ? "Board.Action.PlayFromHere" : "Board.Action.AnalyzeGame")}
        size="sm"
        variant="subtle"
        onClick={playFromHereOrAnalyze}
      >
        {isAnalysis ? <Target size="1rem" /> : <ScanSearch size="1rem" />}
      </IconAction>
      <IconAction
        label={
          reading
            ? t("Repertoire.Mode.SwitchToEdit")
            : t("Board.Action.FlipBoard", {
                key: formatKeymap(keyMap.SWAP_ORIENTATION.keys),
              })
        }
        size="sm"
        variant="subtle"
        disabled={reading}
        onClick={() => toggleOrientation()}
      >
        <ArrowUpDown size="1rem" />
      </IconAction>
      {showSave && saveFile ? (
        <IconAction
          label={t("Board.Action.SavePGN", { key: formatKeymap(keyMap.SAVE_FILE.keys) })}
          size="sm"
          variant="default"
          onClick={() => saveFile()}
        >
          <Save size="1rem" />
        </IconAction>
      ) : (
        showAutoSaveStatus && (
          // Icon only, in a box the size of the buttons beside it, so switching between Saving and
          // Saved never moves them. Tooltip and live region carry the words.
          <Tooltip label={saveStatusLabel}>
            <Center
              w={SAVE_STATUS_SIZE}
              h={SAVE_STATUS_SIZE}
              c="dimmed"
              role="status"
              aria-live="polite"
              style={{ flexShrink: 0 }}
            >
              {dirty ? (
                <Loader size="0.875rem" color="dimmed" aria-hidden="true" />
              ) : (
                <Check size="1rem" aria-hidden="true" />
              )}
              {/* Screen-reader-only by design: the crop marker tells the e2e clipping check that
                  this zero-area clip is intended (assertNothingClipped, e2e/fixtures.ts). */}
              <VisuallyHidden data-deliberate-crop>{saveStatusLabel}</VisuallyHidden>
            </Center>
          </Tooltip>
        )
      )}
      <Menu position="bottom-end" shadow="md" withinPortal>
        <Menu.Target>
          <IconAction label={t("Board.Action.More")} size="sm" variant="subtle" data-no-drag="true">
            <Ellipsis size="1rem" />
          </IconAction>
        </Menu.Target>
        <Menu.Dropdown>
          {isAnalysis && (
            <>
              <Menu.Item
                leftSection={<SquarePlus size="0.875rem" />}
                rightSection={
                  <Text size="xs" c="dimmed">
                    {formatKeymap(keyMap.NEW_ANALYSIS.keys)}
                  </Text>
                }
                onClick={newAnalysis}
              >
                {t("Board.Action.NewAnalysis")}
              </Menu.Item>
            </>
          )}
          <Menu.Item
            leftSection={<Copy size="0.875rem" />}
            rightSection={
              <Text size="xs" c="dimmed">
                {formatKeymap(keyMap.COPY_PGN.keys)}
              </Text>
            }
            onClick={() => void copyPgn()}
          >
            {t("Board.Action.CopyPgn")}
          </Menu.Item>
          <Menu.Item
            leftSection={<ClipboardPaste size="0.875rem" />}
            rightSection={
              <Text size="xs" c="dimmed">
                {formatKeymap(keyMap.PASTE_GAME.keys)}
              </Text>
            }
            disabled={pasteBlocked}
            onClick={pasteGame}
          >
            {t("Board.Action.PasteGame")}
          </Menu.Item>
          <Menu.Divider />
          {saveTo && (
            <Menu.Item
              leftSection={<Database size="0.875rem" />}
              rightSection={
                <Text size="xs" c="dimmed">
                  {formatKeymap(keyMap.SAVE_TO_DATABASE.keys)}
                </Text>
              }
              onClick={saveTo}
            >
              {t("Board.Database.Save")}
            </Menu.Item>
          )}
          {isAnalysis && onPrint && (
            <Menu.Item
              leftSection={<Printer size="0.875rem" />}
              rightSection={
                <Text size="xs" c="dimmed">
                  {formatKeymap(keyMap.PRINT_GAME.keys)}
                </Text>
              }
              onClick={onPrint}
            >
              {t("Print.MenuItem")}
            </Menu.Item>
          )}
          {isAnalysis && onAddLines && (
            <Menu.Item
              leftSection={<ListPlus size="0.875rem" />}
              disabled={root.children.length === 0}
              onClick={onAddLines}
            >
              {t("Repertoire.AddLines.Action")}
            </Menu.Item>
          )}
          {isAnalysis && onSavePositionToNotebook && (
            <Menu.Item
              leftSection={<NotebookPen size="0.875rem" />}
              onClick={onSavePositionToNotebook}
            >
              {t("Board.Action.SavePositionToNotebook")}
            </Menu.Item>
          )}
          {isAnalysis && onOpenGameNote && (
            <Menu.Item
              leftSection={<FileText size="0.875rem" />}
              disabled={root.children.length === 0}
              onClick={onOpenGameNote}
            >
              {t("Board.Action.GameNote")}
            </Menu.Item>
          )}
          <Menu.Item
            leftSection={<Camera size="0.875rem" />}
            rightSection={
              <Text size="xs" c="dimmed">
                {formatKeymap(keyMap.TAKE_SNAPSHOT.keys)}
              </Text>
            }
            onClick={() => void takeSnapshot()}
          >
            {t("Board.Action.TakeSnapshot")}
          </Menu.Item>
          {canEdit && (
            <MenuCheckboxItem
              checked={editingMode}
              leftSection={editingMode ? <PencilOff size="0.875rem" /> : <Pencil size="0.875rem" />}
              rightSection={
                <Group gap={6} wrap="nowrap">
                  {editingMode && <Check size="0.875rem" />}
                  <Text size="xs" c="dimmed">
                    {formatKeymap(keyMap.EDIT_POSITION.keys)}
                  </Text>
                </Group>
              }
              disabled={reading}
              data-tooltip={reading ? t("Repertoire.Mode.SwitchToEdit") : undefined}
              aria-description={reading ? t("Repertoire.Mode.SwitchToEdit") : undefined}
              onClick={() => toggleEditingMode()}
            >
              {t("Board.Action.EditPosition")}
            </MenuCheckboxItem>
          )}
          {showLayouts && onApplyLayout && onSaveLayoutAs && onManageLayouts && (
            <>
              <Menu.Divider />
              <Menu.Label fw={600}>{t("Board.Layout.Section")}</Menu.Label>
              {layoutList.map((entry, index) => {
                const isPreset = entry.kind === "preset";
                const id = isPreset ? entry.preset.id : entry.saved.id;
                const label = isPreset ? t(entry.preset.nameKey) : entry.saved.name;
                const active = id === activeLayoutId;
                const shortcut = layoutShortcuts[index];
                return (
                  <Menu.Item
                    key={id}
                    // Mantine fixes the role to "menuitem", so the layout in use is marked as current.
                    aria-current={active ? "true" : undefined}
                    leftSection={
                      isPreset ? <LayoutTemplate size="0.875rem" /> : <Bookmark size="0.875rem" />
                    }
                    rightSection={
                      active || shortcut ? (
                        <Group gap={6} wrap="nowrap">
                          {active && <Check size="0.875rem" />}
                          {shortcut && (
                            <Text size="xs" c="dimmed">
                              {formatKeymap(shortcut)}
                            </Text>
                          )}
                        </Group>
                      ) : undefined
                    }
                    onClick={() => onApplyLayout(id)}
                  >
                    {label}
                  </Menu.Item>
                );
              })}
              <Menu.Divider />
              <Menu.Item leftSection={<BookmarkPlus size="0.875rem" />} onClick={onSaveLayoutAs}>
                {t("Board.Layout.SaveAs")}
              </Menu.Item>
              <Menu.Item leftSection={<LayoutGrid size="0.875rem" />} onClick={onManageLayouts}>
                {t("Board.Layout.Manage")}
              </Menu.Item>
              {onShowTabs && (
                <Menu.Item leftSection={<PanelTop size="0.875rem" />} onClick={onShowTabs}>
                  {t("Board.Arrange.ShowTabs")}
                </Menu.Item>
              )}
            </>
          )}
        </Menu.Dropdown>
      </Menu>
    </Group>
  );
}

export default memo(BoardControls);
