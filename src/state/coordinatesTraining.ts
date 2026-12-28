import { INITIAL_FEN, EMPTY_BOARD_FEN } from "chessops/fen";
import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import type {
    AccountError,
    AccountStatus,
    CoordinatesMode,
    CoordinatesSubmission,
    PracticeSessionStart,
    TrainingSide,
} from "@/bindings";
import { ChessRiddleCommandError } from "@/platform/chessriddle";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
    MAX_RECORDED_MS,
    isAnotherDaysTraining,
    practiceSessionRecorder,
    type PracticeSessionRecorder,
} from "@/utils/coach/practiceSessionRecorder";
import { registerTabDisposer } from "./atoms/tabFamilies";
import { type CoordinateSquare, randomSquare, squareChoices } from "./coordinateSquares";
import { createZodStorage } from "./utils";

/** The website keeps and compares the scores of rounds of this length only. */
export const STANDARD_ROUND_SECONDS = 30;
/** How long the right answer stays in view before the next square. */
export const REVEAL_MS = 1000;
/** A new set of names takes no answer for this long, so a double click is not one. */
export const CHOICE_REARM_MS = 250;
/** How long a clicked square stays coloured. */
export const FLASH_MS = 700;
/** The wrong clicks after which the square is shown. */
const CLICKS_BEFORE_REVEAL = 2;
const CLOCK_INTERVAL_MS = 100;
const COORDINATES_SUBJECT = "Coordinates";

export const coordinatesSettingsSchema = z
    .object({
        mode: z.enum(["findSquare", "nameSquare"]),
        side: z.enum(["white", "black"]),
        timed: z.boolean(),
        showCoordinates: z.boolean(),
        showPieces: z.boolean(),
    })
    .strict();

export type CoordinatesSettings = z.infer<typeof coordinatesSettingsSchema>;

/** The last choices in the Coordinates tab; nothing else of the trainer reaches web storage. */
export const coordinatesSettingsAtom = atomWithStorage<CoordinatesSettings>(
    "coordinates-training",
    {
        mode: "findSquare",
        side: "white",
        timed: true,
        showCoordinates: true,
        showPieces: true,
    },
    createZodStorage(coordinatesSettingsSchema, localStorage),
    { getOnInit: true },
);

/** Everything a round is played with; a training plan can set it without the tab's choices. */
export type CoordinatesRoundConfig = {
    mode: CoordinatesMode;
    side: TrainingSide;
    /** The round's length, or null for a round that ends with Stop. */
    seconds: number | null;
    showCoordinates: boolean;
    showPieces: boolean;
};

export function roundConfig({ timed, ...settings }: CoordinatesSettings): CoordinatesRoundConfig {
    return { ...settings, seconds: timed ? STANDARD_ROUND_SECONDS : null };
}

export function coordinatesBoardFen(showPieces: boolean): string {
    return showPieces ? INITIAL_FEN : EMPTY_BOARD_FEN;
}

export type CoordinatesRound = {
    config: CoordinatesRoundConfig;
    target: CoordinateSquare;
    score: number;
    /** Wrong answers; one square can take several. */
    mistakes: number;
    /** The different squares answered wrong, in order. */
    missed: readonly CoordinateSquare[];
    /** The last answer was wrong and the square is still asked for. */
    wrong: boolean;
    /** The right answer is in view; the next square follows. */
    revealed: boolean;
    /** Name: the names offered, and the wrong one that was picked. */
    choices: readonly CoordinateSquare[];
    picked: CoordinateSquare | null;
    /** Find: the square clicked last, while it stays coloured. */
    flash: { square: CoordinateSquare; correct: boolean } | null;
    /** The last answer for a screen reader; `count` tells two equal ones apart. */
    answer: { correct: boolean; solution: CoordinateSquare | null; count: number } | null;
    /** The seconds shown: left in a timed round, played in one without a limit. */
    clock: number;
};

export type CoordinatesResult = {
    timed: boolean;
    score: number;
    mistakes: number;
    /** The website answered that this round is the account's best. */
    newRecord: boolean;
    /** The round's id on the account; null when it is not a round the website keeps. */
    attemptId: string | null;
};

/** A finished round the account did not take. */
export type UnsavedRound = {
    submission: CoordinatesSubmission;
    /** The website's id of the account it was played with; null when that was not known. */
    userId: string | null;
};

/** Why rounds are unsaved: the account's own refusal, or their account is not the connected one. */
export type CoordinatesSaveError = AccountError | "ownerNotConnected";

export type CoordinatesSession = {
    round: CoordinatesRound | null;
    result: CoordinatesResult | null;
    /** The account's best scores; null while unknown or without one. */
    best: Record<CoordinatesMode, number | null>;
    /** No ChessRiddle account is connected, so rounds stay on this computer. */
    disconnected: boolean;
    saving: boolean;
    /** Finished rounds the account did not take. They are kept until Retry or the tab closes. */
    unsaved: readonly UnsavedRound[];
    saveError: CoordinatesSaveError | null;
};

type CoordinatesApi = Pick<typeof tauri, "chessriddleAccount" | "chessriddleCoordinatesSubmit">;

type Entry = {
    state: CoordinatesSession;
    listeners: Set<() => void>;
    /** Monotonic times of the running round. */
    startedAt: number;
    deadline: number | null;
    choicesShownAt: number;
    /** Wrong clicks on the current square. */
    wrongClicks: number;
    clock: ReturnType<typeof setInterval> | null;
    reveal: ReturnType<typeof setTimeout> | null;
    flash: ReturnType<typeof setTimeout> | null;
    /** The account read whose answer is still wanted; a newer read replaces it. */
    refresh: symbol | null;
    /** The website's id of the account that read found; null while it is not known. */
    userId: string | null;
    /** The records saved since that read began, which its answer may not know yet. */
    fresh: Partial<Record<CoordinatesMode, number>>;
    saves: number;
    /** The tab's record for the Coach, minted with its first finished round. */
    record: PracticeSessionStart | null;
    /** When the last round of `record` ended. */
    recordedAt: number | null;
    /** The training session's record the running round belongs to; null for the tab's own. */
    runRecord: PracticeSessionStart | null;
};

type CoordinatesEnvironment = {
    random: () => number;
    /** A monotonic clock: changing the computer's time cannot lengthen a round. */
    now: () => number;
    /** The time of day a finished round is saved with. */
    date: () => number;
    id: () => string;
};

const BROWSER: CoordinatesEnvironment = {
    random: Math.random,
    now: () => performance.now(),
    date: Date.now,
    id: () => crypto.randomUUID(),
};

export function initialCoordinatesSession(): CoordinatesSession {
    return {
        round: null,
        result: null,
        best: { findSquare: null, nameSquare: null },
        disconnected: false,
        saving: false,
        unsaved: [],
        saveError: null,
    };
}

/**
 * The rounds of the Coordinates tabs, in memory per tab. A round needs neither the account nor the
 * network; its result goes to the Coach's practice sessions and, for a standard round with a
 * connected account, to the website.
 */
export function createCoordinatesSessions(
    api: CoordinatesApi,
    recorder: Pick<PracticeSessionRecorder, "append" | "end"> = practiceSessionRecorder,
    { random, now, date, id }: CoordinatesEnvironment = BROWSER,
) {
    const entries = new Map<string, Entry>();
    const ensure = (tabId: string) => {
        let entry = entries.get(tabId);
        if (!entry) {
            entry = {
                state: initialCoordinatesSession(),
                listeners: new Set(),
                startedAt: 0,
                deadline: null,
                choicesShownAt: 0,
                wrongClicks: 0,
                clock: null,
                reveal: null,
                flash: null,
                refresh: null,
                userId: null,
                fresh: {},
                saves: 0,
                record: null,
                recordedAt: null,
                runRecord: null,
            };
            entries.set(tabId, entry);
        }
        return entry;
    };
    const publish = (entry: Entry, patch: Partial<CoordinatesSession>) => {
        entry.state = { ...entry.state, ...patch };
        for (const listener of entry.listeners) listener();
    };
    const publishRound = (entry: Entry, patch: Partial<CoordinatesRound>) => {
        const { round } = entry.state;
        if (round) publish(entry, { round: { ...round, ...patch } });
    };

    const clearReveal = (entry: Entry) => {
        if (entry.reveal !== null) clearTimeout(entry.reveal);
        entry.reveal = null;
    };
    const clearTimers = (entry: Entry) => {
        clearReveal(entry);
        if (entry.clock !== null) clearInterval(entry.clock);
        if (entry.flash !== null) clearTimeout(entry.flash);
        entry.clock = null;
        entry.flash = null;
    };

    const save = async (entry: Entry, finished: UnsavedRound) => {
        const { submission } = finished;
        entry.saves += 1;
        publish(entry, { saving: true });
        let patch: Partial<CoordinatesSession> = {};
        try {
            const { newRecord } = await api.chessriddleCoordinatesSubmit(submission);
            const { best, result } = entry.state;
            const { mode, score } = submission;
            if (newRecord) entry.fresh[mode] = Math.max(score, entry.fresh[mode] ?? 0);
            patch = {
                disconnected: false,
                // Two saves can overlap, and the lower one may answer last.
                ...(newRecord && {
                    best: { ...best, [mode]: Math.max(score, best[mode] ?? 0) },
                }),
                ...(newRecord &&
                    result?.attemptId === submission.attemptId && {
                        result: { ...result, newRecord },
                    }),
            };
        } catch (cause) {
            const code = new ChessRiddleCommandError(cause).code;
            // Without an account, or in a build without the connection, a round is simply not saved.
            if (code === "notConnected") patch = { disconnected: true };
            // The same round would be refused again, so there is nothing to retry.
            else if (code === "invalidRequest")
                warnSafely(`Coordinates round ${submission.attemptId} was refused by the account`);
            else if (code !== "unavailable")
                patch = { unsaved: [...entry.state.unsaved, finished], saveError: code };
        }
        entry.saves -= 1;
        publish(entry, { ...patch, saving: entry.saves > 0 });
    };

    /** The connected account's id, and why the rounds of any other account cannot be sent now. */
    const connectedUser = async (): Promise<{
        userId: string | null;
        reason: CoordinatesSaveError;
    }> => {
        try {
            const status = await api.chessriddleAccount();
            if (status.status === "statusUnreadable") return { userId: null, reason: status.error };
            const userId = status.status === "connected" ? status.account.user_id : null;
            return { userId, reason: "ownerNotConnected" };
        } catch (cause) {
            return { userId: null, reason: new ChessRiddleCommandError(cause).code };
        }
    };

    const endRecord = (entry: Entry) => {
        if (entry.record) recorder.end(entry.record.id);
        entry.record = null;
        entry.recordedAt = null;
    };

    /** Ends the running round and, unless it is thrown away, hands its result on. */
    const end = (entry: Entry, keep: boolean) => {
        const { round } = entry.state;
        if (!round) return;
        clearTimers(entry);
        if (!keep) {
            publish(entry, { round: null });
            return;
        }
        const { config, score, mistakes, missed } = round;
        const finishedAt = date();
        // A round nobody answered says nothing about the player.
        const played = score + mistakes > 0;
        const standard = config.seconds === STANDARD_ROUND_SECONDS;
        const attemptId = played && standard ? id() : null;
        publish(entry, {
            round: null,
            result: {
                timed: config.seconds !== null,
                score,
                mistakes,
                newRecord: false,
                attemptId,
            },
        });
        if (!played) return;
        if (!entry.runRecord && isAnotherDaysTraining(entry.recordedAt, finishedAt))
            endRecord(entry);
        entry.recordedAt = finishedAt;
        entry.record ??= entry.runRecord ?? {
            id: id(),
            surface: "coordinates",
            subject: COORDINATES_SUBJECT,
        };
        void recorder.append(entry.record, {
            exercise: config.mode,
            fen: coordinatesBoardFen(config.showPieces),
            result: "finished",
            moves: [],
            retries: 0,
            hint: false,
            solutionShown: false,
            responseMs: Math.min(
                MAX_RECORDED_MS,
                config.seconds === null
                    ? Math.round(now() - entry.startedAt)
                    : config.seconds * 1000,
            ),
            at: finishedAt,
            round: { ...config, score, mistakes, missed: [...missed] },
        });
        if (attemptId !== null)
            void save(entry, {
                submission: { mode: config.mode, score, attemptId, finishedAt },
                userId: entry.userId,
            });
    };

    /**
     * Whether the round's time is over, which ends it. The clock looks only now and then, and
     * hardly at all in a hidden window, so every answer asks for itself.
     */
    const endIfExpired = (entry: Entry) => {
        if (entry.deadline === null || now() < entry.deadline) return false;
        end(entry, true);
        return true;
    };

    const shownClock = (entry: Entry) =>
        entry.deadline === null
            ? Math.floor((now() - entry.startedAt) / 1000)
            : Math.max(0, Math.ceil((entry.deadline - now()) / 1000));

    const tick = (entry: Entry) => {
        if (!entry.state.round || endIfExpired(entry)) return;
        const clock = shownClock(entry);
        if (clock !== entry.state.round.clock) publishRound(entry, { clock });
    };

    /** What changes with a new square to ask for. */
    const asking = (entry: Entry, mode: CoordinatesMode, target: CoordinateSquare) => {
        entry.wrongClicks = 0;
        entry.choicesShownAt = now();
        return {
            target,
            wrong: false,
            revealed: false,
            picked: null,
            choices: mode === "nameSquare" ? squareChoices(target, random) : [],
        };
    };
    const nextSquare = (entry: Entry, round: CoordinatesRound) =>
        asking(entry, round.config.mode, randomSquare(random, round.target));

    const revealThenNext = (entry: Entry) => {
        clearReveal(entry);
        entry.reveal = setTimeout(() => {
            entry.reveal = null;
            const { round } = entry.state;
            if (round && !endIfExpired(entry)) publishRound(entry, nextSquare(entry, round));
        }, REVEAL_MS);
    };

    const right = (entry: Entry, round: CoordinatesRound): Partial<CoordinatesRound> => ({
        ...nextSquare(entry, round),
        score: round.score + 1,
        answer: { correct: true, solution: null, count: (round.answer?.count ?? 0) + 1 },
    });
    const wrong = (round: CoordinatesRound, revealed: boolean): Partial<CoordinatesRound> => ({
        wrong: true,
        revealed,
        mistakes: round.mistakes + 1,
        missed: round.missed.includes(round.target)
            ? round.missed
            : [...round.missed, round.target],
        answer: {
            correct: false,
            solution: revealed ? round.target : null,
            count: (round.answer?.count ?? 0) + 1,
        },
    });

    const leave = (entry: Entry) => end(entry, entry.state.round?.config.seconds === null);

    return {
        get: (tabId: string) => entries.get(tabId)?.state,
        subscribe(tabId: string, listener: () => void) {
            const { listeners } = ensure(tabId);
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        /** Reads the account's best scores, and whether there is an account at all. */
        async refresh(tabId: string) {
            const entry = ensure(tabId);
            const read = Symbol("coordinates account");
            entry.refresh = read;
            entry.userId = null;
            entry.fresh = {};
            let status: AccountStatus;
            try {
                status = await api.chessriddleAccount();
            } catch {
                // The scores are an extra: a round is played and saved without them.
                return;
            }
            if (entries.get(tabId) !== entry || entry.refresh !== read) return;
            // A failed read says nothing about the scores shown so far.
            if (status.status === "statusUnreadable") return;
            if (status.status !== "connected") {
                publish(entry, {
                    disconnected: status.status === "disconnected",
                    best: initialCoordinatesSession().best,
                });
                return;
            }
            const { account } = status;
            entry.userId = account.user_id;
            const newest = (mode: CoordinatesMode, stored: number | null) =>
                Math.max(stored ?? 0, entry.fresh[mode] ?? 0) || null;
            publish(entry, {
                disconnected: false,
                best: {
                    findSquare: newest("findSquare", account.best_find_square_score),
                    nameSquare: newest("nameSquare", account.best_name_square_score),
                },
            });
        },
        /** A round of a training session goes into that session's `record` for the Coach. */
        start(
            tabId: string,
            config: CoordinatesRoundConfig,
            record: PracticeSessionStart | null = null,
        ) {
            const entry = ensure(tabId);
            if (entry.state.round) return;
            entry.runRecord = record;
            entry.startedAt = now();
            entry.deadline =
                config.seconds === null ? null : entry.startedAt + config.seconds * 1000;
            publish(entry, {
                result: null,
                round: {
                    ...asking(entry, config.mode, randomSquare(random)),
                    config,
                    score: 0,
                    mistakes: 0,
                    missed: [],
                    flash: null,
                    answer: null,
                    clock: config.seconds ?? 0,
                },
            });
            entry.clock = setInterval(() => tick(entry), CLOCK_INTERVAL_MS);
        },
        /** Find: a click on a square. */
        click(tabId: string, square: CoordinateSquare) {
            const entry = entries.get(tabId);
            const round = entry?.state.round;
            if (!entry || round?.config.mode !== "findSquare" || endIfExpired(entry)) return;
            clearReveal(entry);
            const correct = square === round.target;
            if (!correct) entry.wrongClicks += 1;
            const revealed = !correct && entry.wrongClicks >= CLICKS_BEFORE_REVEAL;
            publishRound(entry, {
                ...(correct ? right(entry, round) : wrong(round, revealed)),
                flash: { square, correct },
            });
            if (entry.flash !== null) clearTimeout(entry.flash);
            entry.flash = setTimeout(() => {
                entry.flash = null;
                publishRound(entry, { flash: null });
            }, FLASH_MS);
            if (revealed) revealThenNext(entry);
        },
        /** Name: one of the names offered. */
        choose(tabId: string, choice: CoordinateSquare) {
            const entry = entries.get(tabId);
            const round = entry?.state.round;
            if (!entry || round?.config.mode !== "nameSquare" || endIfExpired(entry)) return;
            if (round.revealed || now() - entry.choicesShownAt < CHOICE_REARM_MS) return;
            if (choice === round.target) {
                publishRound(entry, right(entry, round));
                return;
            }
            publishRound(entry, { ...wrong(round, true), picked: choice });
            revealThenNext(entry);
        },
        /** Ends a round without a time limit and shows its result. */
        stop(tabId: string) {
            const entry = entries.get(tabId);
            if (entry?.state.round?.config.seconds === null) end(entry, true);
        },
        /** Throws a timed round away. */
        abort(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) end(entry, false);
        },
        /**
         * The tab is no longer in view. A timed round is thrown away, as when the website's page is
         * left; one without a limit ends as with Stop.
         */
        leave(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) leave(entry);
        },
        /**
         * Sends the rounds again that the account did not take, each under its own id. A round goes
         * only to the account it was played with; the others wait until that one is connected.
         */
        async retry(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry || entry.state.unsaved.length === 0) return;
            const rounds = entry.state.unsaved;
            publish(entry, { unsaved: [], saveError: null });
            const { userId, reason } = await connectedUser();
            if (entries.get(tabId) !== entry) return;
            const mayBeSent = (round: UnsavedRound) =>
                round.userId === null || round.userId === userId;
            const waiting = rounds.filter(mayBeSent);
            const held = rounds.filter((round) => !mayBeSent(round));
            // The first failure ends the attempt: the rest would meet the same one.
            while (waiting.length > 0 && entry.state.unsaved.length === 0) {
                await save(entry, waiting.shift()!);
                if (entries.get(tabId) !== entry) return;
            }
            if (waiting.length > 0 || held.length > 0)
                publish(entry, {
                    unsaved: [...held, ...entry.state.unsaved, ...waiting],
                    saveError: entry.state.saveError ?? reason,
                });
        },
        /** Forgets the last result, so that a training session's next round starts fresh. */
        clearResult(tabId: string) {
            const entry = ensure(tabId);
            leave(entry);
            publish(entry, { result: null });
        },
        /** The rounds so far are one finished record for the Coach; the next one opens another. */
        endRecord(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) endRecord(entry);
        },
        remove(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry) return;
            leave(entry);
            endRecord(entry);
            entry.listeners.clear();
            entries.delete(tabId);
        },
    };
}

export const coordinatesSessions = createCoordinatesSessions({
    chessriddleAccount: () => tauri.chessriddleAccount(),
    chessriddleCoordinatesSubmit: (request) => tauri.chessriddleCoordinatesSubmit(request),
});

registerTabDisposer((tabId) => coordinatesSessions.remove(tabId));
