/** Per-tab board view and panel state. */
import type { Color } from "chessops";
import { atom, getDefaultStore, type SetStateAction, type WritableAtom } from "jotai";
import type { ReportGoMode } from "@/state/reportSettings";
import type { MoveSquares } from "@/utils/chessops";
import { isRepertoireTab } from "@/utils/tabFiles";
import {
    defaultPanelTabAtom,
    defaultRepertoirePanelTabAtom,
    hidePreviewMovesAtom,
} from "./preferences";
import { tabAtomFamily } from "./tabFamilies";
import { currentTabAtom, tabsAtom } from "./tabs";

export const evalOpenFamily = tabAtomFamily((_tab: string) => atom(true));

export const evalBarDisplayFamily = tabAtomFamily((_tab: string) => atom<"cp" | "wdl">("cp"));

export const invisibleFamily = tabAtomFamily((_tab: string) => atom(false));

/**
 * A repertoire tree tab's board turned for viewing (f-20261212-08): the board shows the other side
 * while the tree keeps the repertoire's colour, which practice and the panels read.
 */
export const boardTurnedFamily = tabAtomFamily((_tab: string) => atom(false));

/**
 * The views of the Repertoire panel: the tree, the file's games (O9) or, on a tree tab only, its
 * folders (O10). A tab of one game has the first two.
 */
export type RepertoireView = "tree" | "games" | "folders";

/** A tab's view of its repertoire (f-20261212-08, O9): kept while the tab lives, not stored. */
export const repertoireViewFamily = tabAtomFamily((_tab: string) => atom<RepertoireView>("tree"));

/** Whether a tab's Games view lists only the games that hold the board's position; not stored. */
export const repertoirePositionFilterFamily = tabAtomFamily((_tab: string) => atom(false));

export const showCommentsFamily = tabAtomFamily((_tab: string) => atom(true));

export const showVariationsFamily = tabAtomFamily((_tab: string) => atom(true));

export const showDiagramsFamily = tabAtomFamily((_tab: string) => atom(true));

/**
 * A board's selected strip tab. Until one is chosen, a repertoire board (whether opened, restored
 * or a new chapter draft) shows the default panel for repertoires, a board with a chess book its
 * Book panel (opened or restored), and every other board the default panel. Both settings count as
 * they stood when the board's atom was created (the app runs on the default store); later setting
 * changes leave existing boards where they are.
 */
export const tabFamily = tabAtomFamily((tabId: string) => {
    const defaultPanel = getDefaultStore().get(defaultPanelTabAtom);
    const defaultRepertoirePanel = getDefaultStore().get(defaultRepertoirePanelTabAtom);
    const chosen = atom<string | null>(null);
    const selected: WritableAtom<string, [SetStateAction<string>], void> = atom(
        (get) => {
            const picked = get(chosen);
            if (picked !== null) return picked;
            const tab = get(tabsAtom).find((candidate) => candidate.value === tabId);
            if (isRepertoireTab(tab)) return defaultRepertoirePanel;
            return tab?.book ? "book" : defaultPanel;
        },
        (get, set, update: SetStateAction<string>) =>
            set(chosen, typeof update === "function" ? update(get(selected)) : update),
    );
    return selected;
});

/**
 * When the hide-preview-moves preference is on, the tab starts with its moves hidden. A board that
 * would start on the Database or Report panel starts on Info instead: the first lists this very
 * game with its continuation, the second shows a stored review's mistakes, and both would spoil it.
 * Choosing either panel afterwards works as always.
 */
export function applyPreviewMovesHidden(store: ReturnType<typeof getDefaultStore>, tabId: string) {
    if (!store.get(hidePreviewMovesAtom)) return;
    store.set(invisibleFamily(tabId), true);
    const panel = store.get(tabFamily(tabId));
    if (panel === "database" || panel === "report") {
        store.set(tabFamily(tabId), "info");
    }
}

export const reportModalOpenFamily = tabAtomFamily((_tab: string) => atom(false));

/**
 * Transient per-tab request to focus the Annotate panel's clock field at a move path, set by a
 * double-click on a board clock. The clock field takes it once (on its next render, or on mount
 * when the request switched the panel in) and clears it either way. Never persisted; disposed
 * with the tab.
 */
export const clockEntryFocusFamily = tabAtomFamily((_tab: string) => atom<number[] | null>(null));

/**
 * Transient per-tab focus of a Game Review key moment. Never persisted; disposed with the tab.
 * The board draws the review arrows only while all four identity fields match the tab's present
 * document, position and report summary, and clears the focus once the board leaves that position.
 */
export interface ReviewFocus {
    documentId: number;
    /** Path to the position before the focused move. */
    path: number[];
    /** Full FEN of the position before the focused move. */
    fen: string;
    /** `summary.createdAt` of the report summary this focus was made under, or `null` when none. */
    summaryCreatedAt: number | null;
    /** Played move in SAN from the focused position. */
    playedSan: string | null;
    /** Engine's better move in SAN from the focused position, when known. */
    betterSan: string | null;
}

export interface ReviewFocusTarget {
    documentId: number;
    path: readonly number[];
    fen: string;
    summaryCreatedAt: number | null;
}

/** True only while `focus` matches the tab's present document, path, FEN and report summary. */
export function matchesReviewFocus(
    focus: ReviewFocus | null,
    present: ReviewFocusTarget,
): focus is ReviewFocus {
    if (focus === null) return false;
    if (
        focus.documentId !== present.documentId ||
        focus.fen !== present.fen ||
        focus.summaryCreatedAt !== present.summaryCreatedAt ||
        focus.path.length !== present.path.length
    ) {
        return false;
    }
    for (let i = 0; i < focus.path.length; i++) {
        if (focus.path[i] !== present.path[i]) return false;
    }
    return true;
}

export const reviewFocusFamily = tabAtomFamily((_tab: string) => atom<ReviewFocus | null>(null));

/** One mistake of a reviewed game to find a better move for, copied out of the review. */
export interface MistakeExercise {
    /** Full FEN of the position before the mistake. */
    fen: string;
    /** The squares of the move that led to `fen`, highlighted; `null` at the start of the game. */
    previousMove: MoveSquares | null;
    /** Ply of the mistake as its tree node counts it (anchored to the root FEN). */
    halfMoves: number;
    playedSan: string;
    /** The review's better line in SAN, never empty. */
    betterLine: string[];
}

/** A move tried in an exercise. Each try is its own object, which is its identity while checked. */
export interface MistakeAttempt {
    uci: string;
    san: string;
}

export type MistakePracticePhase =
    | { kind: "solving" }
    /** The engine judges the tried move; the board is locked. */
    | { kind: "checking"; attempt: MistakeAttempt }
    /** The last try was a mistake too; the next one is taken. */
    | { kind: "wrong"; attempt: MistakeAttempt }
    /** The last try got no verdict (no engine, or it failed); the next one is taken. */
    | { kind: "unchecked"; attempt: MistakeAttempt }
    | { kind: "found"; attempt: MistakeAttempt }
    | { kind: "shown" }
    | { kind: "finished" };

/**
 * "Practice mistakes" of a Game Review, shown in place of the analysis board while it runs. It is a
 * copy of the review's findings and never writes to the game. Never persisted; disposed with the
 * tab, and ignored once another game is loaded into it (`documentId`).
 */
export interface MistakePracticeSession {
    documentId: number;
    /** The review's search limit, which also judges the tries. */
    goMode: ReportGoMode;
    /** Both sides' exercises, so the other side can follow at the end. */
    exercises: Record<Color, MistakeExercise[]>;
    side: Color;
    index: number;
    phase: MistakePracticePhase;
    /** Exercises solved without showing the solution. */
    found: number;
}

export const mistakePracticeFamily = tabAtomFamily((_tab: string) =>
    atom<MistakePracticeSession | null>(null),
);

/** Maximum age of a Game Review Coach explanation request before it is dropped (D8). */
export const COACH_EXPLAIN_REQUEST_MAX_AGE_MS = 30_000;

/**
 * Transient per-tab request to the board's Coach panel, from Game Review ("Explain", the debrief)
 * or from Practice (feedback on a stored session) (O7). Never
 * persisted; disposed with the tab. At most one request per tab exists; a newer one replaces it.
 */
export interface CoachExplainRequest {
    id: string;
    documentId: number;
    /** Full FEN of the focused position (before the played move). */
    fen: string;
    /** Click time (`Date.now()`); requests older than `COACH_EXPLAIN_REQUEST_MAX_AGE_MS` are dropped. */
    clickedAt: number;
    question: string;
    /**
     * What the request asks for (step 4, K3): an explanation of a moment (the default), the
     * debrief of the reviewed game, or feedback on a stored practice session (f-20261212-03).
     */
    kind?: "explain" | "debrief" | "practiceFeedback";
    /** For a debrief: the analysis key of the moves the review was made for. */
    analysisKey?: string;
    /** For practice feedback: the stored session it is about. */
    practiceSession?: string;
}

export const coachExplainRequestFamily = tabAtomFamily((_tab: string) =>
    atom<CoachExplainRequest | null>(null),
);

export { canAddTakeawayForMove, GAME_NOTE_MAX_TAKEAWAY_MOVES_BEFORE } from "./gameNoteTakeaway";

/**
 * Lightweight takeaway request carried on `gameNoteRequestFamily` when opening the game note
 * dialog from a mainline move (Review panel "Note" or move context menu "Add takeaway"). Resolved
 * lazily inside `GameNoteModal` so the board route never statically imports `notebook.ts`.
 */
export interface GameNoteTakeawayRequest {
    /** Mainline path of the target move (`[0, ..., 0]`). */
    path: number[];
    /** Played move in SAN from the clicked node. */
    moveSan: string;
    /** FEN of the position before the clicked move. */
    beforeFen: string;
    /**
     * When opened from the Review panel's "Note" action, prefill the takeaway text with the
     * played move and (when non-null) this better move SAN. Omitted for the move context menu
     * (empty text).
     */
    reviewBetterSan?: string | null;
}

/**
 * Resolved prefilled takeaway passed from `GameNoteModal` into `GameNoteDialog`.
 */
export interface GameNotePendingTakeaway {
    /** Number of mainline moves played before this move (0 for the first move of the game). */
    movesBefore: number;
    /** Normalised FEN of the position before the move. */
    positionFen: string;
    /** Played move as SAN. */
    moveSan: string;
    /** Move label with move number as the notation shows it (e.g. `12. Nf3` or `12... Nxd5`). */
    moveLabel: string;
    /** Initial takeaway text (empty from move menu, prefilled from Review panel). */
    text: string;
}

/**
 * Transient per-tab request to open the game note dialog over an analysis board (G4). Never
 * persisted; disposed with the tab.
 */
export interface GameNoteOpenRequest {
    id: string;
    takeaway?: GameNoteTakeawayRequest;
}

export const gameNoteRequestFamily = tabAtomFamily((_tab: string) =>
    atom<GameNoteOpenRequest | null>(null),
);

export const pgnOptionsFamily = tabAtomFamily((_tab: string) =>
    atom({
        comments: true,
        glyphs: true,
        variations: true,
        extraMarkups: true,
    }),
);

/**
 * Whether the analysis board of this tab shows its tab strip hidden right now. Written by the
 * mounted `BoardAnalysis`: a stored hidden strip still shows in the stacked and too-narrow layouts.
 */
export const boardTabsHiddenFamily = tabAtomFamily((_tab: string) => atom(false));

/** The View menu offers "Show the tabs" only while the active analysis tab's strip is hidden. */
export const currentBoardTabsHiddenAtom = atom((get) => {
    const tab = get(currentTabAtom);
    return tab?.type === "analysis" && get(boardTabsHiddenFamily(tab.value));
});

/**
 * The focus of a repertoire tab's notation: the part of the tree it shows below one position.
 * Stored as the move tokens from the root and resolved against the tree on every use. View state
 * of one document: kept in memory, never persisted, ignored once the tab's `documentId` changes
 * (another chapter) and cleared by a reload from disk (`useNotationFocus`).
 */
export interface NotationFocus {
    documentId: number;
    tokens: string[];
}

export const notationFocusFamily = tabAtomFamily((_tab: string) =>
    atom<NotationFocus | null>(null),
);

/**
 * Whether the tab's repertoire notation shows its focus in Read. It does only while an opponent
 * preparation decides what is shown; otherwise Read shows the line to the current move. Written by
 * the mounted notation (`usePublishFocusShownInRead`), in memory only.
 */
export const focusShownInReadFamily = tabAtomFamily((_tab: string) => atom(false));

/**
 * One-shot request to open a tab's board at a position with the focus there. Kept for the tab and
 * consumed when its board mounts, so it also lands on a tab that was not mounted when asked.
 */
export interface FocusLanding {
    /** Where the position was found; `boardState` decides when the tree has changed since. */
    path: number[];
    boardState: string;
}

export const focusLandingFamily = tabAtomFamily((_tab: string) => atom<FocusLanding | null>(null));

/** Where a transposition jump into another chapter of a repertoire file left from. */
export interface ChapterReturn {
    fileKey: string;
    /** `fileStructureVersion` at the jump: a later one may have renumbered the chapters. */
    structure: number;
    /** The chapter the jump arrived at; the way back is offered only while the tab shows it. */
    arrivedChapter: number;
    /** The chapter the jump left, and its name. */
    leftChapter: number;
    leftName: string;
    /** The position left, then each one before it up to the chapter's start. */
    trail: FocusLanding[];
}

/** The most jumps a tab remembers the way back of; the oldest goes first. */
export const MAX_CHAPTER_RETURNS = 20;

/** A tab's transposition jumps into other chapters, the latest last; kept in memory only. */
export const chapterReturnsFamily = tabAtomFamily((_tab: string) =>
    atom<readonly ChapterReturn[]>([]),
);
