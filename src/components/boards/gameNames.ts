import type { TreeStore } from "@/state/store/tree";
import { getFileGameName } from "@/utils/files";
import i18n from "i18next";
import { lineTitleOf, titleValue } from "@/utils/lineTitle";
import {
    getTabDestinationFile,
    isDraftGameOrigin,
    isTreeTab,
    type Tab,
    type UpdateTab,
} from "@/utils/tabs";
import { getGameName, type GameHeaders } from "@/utils/treeReducer";

/** The names a game is filed under, as the naming fields edit them. */
export type GameNames = {
    white: string;
    black: string;
    event: string;
    /** The header a repertoire line's name field edits: the one its title is read from. A line
     * named only by its Event keeps editing Event, so clearing the field leaves it untitled. */
    lineNameKey: "white" | "event";
};

export function initialGameNames(headers: GameHeaders): GameNames {
    return {
        white: titleValue(headers.white) ?? "",
        black: titleValue(headers.black) ?? "",
        event: titleValue(headers.event) ?? "",
        lineNameKey: !titleValue(headers.white) && titleValue(headers.event) ? "event" : "white",
    };
}

/** Longest name a list rename writes, in UTF-16 units: `MAX_GAME_NAME_UTF16_UNITS` in pgn.rs. */
export const GAME_NAME_MAX_LENGTH = 255;

/** A name as a list rename writes it to the file: whitespace runs collapsed, cut to the limit
 * without splitting a character (the native side refuses a split one). */
export function normalizeGameName(value: string): string {
    const name = value.replace(/\s+/g, " ").trim().slice(0, GAME_NAME_MAX_LENGTH);
    return /[\uD800-\uDBFF]$/.test(name) ? name.slice(0, -1) : name;
}

/** The headers with the edited names; an untouched field keeps its original spelling. */
export function withGameNames(headers: GameHeaders, names: GameNames): GameHeaders {
    const pick = (original: string, edited: string) =>
        edited.trim() === (titleValue(original) ?? "") ? original : edited.trim();
    return {
        ...headers,
        white: pick(headers.white, names.white),
        black: pick(headers.black, names.black),
        event: pick(headers.event, names.event),
    };
}

/** The tab title follows a changed name, as title editing in the Info panel does. A new game
 * keeps its "New game" or "New chapter" title until it has a name, and takes the name it is saved
 * under even when that name was set earlier in the Info panel. */
function retitledTab(tab: Tab, before: GameHeaders, next: GameHeaders): Tab {
    // A tree tab is named after its file, not after a game.
    if (isTreeTab(tab)) return tab;
    const file = getTabDestinationFile(tab);
    const titleOf = (headers: GameHeaders) =>
        file ? getFileGameName(headers, file) : getGameName(headers);
    const draft = isDraftGameOrigin(tab.gameOrigin);
    const named =
        file?.metadata.type === "repertoire"
            ? !!lineTitleOf(next).name
            : // The PGN unknown marker "?" is no name, as the naming fields show it.
              [next.white, next.black, next.event].some((value) => !!titleValue(value));
    // A draft opened before its repertoire's games were called chapters still reads "New game".
    const draftTitles = [
        i18n.t("Databases.NewGame", { defaultValue: "New game" }),
        i18n.t("Databases.NewGame", { defaultValue: "New game", context: "chapter" }),
    ];
    const stillDraftTitle = draft && draftTitles.includes(tab.name);
    if (titleOf(next) === titleOf(before) && !(named && stillDraftTitle)) return tab;
    if (!named && (draft || !file)) return tab;
    const name = titleOf(next);
    return name === tab.name ? tab : { ...tab, name };
}

/** Writes the edited names to the game and retitles its tab. */
export function applyGameNames({
    store,
    tab,
    updateTab,
    next,
}: {
    store: TreeStore;
    tab: Tab | undefined;
    updateTab: UpdateTab;
    next: GameHeaders;
}) {
    const before = store.getState().headers;
    if (next.white !== before.white || next.black !== before.black || next.event !== before.event)
        store.getState().setHeaders(next);
    if (tab) updateTab(tab.value, (current) => retitledTab(current, before, next));
}
