import type { MenuProps } from "@mantine/core";

/**
 * Keeps a whole menu inside the window: it opens on the side with more room and is no taller than
 * that room or `maxHeight`, so its first item stays in view at any width or font size. The dropdown
 * needs `overflow-y: auto` to scroll the rest.
 */
export function fitMenuToWindow(maxHeight: string): NonNullable<MenuProps["middlewares"]> {
    return {
        flip: true,
        shift: true,
        size: {
            padding: 8,
            apply: ({ availableHeight, elements }) => {
                elements.floating.style.maxHeight = `min(${maxHeight}, ${Math.max(0, availableHeight)}px)`;
            },
        },
    };
}
