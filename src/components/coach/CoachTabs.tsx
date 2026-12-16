import { Badge, Tabs, Tooltip, VisuallyHidden } from "@mantine/core";
import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";
import { VIEWPORT_CLAMPED_TOOLTIP_PROPS } from "@/components/common/ExplanationTooltip";
import { CoachPinnedRow } from "./CoachPinnedRow";
import classes from "./CoachTabs.module.css";

interface CoachTab<T extends string> {
  value: T;
  label: string;
  testId: string;
  /** How many entries the tab holds. */
  count?: number;
  /** Something on the tab needs the player: a warning icon with this text. */
  alert?: { label: string; testId: string };
  /** What the tab is for, shown on hover and focus. */
  tooltip?: string;
  /** Id of an element on the page that explains the tab. */
  describedBy?: string;
}

/**
 * The tab bar of a section on the Coach page, with the section's panels (`Tabs.Panel`) as children.
 * Every section uses this one bar, so its height and width rules are the same everywhere. An empty
 * `tabs` shows the panels without a bar.
 */
export function CoachTabs<T extends string>({
  value,
  onChange,
  tabs,
  actions,
  rowClassName,
  children,
}: {
  value: T;
  onChange: (next: T) => void;
  tabs: readonly CoachTab<T>[];
  /** Controls at the right end of the bar's row. */
  actions?: ReactNode;
  rowClassName?: string;
  children: ReactNode;
}) {
  return (
    <Tabs
      value={value}
      onChange={(picked) => {
        const next = tabs.find((tab) => tab.value === picked);
        if (next) onChange(next.value);
      }}
      variant="pills"
      classNames={{ root: classes.root, list: classes.list, tab: classes.tab }}
    >
      {tabs.length > 0 && (
        <CoachPinnedRow
          row="tabs"
          className={[classes.row, rowClassName].filter(Boolean).join(" ")}
        >
          <Tabs.List>
            {tabs.map((tab) => {
              const item = (
                <Tabs.Tab
                  key={tab.value}
                  value={tab.value}
                  aria-describedby={tab.describedBy}
                  data-testid={tab.testId}
                >
                  <span className={classes.content}>
                    <span>{tab.label}</span>
                    {tab.count !== undefined && (
                      <Badge size="sm" variant="light" color="gray" className={classes.badge}>
                        {tab.count}
                      </Badge>
                    )}
                    {tab.alert && (
                      <span
                        className={classes.alert}
                        data-tooltip={tab.alert.label}
                        data-testid={tab.alert.testId}
                      >
                        <AlertCircle size="0.875rem" strokeWidth={2} aria-hidden />
                        <VisuallyHidden>{tab.alert.label}</VisuallyHidden>
                      </span>
                    )}
                  </span>
                </Tabs.Tab>
              );
              return tab.tooltip === undefined ? (
                item
              ) : (
                <Tooltip
                  key={tab.value}
                  label={tab.tooltip}
                  {...VIEWPORT_CLAMPED_TOOLTIP_PROPS}
                  openDelay={400}
                  events={{ hover: true, focus: true, touch: false }}
                >
                  {item}
                </Tooltip>
              );
            })}
          </Tabs.List>
          {actions}
        </CoachPinnedRow>
      )}
      {children}
    </Tabs>
  );
}
