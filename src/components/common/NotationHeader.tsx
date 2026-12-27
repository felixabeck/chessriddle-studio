import { useTabAtom } from "@/state/tabScope";
import { Group, Menu, SegmentedControl, Stack, Text, UnstyledButton, Button } from "@mantine/core";
import {
  BadgeAlert,
  Check,
  Split,
  MessageSquare,
  MessageSquareText,
  Eye,
  EyeOff,
  Grid2x2,
  SlidersHorizontal,
  TableProperties,
  Timer,
  Gauge,
  Crosshair,
  ChevronsDownUp,
  ChevronsUpDown,
} from "lucide-react";
import { useAtom } from "jotai";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import IconAction from "@/components/common/IconAction";
import { EngineIcon, NotationIcon } from "@/components/common/iconCatalog";
import PanelHeader from "@/components/boards/PanelHeader";
import {
  invisibleFamily,
  showCommentsFamily,
  showDiagramsFamily,
  showVariationsFamily,
  tableViewAtom,
  showClockTimesAtom,
  showEngineLinesAtom,
  showEngineMarksAtom,
  showEvaluationsAtom,
  readCurrentCommentOnlyAtom,
} from "@/state/atoms";
import type { TreeNode } from "@/utils/treeReducer";
import { movePathKey } from "./notationRows";
import { MenuCheckboxItem } from "./MenuCheckboxItem";
import styles from "./GameNotation.module.css";
import OpeningName from "./OpeningName";
import { type NamedPathPart, useFocusLabel } from "@/components/boards/useNotationFocus";

export type PreparationHeaderState = {
  opponentName: string;
  showAllLines: boolean;
  onShowAllLinesChange: (showAllLines: boolean) => void;
};

export type FocusHeaderState = {
  root: TreeNode;
  path: number[];
  onShowWhole: () => void;
};

export type NotationArrangeProps = {
  onDragStart: (event: ReactPointerEvent<HTMLElement>) => void;
  onSuppressClick: (event: ReactMouseEvent) => void;
  onStartPlacing: () => void;
};

/** The way to the current move: the user's own names, or the side lines entered. */
export type NotationWay = {
  /** What the parts are, for assistive technology. */
  label: string;
  /** Outermost first; a part with the current move's path is the current move. */
  parts: readonly NamedPathPart[];
  onGoTo: (path: number[]) => void;
};

/** What the header's fold button does. */
export type FoldAllAction = "collapseHeadings" | "collapseLines" | "expandLines";

export function NotationHeader({
  preparation,
  focus,
  foldAll,
  way,
  currentPathKey,
  showReadLine,
  arrange,
  headerActions,
}: {
  preparation: PreparationHeaderState | null;
  focus: FocusHeaderState | null;
  /** Folds every heading, or folds or opens every side line; null where there is nothing to fold. */
  foldAll: { action: FoldAllAction; run: () => void } | null;
  /** The way to the current move, shown in the opening row; null where there is none to show. */
  way: NotationWay | null;
  /** The key of the current move's path (`movePathKey`): the part with it is the current move. */
  currentPathKey: string;
  /** A repertoire in Read shows its line: the View menu offers "Only the current move's comment". */
  showReadLine: boolean;
  arrange?: NotationArrangeProps;
  headerActions?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [invisible, setInvisible] = useAtom(useTabAtom(invisibleFamily));
  const [showComments, setShowComments] = useAtom(useTabAtom(showCommentsFamily));
  const [readCurrentCommentOnly, setReadCurrentCommentOnly] = useAtom(readCurrentCommentOnlyAtom);
  const [showVariations, setShowVariations] = useAtom(useTabAtom(showVariationsFamily));
  const [showDiagrams, setShowDiagrams] = useAtom(useTabAtom(showDiagramsFamily));
  const [tableView, setTableView] = useAtom(tableViewAtom);
  const [showClockTimes, setShowClockTimes] = useAtom(showClockTimesAtom);
  const [showEvaluations, setShowEvaluations] = useAtom(showEvaluationsAtom);
  const [showEngineMarks, setShowEngineMarks] = useAtom(showEngineMarksAtom);
  const [showEngineLines, setShowEngineLines] = useAtom(showEngineLinesAtom);

  return (
    <Stack gap={0}>
      <PanelHeader
        area="bottomRight"
        title={t("Board.Area.Notation")}
        icon={<NotationIcon size="1rem" />}
        arrangeable={Boolean(arrange)}
        onDragStart={arrange?.onDragStart}
        onSuppressClick={arrange?.onSuppressClick}
        onStartPlacing={arrange?.onStartPlacing}
        actions={
          <>
            {foldAll && (
              <IconAction
                label={
                  foldAll.action === "collapseHeadings"
                    ? t("Notation.CollapseAll")
                    : foldAll.action === "collapseLines"
                      ? t("Notation.CollapseLines")
                      : t("Notation.ExpandLines")
                }
                size="sm"
                variant="subtle"
                data-no-drag="true"
                data-notation-fold-all={foldAll.action}
                onClick={foldAll.run}
              >
                {foldAll.action === "expandLines" ? (
                  <ChevronsUpDown size="0.875rem" />
                ) : (
                  <ChevronsDownUp size="0.875rem" />
                )}
              </IconAction>
            )}
            <IconAction
              label={invisible ? t("Notation.ShowMoves") : t("Notation.HideMoves")}
              size="sm"
              variant="subtle"
              data-no-drag="true"
              onClick={() => setInvisible((value) => !value)}
              pressed={!invisible}
            >
              {invisible ? <EyeOff size="0.875rem" /> : <Eye size="0.875rem" />}
            </IconAction>
            <Menu position="bottom-end" shadow="md" closeOnItemClick={false} withinPortal>
              <Menu.Target>
                <IconAction
                  label={t("Notation.ViewOptions")}
                  size="sm"
                  variant="subtle"
                  data-no-drag="true"
                >
                  <SlidersHorizontal size="0.875rem" />
                </IconAction>
              </Menu.Target>
              <Menu.Dropdown>
                <MenuCheckboxItem
                  checked={tableView}
                  leftSection={<TableProperties size="0.875rem" />}
                  rightSection={tableView ? <Check size="0.875rem" /> : null}
                  onClick={() => setTableView((value) => !value)}
                >
                  {t("Notation.TableView")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showComments}
                  leftSection={<MessageSquare size="0.875rem" />}
                  rightSection={showComments ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowComments((value) => !value)}
                >
                  {t("Notation.ShowComments")}
                </MenuCheckboxItem>
                {showReadLine && (
                  <MenuCheckboxItem
                    checked={readCurrentCommentOnly}
                    disabled={!showComments}
                    data-notation-current-comment-only
                    leftSection={<MessageSquareText size="0.875rem" />}
                    rightSection={readCurrentCommentOnly ? <Check size="0.875rem" /> : null}
                    onClick={() => setReadCurrentCommentOnly((value) => !value)}
                  >
                    {t("Notation.CurrentCommentOnly")}
                  </MenuCheckboxItem>
                )}
                <MenuCheckboxItem
                  checked={showClockTimes}
                  leftSection={<Timer size="0.875rem" />}
                  rightSection={showClockTimes ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowClockTimes((value) => !value)}
                >
                  {t("Notation.ShowClockTimes")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showEvaluations}
                  leftSection={<Gauge size="0.875rem" />}
                  rightSection={showEvaluations ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowEvaluations((value) => !value)}
                >
                  {t("Notation.ShowEvaluations")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showDiagrams}
                  leftSection={<Grid2x2 size="0.875rem" />}
                  rightSection={showDiagrams ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowDiagrams((value) => !value)}
                >
                  {t("Notation.ShowDiagrams")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showVariations}
                  leftSection={<Split size="0.875rem" />}
                  rightSection={showVariations ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowVariations((value) => !value)}
                >
                  {t("Notation.ShowVariations")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showEngineLines}
                  disabled={!showVariations}
                  leftSection={<EngineIcon size="0.875rem" />}
                  rightSection={showEngineLines ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowEngineLines((value) => !value)}
                >
                  {t("Notation.ShowEngineLines")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showEngineMarks}
                  leftSection={<BadgeAlert size="0.875rem" />}
                  rightSection={showEngineMarks ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowEngineMarks((value) => !value)}
                >
                  {t("Notation.ShowEngineMarks")}
                </MenuCheckboxItem>
              </Menu.Dropdown>
            </Menu>
            {headerActions}
          </>
        }
      />
      {way ? (
        <PathRow way={way} currentPathKey={currentPathKey} />
      ) : (
        <div className={styles.openingRow} data-notation-opening-row>
          <OpeningName />
        </div>
      )}
      {focus && <FocusHeader focus={focus} />}
      {preparation && (
        <Group
          justify="space-between"
          align="center"
          gap="xs"
          px="sm"
          py="xs"
          wrap="wrap"
          className={styles.preparationRow}
          data-notation-preparation-header
        >
          <Text size="xs" c="dimmed" className="wrap-anywhere">
            {t("Notation.PreparationFor", {
              defaultValue: "Preparing for {{name}}",
              name: preparation.opponentName,
            })}
          </Text>
          <SegmentedControl
            size="xs"
            aria-label={t("Notation.PreparationLinesFilter", {
              defaultValue: "Preparation lines",
            })}
            value={preparation.showAllLines ? "all" : "relevant"}
            onChange={(value) => preparation.onShowAllLinesChange(value === "all")}
            data={[
              {
                value: "relevant",
                label: t("Notation.PreparationOpponentLines", {
                  defaultValue: "Opponent's lines",
                }),
              },
              {
                value: "all",
                label: t("Notation.PreparationAllLines", {
                  defaultValue: "All lines",
                }),
              },
            ]}
          />
        </Group>
      )}
    </Stack>
  );
}

/**
 * The opening row with the way to the current move, outermost first (the user's own names, or the
 * side lines entered), and
 * the book opening name after them. One line: the book name gives way first, then the outer names;
 * the innermost name gives way last. Every part goes to its position, except the current move's.
 */
function PathRow({ way, currentPathKey }: { way: NotationWay; currentPathKey: string }) {
  const { label, parts, onGoTo } = way;
  return (
    <div
      className={`${styles.openingRow} ${styles.pathRow}`}
      data-notation-opening-row
      data-notation-name-path
      data-tooltip={parts.map((part) => part.name).join(" › ")}
    >
      <nav className={styles.pathParts} aria-label={label}>
        {parts.map((part, index) => (
          <span key={part.path.join(".")} className={styles.pathItem}>
            {index > 0 && (
              <span className={styles.pathSeparator} aria-hidden>
                ›
              </span>
            )}
            {movePathKey(part.path) === currentPathKey ? (
              <span className={styles.pathCurrent} aria-current="location">
                {part.name}
              </span>
            ) : (
              <UnstyledButton
                type="button"
                className={styles.pathLink}
                onClick={() => onGoTo(part.path)}
              >
                {part.name}
              </UnstyledButton>
            )}
          </span>
        ))}
      </nav>
      <span className={styles.pathBookName}>
        <OpeningName reserveLine />
      </span>
    </div>
  );
}

/** The focused part: its name or move line, and the way back to the whole repertoire. */
function FocusHeader({ focus }: { focus: FocusHeaderState }) {
  const { t } = useTranslation();
  const label = useFocusLabel(focus.root, focus.path);
  return (
    <Group
      justify="space-between"
      align="center"
      gap="xs"
      px="sm"
      py="xs"
      wrap="nowrap"
      className={styles.focusRow}
      data-notation-focus-header
    >
      <Group gap={6} wrap="nowrap" miw={0}>
        <Crosshair size="0.875rem" aria-hidden style={{ flexShrink: 0 }} />
        <Text size="xs" className="wrap-anywhere" data-tooltip={label}>
          {t("Notation.Focus.Showing", { position: label })}
        </Text>
      </Group>
      <Button size="compact-xs" variant="subtle" onClick={focus.onShowWhole}>
        {t("Notation.Focus.ShowWhole")}
      </Button>
    </Group>
  );
}
