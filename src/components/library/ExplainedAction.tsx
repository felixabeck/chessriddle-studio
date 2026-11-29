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
  children,
}: {
  explanation: string;
  disabled?: boolean;
  children: ReactElement;
}) {
  return (
    <Tooltip label={explanation} {...VIEWPORT_CLAMPED_TOOLTIP_PROPS}>
      {disabled ? <span>{children}</span> : children}
    </Tooltip>
  );
}
