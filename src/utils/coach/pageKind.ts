/**
 * Closed list of page kinds shared by the Assistant context and the personal Coach turn (C3b).
 */
export type PageKind =
    | "board"
    | "library"
    | "coach"
    | "engines"
    | "accounts"
    | "settings"
    | "guide"
    | "other";

export function pageKindOf(pathname: string): PageKind {
    if (pathname === "/") return "board";
    if (pathname === "/library" || pathname.startsWith("/databases/")) return "library";
    if (pathname === "/coach" || pathname.startsWith("/coach/")) return "coach";
    if (pathname === "/engines") return "engines";
    if (pathname === "/accounts") return "accounts";
    if (pathname === "/settings") return "settings";
    if (pathname === "/guide" || pathname.startsWith("/guide/")) return "guide";
    return "other";
}
