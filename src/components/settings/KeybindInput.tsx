import { Button, Group, Kbd, Text, VisuallyHidden } from "@mantine/core";
import { Check, X } from "lucide-react";
import cx from "clsx";
import { useAtom, useAtomValue } from "jotai";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type KeybindActionId, keybindLabel, keyMapAtom, platformShortcut } from "@/state/keybinds";
import { shortcutHolders, swapShortcuts } from "@/state/shortcutConflicts";
import { formatKeymap, keycaps } from "@/utils/formatKeymap";
import { hasNonModifierKey, recordedHotkey, type Shortcut } from "@/utils/hotkeys";
import { pressesFocusedControl } from "@/utils/keyboardOwnership";
import { IconAction } from "../common/IconAction";
import classes from "./KeybindInput.module.css";
import { recordedLabel } from "./recordedLabel";

function KeybindInput({
  action,
  keybind,
}: {
  action: KeybindActionId;
  keybind: Shortcut & { name: string };
}) {
  const { t } = useTranslation();
  const [hovering, setHovering] = useState(false);
  const keyMap = useAtomValue(keyMapAtom);
  const holders = shortcutHolders(t, keyMap, action, keybind.keys);

  /** The latest press while recording, `{ keys: "" }` before the first; null while not recording. */
  const [recorded, setRecorded] = useState<Shortcut | null>(null);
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

    // The recorded keys as the listener needs them: of this very press, before React renders them.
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
      setRecorded({ keys: pressed, label: recordedLabel(event) });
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
            onClick={() => setRecorded({ keys: "" })}
          >
            <KbdDisplay shortcut={keybind} hovering={hovering} />
          </Button>
          <ConflictNote holders={holders} />
        </>
      ) : (
        <ShortcutInput recorded={recorded} finish={finish} action={action} recorder={recorder} />
      )}
    </>
  );
}

/** The keycaps of a shortcut, optionally followed by one unformatted gesture keycap. */
export function KbdDisplay({
  shortcut,
  hovering,
  suffix,
}: {
  shortcut: string | Shortcut;
  hovering: boolean;
  suffix?: string;
}) {
  const caps = [...keycaps(shortcut), ...(suffix ? [suffix] : [])];
  return (
    <Group wrap="wrap">
      {caps.map((key, i) => (
        <Group key={key}>
          <Kbd className={cx({ [classes.kbd]: hovering })}>{key}</Kbd>
          {i !== caps.length - 1 && "+"}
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
  recorded,
  action,
  finish,
  recorder,
}: {
  recorded: Shortcut;
  action: KeybindActionId;
  finish: () => void;
  recorder: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const keycapsId = useId();
  const [keyMap, setKeymap] = useAtom(keyMapAtom);
  const shortcut = { ...recorded, keys: platformShortcut(recorded.keys) };
  const holders = shortcutHolders(t, keyMap, action, shortcut.keys);
  const swapped = swapShortcuts(keyMap, action, shortcut);

  // Starting removes the focused button, and a new press can disable or remove the one reached.
  useEffect(() => {
    if (!recorder.current?.contains(document.activeElement)) recorder.current?.focus();
  }, [recorded, recorder]);

  const controls = (
    <Group>
      <div id={keycapsId}>
        {shortcut.keys === "" ? (
          <Kbd>{t("Settings.Keybinds.PressAnyKey")}</Kbd>
        ) : (
          <KbdDisplay shortcut={shortcut} hovering={false} />
        )}
      </div>
      <IconAction label={t("Common.Cancel")} variant="outline" color="danger" onClick={finish}>
        <X />
      </IconAction>
      <IconAction
        label={t("Common.Save")}
        variant="outline"
        color="success"
        disabled={shortcut.keys === "" || holders.length > 0}
        onClick={() => {
          finish();
          setKeymap((prev) => ({
            ...prev,
            [action]: { ...shortcut, name: prev[action].name },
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
        <VisuallyHidden component="div">{formatKeymap(shortcut)}</VisuallyHidden>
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
