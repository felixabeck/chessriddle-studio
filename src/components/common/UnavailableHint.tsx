import cx from "clsx";
import type { ReactNode } from "react";
import classes from "./UnavailableHint.module.css";

/**
 * Says why the action inside is off: the reason is the hover hint of an enabled wrapper, because a
 * disabled button gets no pointer events in every webview. Give the button itself the same reason as
 * its `aria-description`. Without a reason the wrapper is inert.
 */
export function UnavailableHint({
  reason,
  className,
  children,
}: {
  reason: string | null;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={cx(classes.hint, className)} data-tooltip={reason ?? undefined}>
      {children}
    </span>
  );
}
