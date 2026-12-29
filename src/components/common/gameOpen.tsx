import { isBackgroundClick, openControlProps, wheelOpenProps } from "@/utils/openGesture";
import { wrappingButton } from "@/components/common/wrappingButton";
import { Button } from "@mantine/core";
import { ScanSearch } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";

// The surface owns one admission lock, shared by its button and every row gesture.
// Capture the target before awaiting. Selection may change while this operation finishes.
// `openInBackground` runs beside that lock: the surface stays, so several games can be opened in a row.
export function useGameOpen<T>(
  open: (target: T, background?: boolean) => Promise<unknown>,
  onError: (error: unknown) => void,
) {
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function activate(target: T) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      await open(target);
    } catch (error) {
      onError(error);
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  }

  async function openInBackground(target: T) {
    try {
      await open(target, true);
    } catch (error) {
      onError(error);
    }
  }

  return { activate, openInBackground, pending };
}

/** Text and cells belong to the row, nested interactive controls own their gestures. */
function isNestedControl(event: MouseEvent): boolean {
  const control = (event.target as Element).closest("button, a, input, select, textarea");
  return control !== null && control !== event.currentTarget;
}

/** Whether a click on a row, not on a control in it, asks to open its game in the background. */
export function isBackgroundRowClick(event: MouseEvent): boolean {
  return isBackgroundClick(event) && !isNestedControl(event);
}

/** A wheel click on a row opens its game in the background. */
export function rowWheelOpen(openInBackground: () => void) {
  const { onMouseDown, onAuxClick } = wheelOpenProps(openInBackground);
  return {
    onMouseDown,
    onAuxClick: (event: MouseEvent<HTMLElement>) => {
      if (!isNestedControl(event)) onAuxClick(event);
    },
  };
}

export function gameRowActivation<T>(target: T, activate: (target: T) => void | Promise<void>) {
  return {
    tabIndex: 0,
    onDoubleClick: (event: MouseEvent<HTMLElement>) => {
      if (!isNestedControl(event)) void activate(target);
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== "Enter" || event.repeat || event.target !== event.currentTarget) return;
      event.preventDefault();
      void activate(target);
    },
  };
}

export function OpenGameButton({
  onOpen,
  onOpenInBackground,
  pending = false,
  disabled = false,
  fullWidth = false,
  repertoire = false,
  primary = false,
}: {
  onOpen: () => void | Promise<void>;
  /** Opens the game in a tab behind the shown one (wheel click or Ctrl/Cmd+click). */
  onOpenInBackground?: () => void | Promise<void>;
  pending?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  /** A repertoire's games are called chapters. */
  repertoire?: boolean;
  /** The one gold action of its surface. */
  primary?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Button
      variant={primary ? "filled" : "light"}
      color={primary ? "gold" : undefined}
      leftSection={<ScanSearch size="1.2rem" />}
      disabled={disabled || pending}
      aria-busy={pending}
      {...openControlProps(
        () => void onOpen(),
        onOpenInBackground && (() => void onOpenInBackground()),
      )}
      miw={0}
      maw="100%"
      fullWidth={fullWidth}
      // A stretched button also takes wrap-button so its label keeps word-wrapping padding at
      // full width (see src/styles/global.css .wrap-button); wrappingButton alone does not.
      className={fullWidth ? "wrap-button" : undefined}
      styles={{
        ...wrappingButton,
        root: { ...wrappingButton.root, flexShrink: 0 },
      }}
    >
      {t("Common.OpenGame", {
        defaultValue: "Open game",
        context: repertoire ? "chapter" : undefined,
      })}
    </Button>
  );
}
