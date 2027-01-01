import { Button, Group, Kbd, Text, VisuallyHidden } from "@mantine/core";
import { Check, X } from "lucide-react";
import cx from "clsx";
import { useAtom, useAtomValue } from "jotai";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type KeybindActionId,
  keybindLabel,
  keyMapAtom,
  platformShortcut,
  shortcutHolders,
  swapShortcuts,
} from "@/state/keybinds";
import { formatKeymap } from "@/utils/formatKeymap";
import { hasNonModifierKey, recordedHotkey } from "@/utils/hotkeys";
import { pressesFocusedControl } from "@/utils/keyboardOwnership";
import { IconAction } from "../common/IconAction";
import classes from "./KeybindInput.module.css";

function KeybindInput({
  action,
  keybind,
}: {
  action: KeybindActionId;
  keybind: {
    name: string;
    keys: string;
  };
}) {
  const { t } = useTranslation();
  const [hovering, setHovering] = useState(false);
  const keyMap = useAtomValue(keyMapAtom);
  const holders = shortcutHolders(t, keyMap, action, keybind.keys);

  /** The latest press while recording, "" before the first; null while not recording. */
  const [recorded, setRecorded] = useState<string | null>(null);
  const isRecording = recorded !== null;
  const recorder = useRef<HTMLDivElement>(null);
  const shortcutButton = useRef<HTMLButtonElement>(null);
  /** Set when the player ended the recording here, not by going elsewhere on the page. */
  const returnFocus = useRef(false);
  const finish = () => {
    returnFocus.current = true;
    setRecorded(null);
  };

  useEffect(() => {
    if (isRecording || !returnFocus.current) return;
    returnFocus.current = false;
    shortcutButton.current?.focus();
  }, [isRecording]);

  useEffect(() => {
    if (!isRecording) return;

    // The recorded shortcut as the listener needs it: of this very press, before React renders it.
    let latest = "";
    // A pointer went down outside the recorder. The recording ends after its click: ending it at
    // once would move the rows below while the button is held, and the click would miss them.
    let leaving = false;
    let leaveTimer: number | undefined;
    const isOutside = (event: Event) =>
      !(event.target instanceof Node && recorder.current?.contains(event.target));

    const onPointerDown = (event: PointerEvent) => {
      leaving = isOutside(event);
    };
    const onPointerEnd = () => {
      if (leaving) leaveTimer = window.setTimeout(() => setRecorded(null));
    };
    // Only focus arriving elsewhere counts. Focus lost inside the recorder does not: on macOS a
    // clicked button takes no focus.
    const onFocusIn = (event: FocusEvent) => {
      if (!leaving && isOutside(event)) setRecorded(null);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (leaving) {
        setRecorded(null);
        return;
      }
      event.stopPropagation();
      // Once more than a modifier is recorded, Tab walks Cancel, Save and Swap, and Enter or Space
      // presses the one reached. Before that they are recorded like any other key.
      const isComplete = hasNonModifierKey(latest);
      const walksControls =
        event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey;
      if (isComplete && !event.repeat && (walksControls || pressesFocusedControl(event))) return;

      event.preventDefault();
      // A key still held from starting the recording or from the last press is no new press.
      if (event.repeat) return;
      if (event.key === "Escape") {
        returnFocus.current = true;
        setRecorded(null);
        return;
      }
      const pressed = recordedHotkey(event);
      // A modifier alone does not replace a shortcut: Shift also begins Shift+Tab.
      if (pressed === null || (isComplete && !hasNonModifierKey(pressed))) return;
      latest = pressed;
      setRecorded(pressed);
    };

    // Capture: the press is recorded and does not also run the shortcut it already is.
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerEnd, true);
    window.addEventListener("pointercancel", onPointerEnd, true);
    window.addEventListener("focusin", onFocusIn, true);
    return () => {
      window.clearTimeout(leaveTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerEnd, true);
      window.removeEventListener("pointercancel", onPointerEnd, true);
      window.removeEventListener("focusin", onFocusIn, true);
    };
  }, [isRecording]);

  return (
    <>
      {!isRecording ? (
        <>
          <Button
            ref={shortcutButton}
            variant="subtle"
            color="gray"
            h="auto"
            className={classes.wrappingButton}
            aria-label={keybindLabel(t, action)}
            onMouseEnter={() => setHovering(true)}
            onMouseLeave={() => setHovering(false)}
            onClick={() => setRecorded("")}
          >
            <KbdDisplay keys={keybind.keys} hovering={hovering} />
          </Button>
          <ConflictNote holders={holders} />
        </>
      ) : (
        <ShortcutInput keys={recorded} finish={finish} action={action} recorder={recorder} />
      )}
    </>
  );
}

/** Keycaps for a `+`-joined key string, optionally followed by one unformatted gesture keycap. */
export function KbdDisplay({
  keys,
  hovering,
  suffix,
}: {
  keys: string;
  hovering: boolean;
  suffix?: string;
}) {
  const splitted = [...(keys ? formatKeymap(keys).split("+") : []), ...(suffix ? [suffix] : [])];
  return (
    <Group wrap="wrap">
      {splitted.map((key, i) => (
        <Group key={key}>
          <Kbd className={cx({ [classes.kbd]: hovering })}>{key}</Kbd>
          {i !== splitted.length - 1 && "+"}
        </Group>
      ))}
    </Group>
  );
}

/** Names what already uses a shortcut; renders nothing when it is free. */
function ConflictNote({ holders }: { holders: string[] }) {
  const { t } = useTranslation();
  if (holders.length === 0) return null;
  return (
    <Text size="xs" c="danger" mt={4}>
      {t("Settings.Keybinds.AlreadyUsedBy", {
        action: holders.join(", "),
      })}
    </Text>
  );
}

function ShortcutInput({
  keys,
  action,
  finish,
  recorder,
}: {
  keys: string;
  action: KeybindActionId;
  finish: () => void;
  recorder: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const keycapsId = useId();
  const [keyMap, setKeymap] = useAtom(keyMapAtom);
  const stringed = platformShortcut(keys);
  const holders = shortcutHolders(t, keyMap, action, stringed);
  const swapped = swapShortcuts(keyMap, action, stringed);

  // Starting removes the focused button, and a new press can disable or remove the one reached.
  useEffect(() => {
    if (!recorder.current?.contains(document.activeElement)) recorder.current?.focus();
  }, [keys, recorder]);

  const controls = (
    <Group>
      <div id={keycapsId}>
        {stringed === "" ? (
          <Kbd>{t("Settings.Keybinds.PressAnyKey")}</Kbd>
        ) : (
          <KbdDisplay keys={stringed} hovering={false} />
        )}
      </div>
      <IconAction label={t("Common.Cancel")} variant="outline" color="danger" onClick={finish}>
        <X />
      </IconAction>
      <IconAction
        label={t("Common.Save")}
        variant="outline"
        color="success"
        disabled={stringed === "" || holders.length > 0}
        onClick={() => {
          finish();
          setKeymap((prev) => ({
            ...prev,
            [action]: {
              name: prev[action].name,
              keys: stringed,
            },
          }));
        }}
      >
        <Check />
      </IconAction>
    </Group>
  );

  return (
    <div
      ref={recorder}
      role="group"
      tabIndex={-1}
      aria-label={keybindLabel(t, action)}
      aria-describedby={keycapsId}
    >
      {controls}
      <div role="status">
        <VisuallyHidden component="div">{formatKeymap(stringed)}</VisuallyHidden>
        <ConflictNote holders={holders} />
      </div>
      {swapped && (
        <Button
          size="compact-sm"
          className={classes.wrappingButton}
          mt={4}
          variant="default"
          onClick={() => {
            finish();
            setKeymap(swapped);
          }}
        >
          {t("Settings.Keybinds.Swap")}
        </Button>
      )}
    </div>
  );
}

export default KeybindInput;
