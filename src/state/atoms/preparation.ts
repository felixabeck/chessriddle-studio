/** In-memory opponent preparation state and per-tab preparation views. */
import { atom } from "jotai";
import type { PositionStats } from "@/bindings";
import type { OpponentPeriod } from "@/state/opponentLinks";
import type { IndexedRepertoireFile } from "@/state/repertoireIndex";
import type {
    PreparationGames,
    PreparationMinGames,
    PreparationPeriod,
    PreparationSource,
    PreparationViews,
} from "@/utils/opponentPreparation";
import type { PreparationScope } from "@/utils/preparationRun";
import type { DefenceChoices, PreparationTicks } from "@/utils/preparationGraph";
import type { TreeStatistics } from "@/utils/repertoire";
import type { PracticeTrainMinutes } from "./practice";
import { tabAtomFamily } from "./tabFamilies";
import type { PreparationColor } from "@/utils/preparationNotation";

/** Identity fields that determine whether a stored preparation matches the current selection. */
export type PreparationIdentity = {
    workspaceKey: string;
    cardDatabaseKey: string;
    playerId: number;
    onlineSource: { fileKey: string; playerId: number } | null;
    opponentColor: PreparationColor;
    period: PreparationPeriod;
    /**
     * `trainingPauseRevisionAtom` when the repertoire was read: a pause or resume since makes the
     * stored preparation stale, so it is computed again without the paused chapters.
     */
    pauseRevision: number;
};

/**
 * What a preparation was computed from. A kept one whose inputs changed is computed again under the
 * same identity and id, and is shown until then. `null` where the content could not be told.
 */
export type PreparationInputs = {
    /** `RepertoireSnapshot.signature`, paused chapters included. */
    repertoireSignature: string | null;
    /** `preparationDatabasesKey` of the searched databases, read before the search. */
    databases: string | null;
};

type DatabaseContentRevision = readonly [generation: string | null, writes: number];

/** The content of the searched databases; `null` when one of them could not be told. */
export function preparationDatabasesKey(
    otb: DatabaseContentRevision | null,
    /** `undefined` without online games. */
    online: DatabaseContentRevision | null | undefined,
): string | null {
    if (otb === null || online === null) return null;
    return JSON.stringify([otb, online ?? "none"]);
}

/**
 * The general frequencies of a preparation's positions; only counted ones are used. `key` names
 * the reference database and its state they are asked of; a pending one has none while the
 * database itself is still being checked.
 */
export type PreparationReference =
    | { status: "none" | "failed" }
    | { status: "pending"; key?: string }
    | { status: "ready"; key: string; counts: TreeStatistics };

/** Canonical string key for comparing preparation identities. */
export function preparationIdentityKey(identity: PreparationIdentity): string {
    const online = identity.onlineSource
        ? `${identity.onlineSource.fileKey}:${identity.onlineSource.playerId}`
        : "none";
    const period = identity.period === null ? "all" : String(identity.period);
    return [
        identity.workspaceKey,
        identity.cardDatabaseKey,
        String(identity.playerId),
        online,
        identity.opponentColor,
        period,
        String(identity.pauseRevision),
    ].join("\0");
}

/**
 * The single in-memory opponent preparation result. Bounded by the repertoire index bounds; a new
 * identity replaces it and a webview reload discards it.
 */
export type StoredOpponentPreparation = {
    /** Stays when changed inputs are computed again, so open repertoire tabs keep their view. */
    id: string;
    identityKey: string;
    inputs: PreparationInputs;
    cardDatabaseKey: string;
    playerId: number;
    opponentName: string;
    opponentColor: PreparationColor;
    /** The searched period: what "auto" came to, else the chosen one. */
    period: OpponentPeriod;
    requestedPeriod: PreparationPeriod;
    /** As chosen; without online games the views fall back to the database's own. */
    source: PreparationSource;
    minGames: PreparationMinGames;
    /** The user's moves where the repertoire holds several. */
    choices: DefenceChoices;
    /** What the user ticked and unticked. */
    ticks: PreparationTicks;
    /** The general frequencies the likelihoods lean on. */
    reference: PreparationReference;
    /** Derived from `stats`, `games`, `files`, `minGames`, `choices` and `reference`. */
    views: PreparationViews;
    /**
     * The fetched statistics the views were derived from, kept so a new minimum needs no new
     * search. Bounded by the request: one entry per requested position, replaced with the
     * preparation.
     */
    stats: {
        otb: ReadonlyMap<string, readonly PositionStats[]>;
        online: ReadonlyMap<string, readonly PositionStats[]> | null;
    };
    /**
     * His games the transpositions were found in, kept for the same reason. Bounded by the search:
     * at most 500 games of at most `OPPONENT_GAME_PLIES` moves per source.
     */
    games: PreparationGames;
    /** What is trained after the opponent's own lines; the folded notation follows it too. */
    scope: PreparationScope;
    /** How long a training lasts. */
    minutes: PracticeTrainMinutes;
    /**
     * Repertoire snapshot files this preparation was matched against (reference, not a copy). Every
     * search brings its own array, so it also tells one search's result from the next one's.
     */
    files: readonly IndexedRepertoireFile[];
    partial: boolean;
    onlineFailed: boolean;
};

export const opponentPreparationAtom = atom<StoredOpponentPreparation | null>(null);

/** The colour a player card opened from elsewhere starts its Preparation tab on; taken once. */
export const preparationColorRequestAtom = atom<{
    cardDatabaseKey: string;
    playerId: number;
    opponentColor: PreparationColor;
} | null>(null);

/** One-shot landing target consumed when the chapter's tree is shown in `BoardAnalysis`. */
export type PreparationLanding = {
    path: number[];
    boardState: string;
};

/** Tab-scoped preparation view state, disposed with the tab via `tabAtomFamily`. */
export type TabPreparationView = {
    preparationId: string;
    landing: PreparationLanding | null;
    showAllLines: boolean;
};

export const tabPreparationViewFamily = tabAtomFamily((_tabId: string) =>
    atom<TabPreparationView | null>(null),
);
