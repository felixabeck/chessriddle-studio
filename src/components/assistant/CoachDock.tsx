import cx from "clsx";
import { useAtom } from "jotai";
import { SquareArrowOutUpRight, X } from "lucide-react";
import { type ComponentType, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import { RetryableLazyPanel } from "@/components/common/PanelErrorBoundary";
import { useDragResize } from "@/hooks/useDragResize";
import { useRootFontPx } from "@/hooks/useRootFontPx";
import { useScaledMaxWidth } from "@/hooks/useScaledMaxWidth";
import {
  coachDockWidthAtom,
  clampCoachDockWidthRem,
  DEFAULT_COACH_DOCK_WIDTH_REM,
  maxCoachDockWidthRem,
  MIN_COACH_DOCK_WIDTH_REM,
} from "@/state/coachDockWidth";
import { roundRem } from "@/state/remPreference";
import classes from "./CoachDock.module.css";
import type { PersonalCoachPanelProps } from "./PersonalCoachPanel";

const NARROW_OVERLAY_WIDTH_EM = 56;
/** How far one arrow key press moves the dock handle, in rem. */
const KEY_STEP_REM = 1.5;

export type PersonalCoachPanelLoader = () => Promise<{
  default: ComponentType<PersonalCoachPanelProps>;
}>;

const defaultPanelLoader: PersonalCoachPanelLoader = () => import("./PersonalCoachPanel");

export type CoachDockProps = {
  onClose: () => void;
  /** Moves the Coach to the second window. */
  onMoveCoach?: () => void;
  openSettings: PersonalCoachPanelProps["openSettings"];
  loadPanel?: PersonalCoachPanelLoader;
};

function DockedCoach({
  onClose,
  onMoveCoach,
  openSettings,
  loadPanel = defaultPanelLoader,
}: CoachDockProps) {
  const { t } = useTranslation();
  const narrow = useScaledMaxWidth(NARROW_OVERLAY_WIDTH_EM);
  const rootFont = useRootFontPx();
  const [storedWidthRem, setStoredWidthRem] = useAtom(coachDockWidthAtom);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === "undefined" ? 0 : window.innerWidth,
  );
  const dockRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const maxWidthRem = maxCoachDockWidthRem(viewportWidth, rootFont);
  const normalize = (widthRem: number) =>
    roundRem(clampCoachDockWidthRem(widthRem, viewportWidth, rootFont));
  const resize = useDragResize({
    measuredSizePx: () => {
      const measured = dockRef.current?.getBoundingClientRect().width ?? 0;
      return measured > 0 ? measured : effectiveWidthRem * rootFont;
    },
    rootFont,
    normalize,
    growDirection: -1,
    keyStepRem: KEY_STEP_REM,
    setStoredRem: setStoredWidthRem,
    defaultRem: DEFAULT_COACH_DOCK_WIDTH_REM,
  });
  const dragWidthRem = resize.dragRem;
  const effectiveWidthRem = clampCoachDockWidthRem(
    dragWidthRem ?? storedWidthRem,
    viewportWidth,
    rootFont,
  );

  const { cancel: cancelDrag } = resize;
  useEffect(() => {
    if (narrow) cancelDrag();
  }, [narrow, cancelDrag]);

  return (
    <aside
      ref={dockRef}
      className={cx(classes.dock, narrow && classes.overlay)}
      style={
        narrow
          ? undefined
          : {
              width: `${effectiveWidthRem}rem`,
              flexBasis: `${effectiveWidthRem}rem`,
            }
      }
      aria-label={t("PersonalCoach.Title")}
      data-testid="coach-dock"
      data-overlay={narrow ? "true" : undefined}
    >
      {!narrow && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("PersonalCoach.Resize")}
          aria-valuemin={MIN_COACH_DOCK_WIDTH_REM}
          aria-valuemax={roundRem(maxWidthRem)}
          aria-valuenow={roundRem(effectiveWidthRem)}
          tabIndex={0}
          className={classes.handle}
          data-testid="coach-dock-resize-handle"
          data-dragging={dragWidthRem !== null ? "true" : undefined}
          {...resize.handleProps}
        />
      )}
      <div className={classes.titleBar}>
        <h2 className={classes.title}>{t("PersonalCoach.Title")}</h2>
        <div className={classes.titleActions}>
          {onMoveCoach && (
            <IconAction label={t("Board.SecondWindow.Move")} variant="subtle" onClick={onMoveCoach}>
              <SquareArrowOutUpRight size="1rem" />
            </IconAction>
          )}
          <IconAction label={t("PersonalCoach.Close")} variant="subtle" onClick={onClose}>
            <X size="1rem" />
          </IconAction>
        </div>
      </div>
      <div className={classes.body}>
        <RetryableLazyPanel
          load={loadPanel}
          panelProps={{
            openSettings,
            // Covering the content area, the dock would hide the page a click in it opened.
            onPageOpened: narrow ? onClose : undefined,
          }}
          operation="personal-coach-panel-load"
          logLabel="Personal Coach panel failed to load"
          className={classes.fallback}
          loadFailedText={t("PersonalCoach.LoadFailed")}
          retryLabel={t("Common.Retry")}
        />
      </div>
    </aside>
  );
}

/**
 * Lazily loads the Coach and docks it at the right edge of the window. Below a minimum window width
 * it covers the content area with a close control. A load failure renders an in-place retry message
 * without taking the application shell down.
 */
export function CoachDock({ opened, ...props }: CoachDockProps & { opened: boolean }) {
  return opened ? <DockedCoach {...props} /> : null;
}
