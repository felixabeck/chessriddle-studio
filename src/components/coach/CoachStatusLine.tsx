import { Button, Group, Text } from "@mantine/core";
import type { ReactNode } from "react";

/** One line about something the Coach has running: its name, how it stands, and what to do. */
export function CoachStatusLine({
  className,
  testId,
  title,
  parts,
  children,
  below,
}: {
  className?: string;
  testId: string;
  title: string;
  /** What stands behind the title; `null` leaves a part out. */
  parts: (string | null)[];
  /** The buttons, [`CoachStatusAction`]. */
  children: ReactNode;
  /** Under the line, over its whole width. */
  below?: ReactNode;
}) {
  return (
    <Group
      className={className}
      justify="space-between"
      gap="xs"
      wrap="wrap"
      px="sm"
      py={6}
      role="status"
      data-testid={testId}
    >
      <Text size="xs" className="wrap-anywhere" flex="1 1 12rem">
        <Text span inherit fw={600}>
          {title}
        </Text>{" "}
        {parts.filter((part) => part !== null).join(" · ")}
      </Text>
      <Group gap={6}>{children}</Group>
      {below}
    </Group>
  );
}

export function CoachStatusAction({
  label,
  loading,
  onClick,
}: {
  label: string;
  loading?: boolean;
  onClick: () => void;
}) {
  return (
    <Button size="compact-xs" variant="default" loading={loading} onClick={onClick}>
      {label}
    </Button>
  );
}
