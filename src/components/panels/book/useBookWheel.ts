import { type RefObject, useEffect, useEffectEvent } from "react";
import { wheelPixels } from "@/components/boards/wheelMovement";

/**
 * The wheel over the pages. With Ctrl or Cmd it zooms, and the event goes no further, or the
 * webview would scale the whole window; `onWheel` gets every other movement. Bound by hand because
 * React's own wheel listener is passive and cannot hold an event back.
 */
export function useBookWheel(
    scroller: RefObject<HTMLDivElement | null>,
    {
        onZoom,
        onWheel,
    }: {
        onZoom: (pixels: number, pointer: { x: number; y: number }) => void;
        onWheel?: (pixels: number, event: WheelEvent) => void;
    },
) {
    const handle = useEffectEvent((event: WheelEvent) => {
        const element = scroller.current;
        if (!element) return;
        const pixels = wheelPixels(event, element.clientHeight);
        if (event.ctrlKey || event.metaKey) {
            event.preventDefault();
            const box = element.getBoundingClientRect();
            onZoom(pixels, { x: event.clientX - box.left, y: event.clientY - box.top });
            return;
        }
        onWheel?.(pixels, event);
    });
    useEffect(() => {
        const element = scroller.current;
        if (!element) return;
        const listener = (event: WheelEvent) => handle(event);
        element.addEventListener("wheel", listener, { passive: false });
        return () => element.removeEventListener("wheel", listener);
    }, [scroller]);
}
