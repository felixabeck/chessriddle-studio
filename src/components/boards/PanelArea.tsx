import { Paper } from "@mantine/core";
import { SquareArrowOutUpRight, X } from "lucide-react";
import {
  createContext,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useMemo,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { PanelAreaId } from "@/state/boardArrangement";
import IconAction from "../common/IconAction";
import classes from "./PanelArea.module.css";
import PanelHeader from "./PanelHeader";

export interface PanelAreaChrome {
  slot: HTMLElement | null;
}

/**
 * Non-null inside a detached `PanelArea` tile (with `slot` populated once the header's mount node
 * commits), `null` when a panel renders inside the tab strip.
 */
export const PanelAreaChromeContext = createContext<PanelAreaChrome | null>(null);

interface PanelAreaProps {
  panel: PanelAreaId;
  title: string;
  icon: ReactNode;
  /** Whether the panel is in the second window, which has no arranging of its own. */
  inWindow?: boolean;
  onReturn: () => void;
  onMoveToWindow?: () => void;
  onDragStart: (event: ReactPointerEvent<HTMLElement>) => void;
  onSuppressClick: (event: ReactMouseEvent) => void;
  onStartPlacing: () => void;
  children: ReactNode;
}

/**
 * A panel shown as its own tile: on the analysis board with a grip, a button to move it to the
 * second window and one to return it to the tab strip, in the second window with one to return it
 * to the main window.
 */
export default function PanelArea({
  panel,
  title,
  icon,
  inWindow = false,
  onReturn,
  onMoveToWindow,
  onDragStart,
  onSuppressClick,
  onStartPlacing,
  children,
}: PanelAreaProps) {
  const { t } = useTranslation();
  const [chromeSlot, setChromeSlot] = useState<HTMLElement | null>(null);
  const chromeContext = useMemo<PanelAreaChrome>(() => ({ slot: chromeSlot }), [chromeSlot]);

  return (
    <Paper withBorder className={classes.area} data-panel-area={panel}>
      <PanelHeader
        area={panel}
        title={title}
        icon={icon}
        arrangeable={!inWindow}
        onDragStart={onDragStart}
        onSuppressClick={onSuppressClick}
        onStartPlacing={onStartPlacing}
        actions={
          <>
            <span ref={setChromeSlot} className={classes.chromeSlot} />
            {onMoveToWindow && !inWindow && (
              <IconAction
                label={t("Board.SecondWindow.Move")}
                size="sm"
                variant="subtle"
                data-no-drag="true"
                onClick={onMoveToWindow}
              >
                <SquareArrowOutUpRight size="0.875rem" />
              </IconAction>
            )}
            <IconAction
              label={inWindow ? t("Board.SecondWindow.Return") : t("Board.Area.ReturnToTabs")}
              size="sm"
              variant="subtle"
              data-no-drag="true"
              onClick={onReturn}
            >
              <X size="0.875rem" />
            </IconAction>
          </>
        }
      />
      <PanelAreaChromeContext.Provider value={chromeContext}>
        <div className={classes.body}>{children}</div>
      </PanelAreaChromeContext.Provider>
    </Paper>
  );
}
