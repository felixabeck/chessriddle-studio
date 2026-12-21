import type {
    FileWorkspaceHandle,
    PersonalToolOutcome,
    StudioPage,
    StudioSettingsRequest,
    StudioTarget,
    StudioTrainer,
} from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import {
    activateOrOpenTab,
    isCancelled,
    locateInOpenTab,
    type OpenReviewedGameResult,
} from "@/components/coach/openReviewedGame";
import type { Atom, WritableAtom } from "jotai";
import i18n from "@/i18n";
import { normalizeError, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import type { Atoms } from "@/state/aiTurnController";
import {
    activeTabAtom,
    addRecentFileAtom,
    closingTabsAtom,
    type FocusLanding,
    practiceStartRequestFamily,
    tabsAtom,
} from "@/state/atoms";
import { coachToolHostAtom, type StudioNavigate } from "@/state/coachToolHost";
import type { GameOrigin, Tab } from "@/state/workspaceTypes";
import { error, ok } from "@/utils/coach/personalToolAnswer";
import { STUDIO_SETTINGS } from "@/utils/coach/studioSettingsRegistry";
import { preferenceSaveFailures } from "@/state/utils";
import { openDatabaseGame } from "@/utils/databaseGame";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { openFile } from "@/utils/openFile";
import { getBoardState, locatePositionAt, rootHalfMoves, type TreeNode } from "@/utils/treeReducer";
import { createTab, type DatabaseGameOrigin, type SetTabs, storedGameOrigin } from "@/utils/tabs";

const PAGE_ROUTES: Record<StudioPage, Parameters<StudioNavigate>[0]> = {
    library: { to: "/library" },
    databases: { to: "/databases/" },
    coachGames: { to: "/coach", search: { section: "games" } },
    coachProfile: { to: "/coach", search: { section: "profile" } },
    coachNotebook: { to: "/coach", search: { section: "notebook" } },
    coachTraining: { to: "/coach", search: { section: "training" } },
    settings: { to: "/settings" },
    engines: { to: "/engines" },
    accounts: { to: "/accounts" },
    guide: { to: "/guide" },
};

/** A trainer's board tab, as New Tab and the Coach's notebook open it. */
function trainerTab(trainer: StudioTrainer): Omit<Tab, "value" | "gameOrigin"> {
    const t = i18n.t.bind(i18n);
    switch (trainer) {
        case "puzzles":
            return { name: t("Home.PuzzleTraining"), type: "puzzles", puzzleSource: "chessriddle" };
        case "offlinePuzzles":
            return { name: t("Home.PuzzleTraining"), type: "puzzles", puzzleSource: "offline" };
        case "lessons":
            return { name: t("LessonTraining.TabName"), type: "puzzles", puzzleSource: "lessons" };
        case "endgames":
            return { name: t("Home.Card.Endgames.Title"), type: "endgames" };
        case "coordinates":
            return { name: t("Coordinates.Title"), type: "coordinates" };
        case "play":
            return { name: t("Home.NewGame"), type: "play" };
    }
}

/** Whether an open tab is the trainer's: a puzzle tab without a source is the offline one. */
function isTrainerTab(tab: Tab, wanted: Omit<Tab, "value" | "gameOrigin">): boolean {
    if (tab.type !== wanted.type) return false;
    return wanted.type !== "puzzles" || (tab.puzzleSource ?? "offline") === wanted.puzzleSource;
}

/** The answer of a call its deadline or the turn stopped, as the other handlers give it. */
const stopped = () => error("tooSlow");

/**
 * Shows what the Coach names (d-20261220-20): in the tab that already shows it, or in a new tab.
 * No other tab's content is replaced and no dialog is waited for. The call's cancellation is
 * checked right before Studio acts and is passed to the helpers that read before they open a tab;
 * an open already under way when the call times out may still finish.
 */
export async function openInStudio(
    atoms: Atoms,
    target: StudioTarget,
    signal: AbortSignal,
    fileOf: (handle: FileWorkspaceHandle) => Promise<FileMetadata | null>,
): Promise<PersonalToolOutcome> {
    const host = atoms.get(coachToolHostAtom);
    if (!host) return error("unavailable");
    const setTabs: SetTabs = (update, activeTab, onSaved) =>
        atoms.set(tabsAtom, update, activeTab, onSaved);
    const toBoard = () => host.navigate({ to: "/" });
    switch (target.kind) {
        case "page": {
            if (signal.aborted) return stopped();
            await host.navigate(PAGE_ROUTES[target.page]);
            return ok(`The ${target.page} page is shown.`);
        }
        case "trainer": {
            const tab = trainerTab(target.trainer);
            const closing = atoms.get(closingTabsAtom);
            const shown = atoms
                .get(tabsAtom)
                .find((candidate) => !closing.has(candidate.value) && isTrainerTab(candidate, tab));
            if (signal.aborted) return stopped();
            const tabId = shown
                ? atoms.set(activeTabAtom, shown.value)
                    ? shown.value
                    : null
                : await createTab({ tab, setTabs, store: atoms, signal });
            if (!tabId) return signal.aborted ? stopped() : error("unconfirmed");
            await toBoard();
            return ok(`The ${target.trainer} trainer is shown${shown ? " in its open tab" : ""}.`);
        }
        case "game": {
            if (signal.aborted) return stopped();
            const found = await tauri.getDbGame(target.database, target.gameId, null, { signal });
            if (signal.aborted) return stopped();
            if (found.kind === "missing") return error("unknownTarget");
            // The origin a fresh open gives the tab, so a linked collection's game is found in
            // its file's tab, as the Coach page's own open finds it.
            const stored: DatabaseGameOrigin = {
                kind: "database",
                database: target.database,
                gameId: target.gameId,
            };
            let origin: GameOrigin = stored;
            try {
                ({ origin } = await storedGameOrigin(stored, found.game, signal));
            } catch (cause) {
                if (isCancelled(cause, signal)) return stopped();
                // Any other failure opens as before: the open path asks the same and reports its
                // own failure.
            }
            // The move named, at its own moment of the game: a position the game repeats lands on
            // that move, not its first occurrence. On the open tab's own tree when the game is
            // already open there, otherwise on the stored game's tree.
            let landing: FocusLanding | null = null;
            let missing: "openTab" | "storedGame" | null = null;
            if (target.fen) {
                const { fen } = target;
                const boardState = getBoardState(fen);
                const locate = (root: TreeNode) => locatePositionAt(root, fen, rootHalfMoves(fen));
                let path = locateInOpenTab(atoms, origin, locate);
                const shown = path;
                if (shown === undefined) {
                    try {
                        path = locate(
                            (await databaseGameToTree(found.game, undefined, { signal })).root,
                        );
                    } catch (cause) {
                        if (isCancelled(cause, signal)) return stopped();
                        throw cause;
                    }
                }
                if (path) landing = { path, boardState };
                // A position the game no longer has: it is shown as it is.
                else missing = shown === null ? "openTab" : "storedGame";
            }
            if (signal.aborted) return stopped();
            const result = await activateOrOpenTab({
                store: atoms,
                origin,
                landing,
                open: () =>
                    openDatabaseGame({
                        game: found.game,
                        database: target.database,
                        setTabs,
                        addRecentFile: (entry) => atoms.set(addRecentFileAtom, entry),
                        store: atoms,
                        signal,
                    }),
                navigateToBoard: toBoard,
                signal,
            });
            return opened(
                result,
                signal,
                missing === "openTab"
                    ? "The game is shown in its open tab, which no longer has that position."
                    : missing === "storedGame"
                      ? "The game is shown; it no longer has that position."
                      : "The game is shown.",
            );
        }
        case "repertoireFile":
        case "practice":
        case "chapter": {
            const file = await fileOf(target.file);
            if (!file) return error("unknownTarget");
            if (target.kind === "chapter") {
                if (target.gameNumber >= file.numGames) return error("unknownTarget");
                if (signal.aborted) return stopped();
                const result = await activateOrOpenTab({
                    store: atoms,
                    origin: { kind: "file", file, gameNumber: target.gameNumber },
                    landing: null,
                    open: () =>
                        openFile(file, setTabs, {
                            gameNumber: target.gameNumber,
                            store: atoms,
                            signal,
                        }),
                    navigateToBoard: toBoard,
                    signal,
                });
                return opened(result, signal, `"${file.name}" is shown at that chapter.`);
            }
            if (signal.aborted) return stopped();
            // A repertoire file opens as its tree, in the tree tab it already has.
            let tabId: string | null;
            try {
                tabId = await openFile(file, setTabs, {
                    store: atoms,
                    signal,
                    ...(target.kind === "practice" ? { panel: "practice" as const } : {}),
                });
            } catch (cause) {
                if (isCancelled(cause, signal)) return stopped();
                throw cause;
            }
            if (!tabId) return signal.aborted ? stopped() : error("unconfirmed");
            if (target.kind === "practice") {
                atoms.set(practiceStartRequestFamily(tabId), { whole: true });
            }
            await toBoard();
            return ok(
                target.kind === "practice"
                    ? `"${file.name}" is shown and its practice starts.`
                    : `"${file.name}" is shown.`,
            );
        }
    }
}

/** The answer to an open through `activateOrOpenTab`; a failure is logged with its cause. */
function opened(
    result: OpenReviewedGameResult,
    signal: AbortSignal,
    text: string,
): PersonalToolOutcome {
    if (result.status === "opened") return ok(text);
    if (signal.aborted || result.status === "cancelled") return stopped();
    if (result.status === "failed") {
        warnSafely(
            `personal Coach: open_in_studio failed: ${normalizeError(result.error).message}`,
        );
    }
    return error("unconfirmed");
}

/** A preference's stored value: read while subscribed, so an atom no view holds reads its store. */
export function readStored<T>(atoms: Atoms, atom: Atom<T>): T {
    const stop = atoms.sub(atom, () => {});
    try {
        return atoms.get(atom);
    } finally {
        stop();
    }
}

const shown = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/**
 * Reads every setting of the closed list with its allowed values, or changes one and says its
 * value before and after, as stored. Settings are not in the Coach's change log.
 */
export function studioSettings(
    atoms: Atoms,
    request: StudioSettingsRequest,
    signal: AbortSignal,
): PersonalToolOutcome {
    if (request.action === "read") {
        const lines = Object.entries(STUDIO_SETTINGS).map(
            ([key, setting]) =>
                `${key}: ${shown(readStored(atoms, setting.atom))} (${setting.allowed})`,
        );
        return ok(lines.join("\n"));
    }
    const setting = STUDIO_SETTINGS[request.key];
    if (!setting) return error("settingUnavailable");
    const value = setting.parse(request.value);
    if (value === undefined) return error("invalidValue");
    if (signal.aborted) return stopped();
    const stored = storePreference(atoms, setting.atom, value);
    if (!stored) return error("notStored");
    return ok(`${request.key}: ${shown(stored.before)} -> ${shown(stored.after)}`);
}

/**
 * Writes a stored preference and reads it back: its value before and after, or `null` when it was
 * not stored as given, and the preference holds its stored value again.
 */
export function storePreference<T>(
    atoms: Atoms,
    atom: WritableAtom<T, [T], unknown>,
    value: T,
): { before: T; after: T } | null {
    const before = readStored(atoms, atom);
    // The preference's storage keeps a failed write to itself, and a preference a view holds reads
    // back from memory: the write's own failure is what says it was not stored.
    const failures = preferenceSaveFailures();
    atoms.set(atom, value);
    const after = preferenceSaveFailures() === failures ? readStored(atoms, atom) : undefined;
    if (after === undefined || JSON.stringify(after) !== JSON.stringify(value)) {
        // The atom takes the value in memory before its storage refuses it: it goes back to the
        // stored value, so Studio shows what the answer says, that nothing was changed.
        atoms.set(atom, before);
        return null;
    }
    return { before, after };
}
