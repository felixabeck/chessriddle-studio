import { Tabs } from "@mantine/core";
import type { LucideIcon } from "lucide-react";
import type { PointerEvent, MouseEvent } from "react";
import { FitRuler, RulerText } from "@/components/common/FitRuler";
import paneClasses from "@/components/common/PaneTabs.module.css";
import { useMeasuredElementSize } from "@/hooks/useMeasuredElementSize";
import tabsClasses from "@/styles/Tabs.module.css";
import classes from "./BoardTabList.module.css";

export interface BoardTab {
  value: string;
  title: string;
  Icon: LucideIcon;
  /** The panel area the tab stands for while the board's areas can be arranged. */
  panelId?: string;
  /** Present while the tab can be dragged out of the strip. */
  drag?: {
    onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    onClickCapture: (event: MouseEvent<HTMLElement>) => void;
  };
}

/**
 * The tabs beside the board, on one line: where they do not fit, they first move closer together,
 * then only the active tab keeps its text and the others show their icon with the name as a hover
 * hint. They wrap only where not even that fits.
 */
export function BoardTabList({
  tabs,
  activeTab,
}: {
  tabs: readonly BoardTab[];
  activeTab: string;
}) {
  const room = useMeasuredElementSize();
  const roomyRuler = useMeasuredElementSize();
  const tightRuler = useMeasuredElementSize();
  const tight = roomyRuler.width > room.width;
  const iconsOnly = tightRuler.width > room.width;

  const ruler = (tightly: boolean) => (
    <div
      className={`${tabsClasses.list} ${paneClasses.list} ${classes.list} ${classes.ruler}`}
      data-tight={tightly || undefined}
    >
      {tabs.map(({ value, title, Icon }) => (
        <span key={value} className={`${tabsClasses.tab} ${classes.tab}`}>
          <Icon size="1rem" />
          <RulerText>{title}</RulerText>
        </span>
      ))}
    </div>
  );

  return (
    <div ref={room.ref} className={classes.room}>
      <Tabs.List grow className={classes.list} data-tight={tight || undefined}>
        {tabs.map(({ value, title, Icon, panelId, drag }) => {
          const iconOnly = iconsOnly && value !== activeTab;
          return (
            <Tabs.Tab
              key={value}
              value={value}
              leftSection={<Icon size="1rem" />}
              className={drag ? `${classes.tab} ${classes.draggable}` : classes.tab}
              classNames={{ tabSection: classes.section }}
              aria-label={iconOnly ? title : undefined}
              data-tooltip={iconOnly ? title : undefined}
              data-panel-tab={panelId}
              data-draggable-tab={drag ? "true" : undefined}
              onPointerDown={drag?.onPointerDown}
              onClickCapture={drag?.onClickCapture}
            >
              {iconOnly ? null : title}
            </Tabs.Tab>
          );
        })}
      </Tabs.List>
      <FitRuler ref={roomyRuler.ref}>{ruler(false)}</FitRuler>
      <FitRuler ref={tightRuler.ref}>{ruler(true)}</FitRuler>
    </div>
  );
}
