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
  assistantDockWidthAtom,
  clampAssistantDockWidthRem,
  DEFAULT_ASSISTANT_DOCK_WIDTH_REM,
  maxAssistantDockWidthRem,
  MIN_ASSISTANT_DOCK_WIDTH_REM,
} from "@/state/assistantWidth";
import type { AssistantDockMode } from "@/state/coachAvailability";
import { roundRem } from "@/state/remPreference";
import type { AssistantPanelProps } from "./AssistantPanel";
import classes from "./AssistantPanel.module.css";
import type { PersonalCoachPanelProps } from "./PersonalCoachPanel";

const NARROW_OVERLAY_WIDTH_EM = 56;
/** How far one arrow key press moves the dock handle, in rem. */
const KEY_STEP_REM = 1.5;

export type AssistantPanelLoader = () => Promise<{ default: ComponentType<AssistantPanelProps> }>;
export type PersonalCoachPanelLoader = () => Promise<{
  default: ComponentType<PersonalCoachPanelProps>;
}>;

const defaultPanelLoader: AssistantPanelLoader = () => import("./AssistantPanel");
const defaultPersonalCoachLoader: PersonalCoachPanelLoader = () => import("./PersonalCoachPanel");

function DockedAssistantPanel({
  mode,
  onModeChange,
  showModeSwitch,
  onClose,
  onMoveCoach,
  createNewTab,
  openAccounts,
  openEngines,
  openSettings,
  loadPanel,
  loadPersonalCoachPanel,
}: AssistantPanelProps & {
  mode: AssistantDockMode;
  onModeChange?: (next: AssistantDockMode) => void;
  showModeSwitch: boolean;
  onClose: () => void;
  onMoveCoach?: () => void;
  loadPanel: AssistantPanelLoader;
  loadPersonalCoachPanel: PersonalCoachPanelLoader;
}) {
  const { t } = useTranslation();
  const narrow = useScaledMaxWidth(NARROW_OVERLAY_WIDTH_EM);
  const rootFont = useRootFontPx();
  const [storedWidthRem, setStoredWidthRem] = useAtom(assistantDockWidthAtom);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === "undefined" ? 0 : window.innerWidth,
  );
  const dockRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const maxWidthRem = maxAssistantDockWidthRem(viewportWidth, rootFont);
  const normalize = (widthRem: number) =>
    roundRem(clampAssistantDockWidthRem(widthRem, viewportWidth, rootFont));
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
    defaultRem: DEFAULT_ASSISTANT_DOCK_WIDTH_REM,
  });
  const dragWidthRem = resize.dragRem;
  const effectiveWidthRem = clampAssistantDockWidthRem(
    dragWidthRem ?? storedWidthRem,
    viewportWidth,
    rootFont,
  );

  const { cancel: cancelDrag } = resize;
  useEffect(() => {
    if (narrow) cancelDrag();
  }, [narrow, cancelDrag]);

  const isCoach = mode === "coach";
  const panelTitle = isCoach ? t("PersonalCoach.Title") : t("Assistant.Title");
  const closeLabel = isCoach ? t("PersonalCoach.Close") : t("Assistant.Close");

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
      aria-label={panelTitle}
      data-testid="assistant-panel"
      data-mode={mode}
      data-overlay={narrow ? "true" : undefined}
    >
      {!narrow && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("Assistant.Resize")}
          aria-valuemin={MIN_ASSISTANT_DOCK_WIDTH_REM}
          aria-valuemax={roundRem(maxWidthRem)}
          aria-valuenow={roundRem(effectiveWidthRem)}
          tabIndex={0}
          className={classes.handle}
          data-testid="assistant-resize-handle"
          data-dragging={dragWidthRem !== null ? "true" : undefined}
          {...resize.handleProps}
        />
      )}
      <div className={classes.titleBar}>
        {showModeSwitch && onModeChange ? (
          <div
            role="tablist"
            aria-label={t("PersonalCoach.DockModeLabel")}
            className={classes.modeSwitch}
            data-testid="dock-mode-switch"
          >
            <button
              type="button"
              role="tab"
              aria-selected={isCoach}
              className={cx(classes.modeOption, isCoach && classes.modeOptionActive)}
              onClick={() => onModeChange("coach")}
            >
              {t("PersonalCoach.Title")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!isCoach}
              className={cx(classes.modeOption, !isCoach && classes.modeOptionActive)}
              onClick={() => onModeChange("assistant")}
            >
              {t("Assistant.Title")}
            </button>
          </div>
        ) : (
          <h2 className={classes.title}>{panelTitle}</h2>
        )}
        <div className={classes.titleActions}>
          {isCoach && onMoveCoach && (
            <IconAction label={t("Board.SecondWindow.Move")} variant="subtle" onClick={onMoveCoach}>
              <SquareArrowOutUpRight size="1rem" />
            </IconAction>
          )}
          <IconAction label={closeLabel} variant="subtle" onClick={onClose}>
            <X size="1rem" />
          </IconAction>
        </div>
      </div>
      <div className={classes.body}>
        {isCoach ? (
          <RetryableLazyPanel
            key="coach"
            load={loadPersonalCoachPanel}
            panelProps={{ openSettings }}
            operation="personal-coach-panel-load"
            logLabel="Personal Coach panel failed to load"
            className={classes.fallback}
            loadFailedText={t("PersonalCoach.LoadFailed")}
            retryLabel={t("Common.Retry")}
          />
        ) : (
          <RetryableLazyPanel
            key="assistant"
            load={loadPanel}
            panelProps={{ createNewTab, openAccounts, openEngines, openSettings }}
            operation="assistant-panel-load"
            logLabel="Assistant panel failed to load"
            className={classes.fallback}
            loadFailedText={t("Assistant.LoadFailed")}
            retryLabel={t("Common.Retry")}
          />
        )}
      </div>
    </aside>
  );
}

/**
 * Lazily loads and docks the Assistant or personal Coach panel at the right edge of the window.
 * Below a minimum window width it covers the content area with a close control.
 * A load failure renders an in-place retry message without taking the application shell down.
 */
export function AssistantPanelHost({
  opened,
  mode = "assistant",
  onModeChange,
  showModeSwitch = false,
  onClose,
  onMoveCoach,
  createNewTab,
  openAccounts,
  openEngines,
  openSettings,
  loadPanel = defaultPanelLoader,
  loadPersonalCoachPanel = defaultPersonalCoachLoader,
}: AssistantPanelProps & {
  opened: boolean;
  mode?: AssistantDockMode;
  onModeChange?: (next: AssistantDockMode) => void;
  showModeSwitch?: boolean;
  onClose: () => void;
  /** Moves the Coach to the second window. */
  onMoveCoach?: () => void;
  loadPanel?: AssistantPanelLoader;
  loadPersonalCoachPanel?: PersonalCoachPanelLoader;
}) {
  if (!opened) return null;
  return (
    <DockedAssistantPanel
      mode={mode}
      onModeChange={onModeChange}
      showModeSwitch={showModeSwitch}
      onClose={onClose}
      onMoveCoach={onMoveCoach}
      createNewTab={createNewTab}
      openAccounts={openAccounts}
      openEngines={openEngines}
      openSettings={openSettings}
      loadPanel={loadPanel}
      loadPersonalCoachPanel={loadPersonalCoachPanel}
    />
  );
}
