import { focusedDocument } from "@/secondWindow/realm";

/**
 * Chromium accepts a write only through the clipboard of the window the user clicked or typed in,
 * so a copy from the second window goes through that window's own clipboard. Call it directly in
 * the click or key press, while that window still has the focus.
 */
export async function writeClipboardText(text: string): Promise<void> {
    const { clipboard } = (focusedDocument().defaultView ?? window).navigator;
    if (!clipboard?.writeText) throw new Error("Clipboard access is unavailable.");
    await clipboard.writeText(text);
}
