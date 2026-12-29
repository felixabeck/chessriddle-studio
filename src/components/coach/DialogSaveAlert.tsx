import { Alert, Text } from "@mantine/core";
import { AlertCircle, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

/**
 * Why a dialog's save did not go through, or what it needs to know first. In a form it stands
 * directly above Save and Cancel, where the player just clicked. It scrolls itself into view, with
 * what stands around it.
 */
export function DialogSaveAlert({
  tone = "danger",
  testId,
  children,
}: {
  tone?: "danger" | "warning";
  testId?: string;
  /** The message, or a message with its own buttons. */
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: "center" });
  }, []);
  const Icon = tone === "danger" ? AlertCircle : TriangleAlert;
  return (
    <Alert ref={ref} color={tone} variant="light" icon={<Icon size="1rem" />} data-testid={testId}>
      {typeof children === "string" ? <Text size="sm">{children}</Text> : children}
    </Alert>
  );
}
