import { Button, Group, Kbd, Text } from "@mantine/core";
import { Check, X } from "lucide-react";
import cx from "clsx";
import { useAtom, useAtomValue } from "jotai";
import { useEffect, useState } from "react";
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
import { recordedHotkey } from "@/utils/hotkeys";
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
  const stop = () => setRecorded(null);

  useEffect(() => {
    if (!isRecording) return;

    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") setRecorded(null);
      else setRecorded((previous) => recordedHotkey(event) ?? previous);
    };

    // Capture: the press is recorded and does not also run the shortcut it already is.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isRecording]);

  return (
    <>
      {!isRecording ? (
        <>
          <Button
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
        <ShortcutInput keys={recorded} stop={stop} action={action} />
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
  stop,
}: {
  keys: string;
  action: KeybindActionId;
  stop: () => void;
}) {
  const { t } = useTranslation();
  const [keyMap, setKeymap] = useAtom(keyMapAtom);
  const stringed = platformShortcut(keys);
  const holders = shortcutHolders(t, keyMap, action, stringed);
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
        disabled={stringed === "" || holders.length > 0}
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
        <ConflictNote holders={holders} />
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
