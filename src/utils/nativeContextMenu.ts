import { isEditableContent, isTextField } from "@/utils/textField";

/** The native menu (cut, copy, paste) stays only on writable text inputs and editable content. */
export function shouldSuppressNativeContextMenu(target: EventTarget | null): boolean {
    const element =
        target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    const field = element?.closest("input, textarea");
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        return field.disabled || field.readOnly || !isTextField(field);
    }
    return !isEditableContent(element ?? null);
}

export function installNativeContextMenuSuppression(): () => void {
    const handler = (event: MouseEvent) => {
        if (shouldSuppressNativeContextMenu(event.target)) event.preventDefault();
    };
    window.addEventListener("contextmenu", handler);
    return () => window.removeEventListener("contextmenu", handler);
}
