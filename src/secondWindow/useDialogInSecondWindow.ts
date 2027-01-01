import { useAtomValue } from "jotai";
import { useState } from "react";
import { type SecondWindowView, secondWindowViewAtom } from "@/state/secondWindow";
import { focusedDocument } from "./realm";

/**
 * Whether a dialog belongs in the second window: in the one the player worked in when it opened,
 * wherever it was asked from. That stays so until it opens again; once that window is gone, the
 * dialog is the main window's.
 */
export function useDialogInSecondWindow(opened: boolean): boolean {
    // The compiler would keep the first answer of `focusedDocument()` for every later opening.
    "use no memo";
    const view = useAtomValue(secondWindowViewAtom);
    const [opening, setOpening] = useState<{ opened: boolean; view: SecondWindowView | null }>({
        opened: false,
        view: null,
    });
    if (opening.opened !== opened) {
        const openedIn = focusedDocument() === document ? null : view;
        // A closing dialog fades out where it stands.
        setOpening({ opened, view: opened ? openedIn : opening.view });
    }
    return view !== null && opening.view === view;
}
