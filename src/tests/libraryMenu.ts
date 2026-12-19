import { act } from "react";
import { vi } from "vitest";

/** The Library detail pane's ⋯ button. */
export const libraryMenuButton = (label = "More actions") =>
    document.querySelector<HTMLButtonElement>(
        `[data-library-detail-header] button[aria-label="${label}"]`,
    );

export const libraryMenuItems = () => [
    ...document.querySelectorAll<HTMLButtonElement>(
        '[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemcheckbox"]',
    ),
];

/** Opens the detail pane's ⋯ menu and returns its entry `name`. */
export async function openLibraryMenuItem(name: string, label?: string) {
    if (libraryMenuItems().length === 0) await act(async () => libraryMenuButton(label)!.click());
    return vi.waitFor(() => {
        const item = libraryMenuItems().find((entry) => entry.textContent === name);
        if (!item) throw new Error(`No ⋯ menu entry ${name}`);
        return item;
    });
}

export async function chooseLibraryMenuItem(name: string, label?: string) {
    const item = await openLibraryMenuItem(name, label);
    await act(async () => item.click());
}
