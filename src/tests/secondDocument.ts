import { attachRealm } from "@/secondWindow/attach";

/** A second window for a test: a frame with its own document, connected as the linked window is. */
export function openSecondDocument(): { page: Document; view: Window; close: () => void } {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const view = frame.contentWindow!;
    const page = view.document;
    const detach = attachRealm(view);
    return {
        page,
        view,
        close: () => {
            detach();
            frame.remove();
        },
    };
}
