import { Tooltip } from "@mantine/core";
import type { ReactElement } from "react";
import { VIEWPORT_CLAMPED_TOOLTIP_PROPS } from "@/components/common/ExplanationTooltip";

/**
 * A text button or label with a hover explanation of what it does or means. A disabled button
 * swallows pointer events, so it is wrapped in a span to keep the explanation
 * reachable, the same way `@/components/common/IconAction` does.
 */
export default function ExplainedAction({
  explanation,
  disabled = false,
  fullWidth = false,
  children,
}: {
  explanation: string;
  disabled?: boolean;
  /** The button fills its row, also while the span wraps it. */
  fullWidth?: boolean;
  children: ReactElement;
}) {
  return (
    // The key closes the tooltip when the span comes or goes, as in IconAction.
    <Tooltip
      key={disabled ? "disabled" : "enabled"}
      label={explanation}
      {...VIEWPORT_CLAMPED_TOOLTIP_PROPS}
    >
      {disabled ? (
        <span style={fullWidth ? { display: "block", width: "100%" } : undefined}>{children}</span>
      ) : (
        children
      )}
    </Tooltip>
  );
}
