import { X } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import cx from "clsx";
import classes from "./ClosableTab.module.css";
import { preventMiddleMouseAutoscroll, runOnMiddleClick } from "@/utils/openGesture";

/** Class for the tab's main button; it may sit inside a wrapper such as a `Tooltip` in `children`. */
export const closableTabMainClass = classes.main;

/**
 * The one look and close behaviour of every closable tab on the navigation row (workspace tabs and
 * page tabs): the whole tab highlights on hover, × included; the × gets its own stronger pill on
 * hover; the × is dim on an inactive tab and brighter when the tab is hovered or shown.
 */
export function ClosableTab({
  selected,
  overflowing = false,
  closeLabel,
  inTabList = false,
  onClose,
  className,
  children,
  ...rest
}: {
  selected: boolean;
  /** Hides the × of inactive tabs until hover while the strip overflows. */
  overflowing?: boolean;
  closeLabel: string;
  /**
   * For a tab inside a `tablist`: the × is `aria-hidden` and leaves the tab order, so the list
   * holds only tabs; keyboard users close through the tab menu or the close command instead.
   */
  inTabList?: boolean;
  onClose: () => void;
  className?: string;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "children" | "onAuxClick" | "onMouseDown">) {
  return (
    <div
      {...rest}
      className={cx(
        classes.item,
        { [classes.selected]: selected, [classes.overflowing]: overflowing },
        className,
      )}
      onMouseDown={preventMiddleMouseAutoscroll}
      onAuxClick={(event) => {
        runOnMiddleClick(event, onClose);
      }}
    >
      {children}
      <button
        type="button"
        className={classes.close}
        aria-label={closeLabel}
        aria-hidden={inTabList || undefined}
        tabIndex={inTabList ? -1 : undefined}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      >
        <X size="0.875rem" aria-hidden />
      </button>
    </div>
  );
}
