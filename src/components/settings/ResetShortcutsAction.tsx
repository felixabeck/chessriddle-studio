import { useAtom } from "jotai";
import { RESET } from "jotai/utils";
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { keyMapAtom } from "@/state/keybinds";
import { hasOwnShortcuts } from "@/state/shortcutConflicts";
import ConfirmModal from "../common/ConfirmModal";
import { IconAction } from "../common/IconAction";

/** Puts every shortcut back to its default, after a question; off while there is none to lose. */
export function ResetShortcutsAction() {
  const { t } = useTranslation();
  const [keyMap, setKeyMap] = useAtom(keyMapAtom);
  const [asking, setAsking] = useState(false);
  const label = t("Settings.Keybinds.ResetAll");

  return (
    <>
      <IconAction label={label} disabled={!hasOwnShortcuts(keyMap)} onClick={() => setAsking(true)}>
        <RotateCcw size="1rem" />
      </IconAction>
      <ConfirmModal
        opened={asking}
        onClose={() => setAsking(false)}
        title={t("Settings.Keybinds.ResetAll.Title")}
        description={t("Settings.Keybinds.ResetAll.Desc")}
        confirmLabel={label}
        onConfirm={() => setKeyMap(RESET)}
      />
    </>
  );
}
