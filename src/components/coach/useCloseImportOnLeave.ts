import { useEffect } from "react";

/**
 * Closes an import dialog without a run when the Coach page is left, so a later visit opens none,
 * and starts reading no source, without a click. A run stays (`ImportDialogsHost`).
 */
export function useCloseImportOnLeave(shown: boolean, hasRun: boolean, onClose: () => void) {
    const leave = !shown && !hasRun;
    useEffect(() => {
        if (leave) onClose();
    }, [leave, onClose]);
}
