import { Tooltip } from "@mantine/core";
import {
  type KeyboardEventHandler,
  type MouseEventHandler,
  useEffect,
  useRef,
  useState,
} from "react";
import type { DraggableProvidedDragHandleProps } from "@hello-pangea/dnd";
import {
  AnalysisIcon,
  PuzzlesIcon,
  CoordinatesIcon,
  EndgamesIcon,
  TrainingSessionIcon,
  GameIcon,
  DatabaseIcon,
} from "@/components/common/iconCatalog";
import { getTabFile, tabLabelWithFile, type Tab } from "@/utils/tabs";
import classes from "./BoardTab.module.css";
import { FileIcon } from "../files/FileIcon";
import { useTranslation } from "react-i18next";
import cx from "clsx";
import { boardTabId, boardTabPanelId } from "./boardTabDom";
import { ClosableTab, closableTabMainClass } from "./ClosableTab";

export function BoardTab({
  tab,
  onSelect,
  selected,
  tabStop,
  panelMounted,
  overflowing,
  openedInBackground = false,
  dragHandleProps,
  onContextMenu,
  onKeyDown,
  onClose,
}: {
  tab: Tab;
  onSelect: (v: string) => void;
  selected: boolean;
  tabStop: boolean;
  panelMounted: boolean;
  overflowing: boolean;
  /** Lights the tab up, because it was just opened behind the shown one. */
  openedInBackground?: boolean;
  dragHandleProps: DraggableProvidedDragHandleProps | null | undefined;
  onContextMenu: MouseEventHandler<HTMLButtonElement>;
  onKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
  onClose: (tabId: string) => void;
}) {
  const { t } = useTranslation();
  const { role: _dragRole, tabIndex: _dragTabIndex, ...tabDragHandleProps } = dragHandleProps ?? {};
  const labelRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  const name = t(tab.name, { defaultValue: tab.name });
  const file = getTabFile(tab);
  const tooltip = tabLabelWithFile(tab, name);

  // Non-file tabs show the full-name tooltip only while the ellipsis cuts the label.
  useEffect(() => {
    const label = labelRef.current;
    if (!label) return;
    const measure = () => setTruncated(label.scrollWidth > label.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(label);
    return () => observer.disconnect();
  }, [name]);

  return (
    <ClosableTab
      className={cx(classes.tabItem, openedInBackground && classes.openedInBackground)}
      data-opened-in-background={openedInBackground || undefined}
      selected={selected}
      overflowing={overflowing}
      closeLabel={t("Tab.CloseNamed", { name })}
      inTabList
      onClose={() => onClose(tab.value)}
      role="presentation"
    >
      <Tooltip
        label={tooltip}
        disabled={!file && !truncated}
        openDelay={400}
        position="bottom"
        withinPortal
      >
        <button
          type="button"
          {...tabDragHandleProps}
          role="tab"
          id={boardTabId(tab.value)}
          data-tab-id={tab.value}
          className={closableTabMainClass}
          aria-selected={selected}
          aria-controls={panelMounted ? boardTabPanelId(tab.value) : undefined}
          tabIndex={tabStop ? 0 : -1}
          onClick={(event) => {
            // The drag sensor prevents the mousedown default, which would otherwise focus the
            // tab; focus it here so the arrow keys continue from the clicked tab.
            event.currentTarget.focus();
            onSelect(tab.value);
          }}
          onContextMenu={onContextMenu}
          onKeyDown={onKeyDown}
        >
          <BoardTabIcon tab={tab} />
          <span ref={labelRef} className={classes.tabLabel}>
            {name}
          </span>
        </button>
      </Tooltip>
    </ClosableTab>
  );
}

export function BoardTabIcon({ tab }: { tab: Tab }) {
  if (tab.type === "puzzles") {
    return <PuzzlesIcon size="0.875rem" />;
  }
  if (tab.type === "endgames") {
    return <EndgamesIcon size="0.875rem" />;
  }
  if (tab.type === "coordinates") {
    return <CoordinatesIcon size="0.875rem" />;
  }
  if (tab.type === "training") {
    return <TrainingSessionIcon size="0.875rem" />;
  }
  if (tab.type === "play") {
    return <GameIcon size="0.875rem" />;
  }
  if (tab.gameOrigin.kind === "database" || tab.gameOrigin.kind === "databaseDraft") {
    return <DatabaseIcon size="0.875rem" />;
  }
  if (
    tab.gameOrigin.kind === "file" ||
    tab.gameOrigin.kind === "fileDraft" ||
    tab.gameOrigin.kind === "repertoireTree"
  ) {
    return <FileIcon type={tab.gameOrigin.file.metadata.type} size="0.875rem" />;
  }
  if (tab.type === "analysis") {
    return <AnalysisIcon size="0.875rem" />;
  }
  return null;
}
