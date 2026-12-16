import { type RefObject, useRef, useState } from "react";
import { warnSafely } from "@/platform/errors";
import { tauriSubscriptions } from "@/platform/tauri";
import { useTauriListener } from "@/platform/useTauriListener";
import { photoDropZoneAt } from "./photoDropRouting";

/**
 * Whether the operating system drags a picture file over `zone` and a release now would go to it.
 * Ends when the drag leaves the window or is released. Apart from `photoDropRouting`, which the
 * root route puts into the entry chunk: only the lazily loaded chats need this.
 */
export function usePhotoDragOver(zone: RefObject<Element | null>): boolean {
    const [over, setOver] = useState(false);
    // Set from the `enter` of a drag that carries pictures until it leaves or is released.
    const carriesPictures = useRef(false);
    useTauriListener(
        tauriSubscriptions.pgnFileDrag,
        ({ payload }) => {
            switch (payload.kind) {
                case "enter":
                    carriesPictures.current = payload.carriesPictures;
                    break;
                case "over":
                    break;
                case "leave":
                case "dropping":
                    carriesPictures.current = false;
                    break;
                case "drop":
                    // Comes after the release, maybe during a newer drag: it says nothing here.
                    return;
            }
            setOver(
                carriesPictures.current &&
                    "position" in payload &&
                    zone.current !== null &&
                    photoDropZoneAt(payload.position) === zone.current,
            );
        },
        { onError: (error) => warnSafely(`Photo drag listener failed: ${error.message}`) },
    );
    return over;
}
