import type { PageTab } from "@/state/pageTabs";

export function normalizeAppPath(pathname: string): string {
    return pathname.replace(/\/+$/, "") || "/";
}

export function isBoardsPath(pathname: string): boolean {
    return normalizeAppPath(pathname) === "/";
}

export function isLibraryFamilyPath(pathname: string): boolean {
    const path = normalizeAppPath(pathname);
    return path === "/library" || path === "/databases" || path.startsWith("/databases/");
}

/** The database tab a path shows (`/database-tabs/<id>`), or null. */
export function databaseTabIdFromPath(pathname: string): string | null {
    const match = /^\/database-tabs\/([^/]+)$/.exec(normalizeAppPath(pathname));
    return match ? decodeURIComponent(match[1]) : null;
}

export function isCoachPath(pathname: string): boolean {
    const path = normalizeAppPath(pathname);
    return path === "/coach" || path.startsWith("/coach/");
}

export function pageTabOf(pathname: string): PageTab | null {
    const path = normalizeAppPath(pathname);
    if (path === "/settings" || path.startsWith("/settings/")) return "settings";
    if (path === "/accounts" || path.startsWith("/accounts/")) return "accounts";
    if (path === "/engines" || path.startsWith("/engines/")) return "engines";
    if (path === "/guide" || path.startsWith("/guide/")) return "guide";
    return null;
}

/**
 * Where closing a shown page or database tab goes: the last board, Library or Coach location.
 * Page and database tab paths are never recorded, so a closed tab never targets itself.
 */
export type ReturnTarget = { to: "/" } | StartTarget;

/** A starting point, Library or Coach, that closing the last board tab can return to. */
export type StartTarget = { to: "/library" } | { to: "/coach" };

/** The Library or Coach a path belongs to, or null for any other path. */
export function startTargetFromPath(pathname: string): StartTarget | null {
    if (isLibraryFamilyPath(pathname)) return { to: "/library" };
    if (isCoachPath(pathname)) return { to: "/coach" };
    return null;
}

export function returnTargetFromPath(pathname: string): ReturnTarget {
    return startTargetFromPath(pathname) ?? { to: "/" };
}

export function boardTabId(tabId: string): string {
    return `board-tab-${tabId}`;
}

const BOARD_TAB_PANEL_ID_PREFIX = "board-tab-panel-";

export function boardTabPanelId(tabId: string): string {
    return `${BOARD_TAB_PANEL_ID_PREFIX}${tabId}`;
}

/** Matches the shown workspace tab's panel; BoardsPage mounts only the active tab's panel. */
export const BOARD_TAB_PANEL_SELECTOR = `[id^="${BOARD_TAB_PANEL_ID_PREFIX}"]`;

const MIDDLE_MOUSE_BUTTON = 1;

type MiddleMouseEvent = {
    button: number;
    preventDefault: () => void;
};

/** Cancel the autoscroll or paste a middle-mouse press would start. */
export function preventMiddleMouseAutoscroll(event: MiddleMouseEvent): void {
    if (event.button === MIDDLE_MOUSE_BUTTON) event.preventDefault();
}

/** Close on middle click. Same path as the tab's X. */
export function closeOnMiddleClick(
    event: MiddleMouseEvent & { stopPropagation: () => void },
    close: () => void,
): void {
    if (event.button !== MIDDLE_MOUSE_BUTTON) return;
    event.preventDefault();
    event.stopPropagation();
    close();
}
