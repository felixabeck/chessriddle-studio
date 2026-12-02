import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import { Component, type ReactNode } from "react";
import { logFailureSafely, safeFailureContext } from "@/platform/errors";

/** Logs a print failure natively; the renderer's message redacts platform details. */
export function logPrintFailure(label: string, error: unknown): void {
  const primaryFailure = safeFailureContext(error);
  void logFailureSafely(
    `${label}: ${primaryFailure.message}`,
    { operation: "print-game", primaryFailure },
    "print-game",
  );
}

/** The one notice every print failure shows. */
export function notifyPrintFailure(t: TFunction): void {
  notifications.show({
    color: "danger",
    title: t("Common.Error"),
    message: t("Print.Error.DialogFailed"),
  });
}

/** Catches a render or chunk-load failure of the print feature so it never takes down the board. */
export class PrintErrorBoundary extends Component<
  { onError: (error: Error) => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error) {
    this.props.onError(error);
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}
