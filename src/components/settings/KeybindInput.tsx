import { Button, Group, Kbd, Text } from "@mantine/core";
import { Check, X } from "lucide-react";
import cx from "clsx";
import { useAtom, useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { useRecordHotkeys } from "react-hotkeys-hook";
import { useTranslation } from "react-i18next";
import {
  keybindLabel,
  keyMapAtom,
  platformShortcut,
  shortcutConflicts,
  swapShortcuts,
} from "@/state/keybinds";
import { formatKeymap } from "@/utils/formatKeymap";
import { IconAction } from "../common/IconAction";
import classes from "./KeybindInput.module.css";

function KeybindInput({
  action,
  keybind,
}: {
  action: string;
  keybind: {
    name: string;
    keys: string;
  };
}) {
  const { t } = useTranslation();
  const [hovering, setHovering] = useState(false);
  const keyMap = useAtomValue(keyMapAtom);
  const conflicts = shortcutConflicts(keyMap, action, keybind.keys);

  const [keys, { start, stop, isRecording }] = useRecordHotkeys();

  // The recorder's document listener is only removed by stop().
  useEffect(() => stop, [stop]);

  useEffect(() => {
    if (!isRecording) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        stop();
      }
    };

    // Capture Escape before the recorder's document bubble listener adds it.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isRecording, stop]);

  return (
    <>
      {!isRecording ? (
        <>
          <Button
            variant="subtle"
            color="gray"
            h="auto"
            className={classes.wrappingButton}
            aria-label={keybindLabel(t, action, keybind)}
            onMouseEnter={() => setHovering(true)}
            onMouseLeave={() => setHovering(false)}
            onClick={() => start()}
          >
            <KbdDisplay keys={keybind.keys} hovering={hovering} />
          </Button>
          <ConflictNote conflicts={conflicts} />
        </>
      ) : (
        <ShortcutInput keys={keys} stop={stop} action={action} />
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

/** Names the actions that already use a shortcut; renders nothing when it is free. */
function ConflictNote({ conflicts }: { conflicts: string[] }) {
  const { t } = useTranslation();
  const keyMap = useAtomValue(keyMapAtom);
  if (conflicts.length === 0) return null;
  return (
    <Text size="xs" c="danger" mt={4}>
      {t("Settings.Keybinds.AlreadyUsedBy", {
        action: conflicts.map((other) => keybindLabel(t, other, keyMap[other])).join(", "),
      })}
    </Text>
  );
}

function ShortcutInput({
  keys,
  action,
  stop,
}: {
  keys: Set<string>;
  action: string;
  stop: () => void;
}) {
  const { t } = useTranslation();
  const [keyMap, setKeymap] = useAtom(keyMapAtom);
  const stringed = platformShortcut(Array.from(keys).join("+"));
  const conflicts = shortcutConflicts(keyMap, action, stringed);
  const swapped = swapShortcuts(keyMap, action, stringed);

  const controls = (
    <Group>
      {stringed === "" ? (
        <Kbd>{t("Settings.Keybinds.PressAnyKey")}</Kbd>
      ) : (
        <KbdDisplay keys={stringed} hovering={false} />
      )}
      <IconAction
        label={t("Common.Cancel")}
        variant="outline"
        color="danger"
        onClick={() => {
          stop();
        }}
      >
        <X />
      </IconAction>
      <IconAction
        label={t("Common.Save")}
        variant="outline"
        color="success"
        disabled={stringed === "" || conflicts.length > 0}
        onClick={() => {
          stop();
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
    <>
      {controls}
      <div role="status">
        <ConflictNote conflicts={conflicts} />
      </div>
      {swapped && (
        <Button
          size="compact-sm"
          className={classes.wrappingButton}
          mt={4}
          variant="default"
          onClick={() => {
            stop();
            setKeymap(swapped);
          }}
        >
          {t("Settings.Keybinds.Swap")}
        </Button>
      )}
    </>
  );
}

export default KeybindInput;
