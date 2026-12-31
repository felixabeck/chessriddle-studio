import { useAtom, useAtomValue, useSetAtom, useStore as useAtomStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useHotkeys } from "@/hooks/useHotkeys";
import { Rating } from "ts-fsrs";
import { useStore } from "zustand";
import {
    classifyPracticeAnswer,
    resolvePracticeCard,
    updateCardPerformance,
} from "@/components/files/opening";
import {
    activeTabAtom,
    evalOpenFamily,
    invisibleFamily,
    practiceCompletedSummaryFamily,
    practiceGradingAtom,
    practiceMoveControllerFamily,
    practiceNewPerSessionAtom,
    practiceRunRequestFamily,
    practiceRunSummaryFamily,
    practiceSegmentProgressAtom,
    practiceSessionEndAtom,
    practiceSessionStatsFamily,
    practiceStateFamily,
    showCommentsFamily,
    type PracticeRunRequest,
    type PracticeSessionEndReason,
    type PracticeSessionStats,
} from "@/state/atoms";
import { emptyPracticeStats } from "@/state/practiceSessionStats";
import { practiceColorOf, type RepertoireDocument } from "@/state/repertoireDocument";
import type { TreeStore } from "@/state/store/tree";
import { useTabAtom } from "@/state/tabScope";
import { autoBoardPracticeFeedback } from "@/utils/coach/practiceFeedback";
import {
    isAnotherDaysTraining,
    MAX_RECORDED_MOVES,
    practiceSessionRecorder,
} from "@/utils/coach/practiceSessionRecorder";
import { backgroundHotkeyOptions, pressesFocusedControl } from "@/utils/keyboardOwnership";
import { getBoardState, type GameHeaders, type TreeNode } from "@/utils/treeReducer";
import { otherGameSources } from "./fileDeckSources";
import {
    advancePracticeQueue,
    buildPracticeQueue,
    buildPracticeReplay,
    canSubmitPracticeMove,
    getAutomaticPracticeGrade,
    idlePracticeSession,
    PRACTICE_REPLAY_STEP_MS,
    practiceSessionReducer,
    type PracticeSession,
} from "./session";
import type { DeckIdentity, UseDeckSyncResult } from "./useDeckSync";

const PRACTICE_ADVANCE_DELAY_MS = 300;
/** The largest response time a stored attempt can hold. */
const MAX_RESPONSE_MS = 4_294_967_295;

/** The stored practice session (for the Coach) a running quiz writes to (f-20261212-03). */
type StoredPracticeSession = {
    id: string;
    /** The trained file's Library label, or its name until the Library is listed. */
    fileName: string;
    /** What of that file is trained; a timed run trains several files and names none. */
    scope: string;
    timed: boolean;
    /** The chapter trained; the tab may already show another one when the session ends. */
    deck: DeckIdentity;
    /** The time of its last stored card; `null` before the first one. */
    lastAt: number | null;
};

/** What the training log and the Coach read as the session's subject. */
function storedSessionSubject({ timed, fileName, scope }: StoredPracticeSession): string {
    return timed
        ? "Timed run over the repertoire's chapters"
        : `${fileName || "Repertoire"}, ${scope}`;
}

/** One card presentation as it is recorded when it ends. */
type Presentation = {
    failed: boolean;
    learning: boolean;
    /** Answered right but rated Again by hand: asked once more, still stored as right. */
    again: boolean;
    rated: boolean;
    startedAt: number;
    /** When the card was shown or the player last moved or had the answer shown in it. */
    lastAt: number;
    /** The card's position, taken when the card was presented, never the board after the answer. */
    fen: string;
    positionKey: string;
    expected: string | undefined;
    moves: string[];
    wrong: number;
    revealed: boolean;
    firstMs: number | null;
    recorded: boolean;
};

function newPresentation(): Presentation {
    return {
        failed: false,
        learning: false,
        again: false,
        rated: false,
        startedAt: 0,
        lastAt: 0,
        fen: "",
        positionKey: "",
        expected: undefined,
        moves: [],
        wrong: 0,
        revealed: false,
        firstMs: null,
        recorded: false,
    };
}

/**
 * The card of `positionKey` in the tab's tree as a session asks it: with the replies the run's
 * preparation asks there, if any. Every look-up of a session goes through it, so all agree.
 */
function resolveSessionCard(
    tree: { root: TreeNode; headers: Pick<GameHeaders, "orientation" | "start"> },
    positionKey: string | undefined,
    repertoireColor: "white" | "black",
    request: PracticeRunRequest | null,
) {
    const key = positionKey ?? "";
    return resolvePracticeCard(
        tree.root,
        key,
        tree.headers.orientation ?? repertoireColor,
        tree.headers.start || [],
        request?.answers?.get(key),
    );
}

export type UsePracticeSessionParams = {
    store: TreeStore;
    root: TreeNode;
    headers: GameHeaders;
    currentFen: string;
    deck: UseDeckSyncResult["deck"];
    setDeck: UseDeckSyncResult["setDeck"];
    deckIdentity: DeckIdentity;
    currentTabId: string | undefined;
    currentTabTreeKey: string | undefined;
    clearSyncMessageTimer: () => void;
    syncedWithTreeAndScope?: boolean;
    /** The repertoire file's name, for the stored session's subject. */
    fileName?: string;
    /** Its Library label, which replaces the name; absent while the Library is not listed. */
    fileLabel?: string;
    /**
     * The repertoire file's document: the colour a game without its own `Orientation` is trained
     * in, and the replies the file's other games hold.
     */
    repertoireDocument?: RepertoireDocument | null;
};

export function usePracticeSession({
    store,
    root,
    headers,
    currentFen,
    deck,
    setDeck,
    deckIdentity,
    currentTabId,
    currentTabTreeKey,
    clearSyncMessageTimer,
    syncedWithTreeAndScope = false,
    fileName = "",
    fileLabel,
    repertoireDocument = null,
}: UsePracticeSessionParams) {
    const repertoireColor = practiceColorOf(undefined, repertoireDocument);
    const repertoireDocumentRef = useRef(repertoireDocument);
    repertoireDocumentRef.current = repertoireDocument;
    const repertoireColorRef = useRef(repertoireColor);
    repertoireColorRef.current = repertoireColor;
    const atoms = useAtomStore();
    const setPracticePath = useStore(store, (s) => s.setPracticePath);
    const activeTab = useAtomValue(activeTabAtom);
    const deckCanWrite = deck.status === "ready";

    const invisibleAtom = useTabAtom(invisibleFamily);
    const showCommentsAtom = useTabAtom(showCommentsFamily);
    const evalOpenAtom = useTabAtom(evalOpenFamily);
    const setInvisible = useSetAtom(invisibleAtom);
    const setShowComments = useSetAtom(showCommentsAtom);
    const setEvalOpen = useSetAtom(evalOpenAtom);
    const [practiceState, setPracticeState] = useAtom(useTabAtom(practiceStateFamily));
    const [, setPracticeMoveController] = useAtom(useTabAtom(practiceMoveControllerFamily));
    const [sessionStats, setSessionStats] = useAtom(useTabAtom(practiceSessionStatsFamily));
    const [completedSummary, setCompletedSummary] = useAtom(
        useTabAtom(practiceCompletedSummaryFamily),
    );
    const setRunSummary = useSetAtom(useTabAtom(practiceRunSummaryFamily));
    const practiceGrading = useAtomValue(practiceGradingAtom);
    const newPerSession = useAtomValue(practiceNewPerSessionAtom);
    const runRequest = useAtomValue(useTabAtom(practiceRunRequestFamily));
    const setSessionEndReport = useSetAtom(practiceSessionEndAtom);
    const setSegmentProgress = useSetAtom(practiceSegmentProgressAtom);
    const sessionRef = useRef<PracticeSession>(idlePracticeSession());
    const sessionStatsRef = useRef(sessionStats);
    sessionStatsRef.current = sessionStats;
    const deckRef = useRef(deck);
    deckRef.current = deck;
    const presentationRef = useRef<Presentation>(newPresentation());
    const recordRef = useRef<StoredPracticeSession | null>(null);
    // What each card hides, as the player had it before the session; its end puts it back.
    const viewBeforeRef = useRef<{
        invisible: boolean;
        showComments: boolean;
        evalOpen: boolean;
    } | null>(null);
    const releasePendingRef = useRef<() => void>(() => undefined);
    const deckIdentityRef = useRef(deckIdentity);
    deckIdentityRef.current = deckIdentity;
    const currentTabIdRef = useRef(currentTabId);
    currentTabIdRef.current = currentTabId;
    // Why the last reply was neither rated nor taken: the repertoire holds it, but another move is
    // asked (`alternative`), or its training is paused (`paused`).
    const [unrated, setUnrated] = useState<"alternative" | "paused" | null>(null);
    // The last wrong move was one the repertoire marks as a mistake (`?`, `??`, `?!`). Shown only in
    // the retry phase, and every move that leads there sets it, so a new card needs no reset.
    const [mistake, setMistake] = useState(false);
    const navigationTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
    const endPracticeSessionRef = useRef<(reason: PracticeSessionEndReason) => void>(
        () => undefined,
    );
    const sessionStartedRef = useRef(false);
    const endReportedRef = useRef(false);
    const handledRunRequestRef = useRef<string | null>(null);
    const runRequestRef = useRef(runRequest);
    runRequestRef.current = runRequest;
    const setSessionEndReportRef = useRef(setSessionEndReport);
    setSessionEndReportRef.current = setSessionEndReport;

    const clearPracticeTimers = useCallback(() => {
        for (const timer of navigationTimersRef.current) clearTimeout(timer);
        navigationTimersRef.current.clear();
        clearSyncMessageTimer();
    }, [clearSyncMessageTimer]);

    const setSession = useCallback(
        (next: PracticeSession) => {
            sessionRef.current = next;
            const { token: _token, ...visible } = next;
            setPracticeState(visible);
        },
        [setPracticeState],
    );

    const publishStats = useCallback(
        (next: PracticeSessionStats) => {
            sessionStatsRef.current = next;
            setSessionStats(next);
        },
        [setSessionStats],
    );

    /**
     * Publishes the figures after a counted answer. A timed run's segment leaves them for the run
     * too, which can end before this session reports.
     */
    const publishAnswer = useCallback(
        (next: PracticeSessionStats) => {
            publishStats(next);
            const request = runRequestRef.current;
            if (!request) return;
            setSegmentProgress({
                runId: request.runId,
                segmentId: request.segmentId,
                correct: next.correct,
                incorrect: next.incorrect,
            });
        },
        [publishStats, setSegmentProgress],
    );

    // A session can start before the Library is listed: its next stored card brings the label.
    useEffect(() => {
        const record = recordRef.current;
        if (fileLabel !== undefined && record?.deck.file === deckIdentity.file)
            record.fileName = fileLabel;
    }, [deckIdentity.file, fileLabel]);

    /**
     * Stores the current presentation once, when it ends, if anything happened in it (a move, a
     * shown answer, or a new card shown first), at the time of the last of these: a card answered in
     * the evening and left with the next morning's click belongs to the evening. A quiz continued on
     * another day after a pause goes on under a new stored session, so that each day has its own
     * training; the Coach's feedback at its end then covers the last day only, while the figures on
     * screen cover the whole quiz.
     */
    const recordPresentation = useCallback(() => {
        const presentation = presentationRef.current;
        const record = recordRef.current;
        if (!record || presentation.recorded || presentation.fen === "") return;
        // A new card counts once it was shown; nothing else counts without a move or a reveal.
        const shownNew = presentation.learning && presentation.startedAt !== 0;
        if (!shownNew && presentation.moves.length === 0 && !presentation.revealed) return;
        presentation.recorded = true;
        const at = presentation.lastAt;
        // A timed run is one stored session under the run's id.
        if (!record.timed && isAnotherDaysTraining(record.lastAt, at)) {
            releasePendingRef.current();
            practiceSessionRecorder.end(record.id);
            record.id = crypto.randomUUID();
            releasePendingRef.current = practiceSessionRecorder.holdPending(
                record.id,
                recordPresentation,
            );
        }
        record.lastAt = at;
        const { deck } = record;
        void practiceSessionRecorder.append(
            { id: record.id, surface: "practice", subject: storedSessionSubject(record) },
            {
                exercise: `${deck.file}#${deck.game}#${presentation.positionKey}`,
                fen: presentation.fen,
                result: presentation.learning
                    ? "introduced"
                    : presentation.failed
                      ? "wrong"
                      : "right",
                expected: presentation.expected ?? null,
                moves: presentation.moves.slice(0, MAX_RECORDED_MOVES),
                // Wrong moves after the first one.
                retries: Math.max(0, presentation.wrong - 1),
                hint: false,
                solutionShown: presentation.revealed,
                responseMs: Math.min(
                    MAX_RESPONSE_MS,
                    Math.max(0, Math.round(presentation.firstMs ?? 0)),
                ),
                at,
                verdict: null,
            },
        );
    }, []);

    const endPracticeSession = useCallback(
        (reason: PracticeSessionEndReason = "stop") => {
            if (!sessionStartedRef.current && sessionRef.current.phase === "idle") return;
            if (endReportedRef.current) return;
            endReportedRef.current = true;
            sessionStartedRef.current = false;
            clearPracticeTimers();
            recordPresentation();
            releasePendingRef.current();
            const record = recordRef.current;
            recordRef.current = null;
            const summary = sessionStatsRef.current;
            const request = runRequestRef.current;
            if (request) {
                setSessionEndReportRef.current({
                    runId: request.runId,
                    segmentId: request.segmentId,
                    reason,
                    correct: summary.correct,
                    incorrect: summary.incorrect,
                });
            }
            if (sessionRef.current.phase !== "idle") {
                setSession(
                    practiceSessionReducer(sessionRef.current, {
                        type: "end",
                        token: sessionRef.current.token,
                    }),
                );
            }
            setPracticePath(null);
            const viewBefore = viewBeforeRef.current;
            viewBeforeRef.current = null;
            if (viewBefore) {
                setInvisible(viewBefore.invisible);
                setShowComments(viewBefore.showComments);
                setEvalOpen(viewBefore.evalOpen);
            }
            setPracticeMoveController(null);
            publishStats(emptyPracticeStats());
            const answered = summary.correct + summary.incorrect > 0;
            // A timed run's segment ends nothing of the run's session: the run's end does.
            const ordinary = record !== null && !record.timed;
            if (ordinary) practiceSessionRecorder.end(record.id);
            setCompletedSummary(
                answered && record
                    ? { ...summary, sessionId: ordinary ? record.id : null, deck: record.deck }
                    : null,
            );
            const tabId = currentTabIdRef.current;
            if (
                ordinary &&
                answered &&
                tabId &&
                (reason === "queue-exhausted" || reason === "stop")
            ) {
                void autoBoardPracticeFeedback(atoms, tabId, record.id, () => {
                    const state = store.getState();
                    return { documentId: state.documentId, fen: state.currentNode().fen };
                });
            }
        },
        [
            atoms,
            store,
            recordPresentation,
            clearPracticeTimers,
            setSession,
            setPracticePath,
            setInvisible,
            setShowComments,
            setEvalOpen,
            setPracticeMoveController,
            publishStats,
            setCompletedSummary,
        ],
    );
    endPracticeSessionRef.current = endPracticeSession;

    useEffect(() => {
        if (practiceState.phase === "idle") setPracticePath(null);
    }, [practiceState.phase, setPracticePath]);

    const scheduleForSession = useCallback((token: number, callback: () => void, delay: number) => {
        const timer = setTimeout(() => {
            navigationTimersRef.current.delete(timer);
            if (sessionRef.current.token === token && sessionRef.current.phase !== "idle")
                callback();
        }, delay);
        navigationTimersRef.current.add(timer);
        return () => {
            clearTimeout(timer);
            navigationTimersRef.current.delete(timer);
        };
    }, []);

    const rateCard = useCallback(
        (positionKey: string, grade: 1 | 2 | 3 | 4) => {
            // A refused write consumes this presentation's rating too.
            if (presentationRef.current.rated) return;
            presentationRef.current.rated = true;
            const currentDeck = deckRef.current;
            const index = currentDeck.positions.findIndex(
                (position) => getBoardState(position.fen) === positionKey,
            );
            const sourcePosition = currentDeck.positions[index];
            if (
                !sourcePosition ||
                (currentDeck.status !== "ready" && currentDeck.status !== "write-pending")
            )
                return;
            const update = updateCardPerformance(
                currentDeck.positions,
                index,
                sourcePosition.card,
                grade,
            );
            if (!update) return;
            deckRef.current = {
                ...currentDeck,
                positions: update.positions,
                status: "write-pending",
            };
            void setDeck({ type: "rating", ...update, sourcePosition });
        },
        [setDeck],
    );

    // Without a session there is no card to look up.
    const currentCard = practiceState.positionKey
        ? deck.positions.find(
              (position) => getBoardState(position.fen) === practiceState.positionKey,
          )
        : undefined;
    const liveCard = resolveSessionCard(
        { root, headers },
        practiceState.positionKey,
        repertoireColor,
        runRequest,
    );
    const answerFrame = liveCard?.frame;
    // After another reply of the player's the move played is shown, with its own comment;
    // otherwise the card's answer, which is never a reply marked as a mistake.
    const shownAnswer =
        practiceState.phase === "correct" || practiceState.phase === "advancing"
            ? (practiceState.answer ?? liveCard?.answer)
            : liveCard?.answer;
    const answerNode = answerFrame?.node.children.find((child) => child.san === shownAnswer);
    const answerComment = answerNode?.comment?.trim() || "";
    const answerCoachComment = answerNode?.coachComment?.trim() || "";
    // Either kind of comment on the answer pauses before the next card.
    const answerCommented = answerComment !== "" || answerCoachComment !== "";
    const manualPrompt =
        practiceState.phase === "correct" &&
        sessionStats.mode === "anki" &&
        !presentationRef.current.failed &&
        !presentationRef.current.learning &&
        practiceGrading === "manual";

    const newPractice = useCallback(
        (transition: "first" | "next" | "restart" = "next") => {
            const request = runRequestRef.current;
            if (transition !== "restart" && request && Date.now() >= request.deadline) {
                endPracticeSession("deadline");
                return;
            }
            clearPracticeTimers();
            if (transition !== "restart") recordPresentation();
            let latest = sessionStatsRef.current;
            const state = store.getState();
            let resolved: ReturnType<typeof resolveSessionCard>;
            while (latest.remainingPositionKeys.length > 0) {
                const key = latest.remainingPositionKeys[0];
                resolved = resolveSessionCard(
                    state,
                    key,
                    repertoireColorRef.current,
                    runRequestRef.current,
                );
                if (resolved) break;
                latest = { ...latest, ...advancePracticeQueue(latest, latest.mode) };
            }
            publishStats(latest);
            if (!resolved || latest.remainingPositionKeys.length === 0) {
                endPracticeSession("queue-exhausted");
                return;
            }
            const key = latest.remainingPositionKeys[0];
            const { frame } = resolved;
            const card = deckRef.current.positions.find(
                (position) => getBoardState(position.fen) === key,
            );
            // A restarted replay still belongs to this presentation, unless its queue entry was dropped.
            const samePresentation =
                transition === "restart" && key === sessionRef.current.positionKey;
            presentationRef.current = samePresentation
                ? { ...presentationRef.current, startedAt: 0 }
                : {
                      ...newPresentation(),
                      learning:
                          latest.mode === "anki" &&
                          card?.card.reps === 0 &&
                          !latest.introducedPositionKeys.includes(key),
                      fen: frame.node.fen,
                      positionKey: key,
                      expected: resolved.answer,
                  };
            setUnrated(null);
            setInvisible(true);
            setShowComments(false);
            setEvalOpen(false);
            setPracticePath(frame.position);
            const replay = buildPracticeReplay(
                transition === "first" ? null : state.position,
                frame.position,
                state.headers.start || [],
            );
            state.goToMove(replay.startPath);
            const token = sessionRef.current.token + 1;
            setSession(
                practiceSessionReducer(sessionRef.current, {
                    type: "replay",
                    token,
                    fen: frame.node.fen,
                    positionKey: key,
                }),
            );

            const step = () => {
                const live = store.getState();
                const liveCard = resolveSessionCard(
                    live,
                    key,
                    repertoireColorRef.current,
                    runRequestRef.current,
                );
                if (!liveCard) {
                    publishStats({
                        ...sessionStatsRef.current,
                        ...advancePracticeQueue(sessionStatsRef.current, latest.mode),
                    });
                    newPractice();
                    return;
                }
                const liveFrame = liveCard.frame;
                // Re-resolve both paths after every delay. Edits may have reordered this branch.
                const next = buildPracticeReplay(
                    live.position,
                    liveFrame.position,
                    live.headers.start || [],
                );
                live.setPracticePath(liveFrame.position);
                if (next.startPath.length !== live.position.length) live.goToMove(next.startPath);
                if (next.steps.length > 0) live.goToMoveWithSound(next.steps[0]);
                const arrived = store.getState().position;
                if (
                    arrived.length === liveFrame.position.length &&
                    arrived.every((index, depth) => index === liveFrame.position[depth])
                ) {
                    presentationRef.current.startedAt = Date.now();
                    presentationRef.current.lastAt = presentationRef.current.startedAt;
                    setSession(
                        practiceSessionReducer(sessionRef.current, {
                            type: "replayed",
                            token,
                            learning: presentationRef.current.learning,
                        }),
                    );
                } else {
                    scheduleForSession(token, step, PRACTICE_REPLAY_STEP_MS);
                }
            };
            if (replay.steps.length === 0) step();
            else scheduleForSession(token, step, PRACTICE_REPLAY_STEP_MS);
        },
        [
            clearPracticeTimers,
            recordPresentation,
            store,
            publishStats,
            endPracticeSession,
            setInvisible,
            setShowComments,
            setEvalOpen,
            setPracticePath,
            setSession,
            scheduleForSession,
        ],
    );

    const advancePresentation = useCallback(() => {
        const session = sessionRef.current;
        if (session.phase !== "correct" && session.phase !== "advancing") return;
        clearPracticeTimers();
        const latest = sessionStatsRef.current;
        publishStats({
            ...latest,
            ...advancePracticeQueue(
                latest,
                latest.mode,
                presentationRef.current.failed ||
                    presentationRef.current.learning ||
                    presentationRef.current.again,
            ),
        });
        if (session.phase === "correct")
            setSession(practiceSessionReducer(session, { type: "advance", token: session.token }));
        if (runRequestRef.current && Date.now() >= runRequestRef.current.deadline) {
            endPracticeSession("deadline");
            return;
        }
        newPractice();
    }, [clearPracticeTimers, publishStats, setSession, newPractice, endPracticeSession]);

    const submitMove = useCallback(
        (san: string) => {
            const session = sessionRef.current;
            const live = store.getState();
            if (!canSubmitPracticeMove(session, live.currentNode().fen)) return;
            const card = resolveSessionCard(
                live,
                session.positionKey,
                repertoireColorRef.current,
                runRequestRef.current,
            );
            if (!card) {
                newPractice();
                return;
            }
            const { frame } = card;
            const classification = classifyPracticeAnswer(
                { ...card, node: frame.node },
                san,
                live.root,
                live.headers.start || [],
                otherGameSources(
                    repertoireDocumentRef.current,
                    deckIdentityRef.current.game,
                    card.fen,
                ),
            );
            if (
                (session.phase === "learning" || session.phase === "revealed") &&
                classification !== "answer"
            )
                return;
            if (classification === "alternative" || classification === "paused") {
                setUnrated(classification);
                setMistake(false);
                return;
            }
            setUnrated(null);
            setMistake(classification === "mistake");
            const presentation = presentationRef.current;
            presentation.lastAt = Date.now();
            const timeTaken = presentation.lastAt - presentation.startedAt;
            presentation.moves.push(san);
            if (presentation.firstMs === null) presentation.firstMs = timeTaken;
            if (classification !== "answer" && classification !== "own") {
                presentation.wrong += 1;
                // A second wrong move shows the answer, as the Show move button does.
                if (session.phase === "retry") presentation.revealed = true;
            }
            if (classification === "answer" || classification === "own") {
                // Another reply of the player's at the card's node is rated like the answer, shown
                // as the move played, and the session continues from it; in the learning and
                // revealed phases it never got this far. A reply marked as a mistake is wrong.
                const playedIndex = frame.node.children.findIndex((child) => child.san === san);
                if (playedIndex < 0) return;
                live.goToMoveWithSound([...frame.position, playedIndex]);
                if (session.phase === "learning") {
                    const latest = sessionStatsRef.current;
                    publishStats({
                        ...latest,
                        introducedPositionKeys: [
                            ...latest.introducedPositionKeys,
                            session.positionKey!,
                        ],
                    });
                    setSession(
                        practiceSessionReducer(session, { type: "learned", token: session.token }),
                    );
                } else {
                    if (session.phase === "waiting" && !presentationRef.current.failed) {
                        const latest = sessionStatsRef.current;
                        publishAnswer({
                            ...latest,
                            correct: latest.correct + 1,
                            streak: latest.streak + 1,
                            bestStreak: Math.max(latest.bestStreak, latest.streak + 1),
                        });
                        if (latest.mode === "anki" && practiceGrading === "auto")
                            rateCard(session.positionKey!, getAutomaticPracticeGrade(timeTaken));
                    }
                    setSession(
                        practiceSessionReducer(session, {
                            type: "correct",
                            token: session.token,
                            answer: san,
                            timeTaken,
                        }),
                    );
                }
                return;
            }
            if (session.phase === "waiting") {
                presentationRef.current.failed = true;
                const latest = sessionStatsRef.current;
                publishAnswer({ ...latest, incorrect: latest.incorrect + 1, streak: 0 });
                if (latest.mode === "anki") rateCard(session.positionKey!, 1);
            }
            setSession(
                practiceSessionReducer(session, {
                    type: "wrong",
                    token: session.token,
                    answer: card.answer,
                    timeTaken,
                }),
            );
        },
        [store, newPractice, publishStats, publishAnswer, setSession, practiceGrading, rateCard],
    );

    const showMove = useCallback(() => {
        const session = sessionRef.current;
        if (session.phase !== "retry" || !session.answer) return;
        presentationRef.current.revealed = true;
        presentationRef.current.lastAt = Date.now();
        setUnrated(null);
        setMistake(false);
        setSession(
            practiceSessionReducer(session, {
                type: "reveal",
                token: session.token,
                answer: session.answer,
            }),
        );
    }, [setSession]);

    function handleQualityRating(grade: 1 | 2 | 3 | 4) {
        if (!manualPrompt || sessionRef.current.phase !== "correct") return;
        rateCard(sessionRef.current.positionKey!, grade);
        presentationRef.current.again = grade === Rating.Again;
        advancePresentation();
    }

    /**
     * Starts a session. `explicitKeys` run exactly those cards (the timed run, preparation
     * training); `cards` limits the file's deck to these cards (the tab's own, or one focused
     * part, `part`) before the usual queue is built, so both start actions keep their meaning.
     */
    function startSession(
        mode: PracticeSessionStats["mode"],
        explicitKeys?: string[],
        cards?: ReadonlySet<string>,
        runId?: string,
        part = false,
    ) {
        if (!deckCanWrite) return;
        // A session still open here ends first, with its card in progress, so its record is never
        // continued by another.
        recordPresentation();
        releasePendingRef.current();
        const open = recordRef.current;
        if (open && !open.timed) practiceSessionRecorder.end(open.id);
        presentationRef.current = newPresentation();
        const id = runId ?? crypto.randomUUID();
        // Whoever ends the stored session first gets this quiz's card in progress.
        releasePendingRef.current = practiceSessionRecorder.holdPending(id, recordPresentation);
        recordRef.current = {
            // A timed run is one stored session over all its segments, under the run's id.
            id,
            timed: runId !== undefined,
            deck: deckIdentity,
            lastAt: null,
            fileName: fileLabel ?? fileName,
            scope: `chapter ${deckIdentity.game + 1}, ${
                mode === "full" ? "all cards" : "due and new cards"
            }${part ? ", one part" : ""}`,
        };

        const positions = cards
            ? deckRef.current.positions.filter((position) => cards.has(getBoardState(position.fen)))
            : deckRef.current.positions;
        sessionStartedRef.current = true;
        endReportedRef.current = false;
        // A start inside an open session finds the board as a card left it.
        viewBeforeRef.current ??= {
            invisible: atoms.get(invisibleAtom),
            showComments: atoms.get(showCommentsAtom),
            evalOpen: atoms.get(evalOpenAtom),
        };
        setCompletedSummary(null);
        setRunSummary(null);
        publishStats({
            ...emptyPracticeStats(),
            mode,
            ...(explicitKeys
                ? { remainingPositionKeys: explicitKeys, reappendedPositionKeys: [] }
                : buildPracticeQueue(positions, mode, newPerSession, new Date())),
        });
        newPractice("first");
    }
    /** Due and new cards among `cards` (the tab's own, or one part's when `part`). */
    const startPractice = (cards?: ReadonlySet<string>, part = false) =>
        startSession("anki", undefined, cards, undefined, part);
    /** Every card among `cards` (the tab's own, or one part's when `part`). */
    const startFullPractice = (cards?: ReadonlySet<string>, part = false) =>
        startSession("full", undefined, cards, undefined, part);
    const startSessionRef = useRef(startSession);
    startSessionRef.current = startSession;

    useEffect(() => {
        if (!runRequest) {
            handledRunRequestRef.current = null;
            return;
        }
        const key = `${runRequest.runId}:${runRequest.segmentId}`;
        if (handledRunRequestRef.current === key) return;
        if (!syncedWithTreeAndScope || !deckCanWrite) return;
        handledRunRequestRef.current = key;
        startSessionRef.current("anki", runRequest.positionKeys, undefined, runRequest.runId);
    }, [runRequest, syncedWithTreeAndScope, deckCanWrite]);

    const goBackToPosition = useCallback(() => {
        const state = store.getState();
        const card = resolveSessionCard(
            state,
            sessionRef.current.positionKey,
            repertoireColorRef.current,
            runRequestRef.current,
        );
        const frame = card?.frame;
        if (!frame) {
            newPractice();
            return;
        }
        state.goToMove(frame.position);
        state.setPracticePath(frame.position);
        setInvisible(true);
    }, [store, newPractice, setInvisible]);

    useEffect(() => {
        if (
            (practiceState.phase !== "correct" && practiceState.phase !== "advancing") ||
            manualPrompt ||
            answerCommented
        )
            return;
        const token = sessionRef.current.token;
        return scheduleForSession(token, advancePresentation, PRACTICE_ADVANCE_DELAY_MS);
    }, [
        practiceState.phase,
        manualPrompt,
        answerCommented,
        scheduleForSession,
        advancePresentation,
    ]);

    useEffect(() => {
        if (practiceState.phase === "idle") {
            setPracticeMoveController(null);
            return;
        }
        setPracticeMoveController({
            canMove: canSubmitPracticeMove(sessionRef.current, currentFen),
            hintSan:
                (practiceState.phase === "learning" || practiceState.phase === "revealed") &&
                currentFen === practiceState.currentFen
                    ? liveCard?.answer
                    : undefined,
            submitMove,
        });
        return () => setPracticeMoveController(null);
    }, [
        currentFen,
        liveCard?.answer,
        practiceState.phase,
        practiceState.currentFen,
        setPracticeMoveController,
        submitMove,
    ]);

    useEffect(() => {
        if (
            (sessionStartedRef.current || sessionRef.current.phase !== "idle") &&
            activeTab !== currentTabId
        ) {
            endPracticeSession("tab-left");
        }
    }, [activeTab, currentTabId, endPracticeSession]);

    useEffect(
        () => () => {
            clearPracticeTimers();
            endPracticeSessionRef.current("identity-change");
        },
        [clearPracticeTimers, deckIdentity.file, deckIdentity.game, currentTabTreeKey],
    );

    useHotkeys("1", () => handleQualityRating(1), {
        ...backgroundHotkeyOptions,
        enabled: manualPrompt,
    });
    useHotkeys("2", () => handleQualityRating(2), {
        ...backgroundHotkeyOptions,
        enabled: manualPrompt,
    });
    useHotkeys("3", () => handleQualityRating(3), {
        ...backgroundHotkeyOptions,
        enabled: manualPrompt,
    });
    useHotkeys("4", () => handleQualityRating(4), {
        ...backgroundHotkeyOptions,
        enabled: manualPrompt,
    });
    useHotkeys(
        "space",
        () => {
            const phase = sessionRef.current.phase;
            if (phase === "retry") showMove();
            else if (phase === "learning" || phase === "revealed") {
                const state = store.getState();
                const card = resolveSessionCard(
                    state,
                    sessionRef.current.positionKey,
                    repertoireColorRef.current,
                    runRequestRef.current,
                );
                if (card) submitMove(card.answer);
            } else if (!manualPrompt && answerCommented) advancePresentation();
        },
        {
            // A focused row that has already acted on the key prevented its default.
            ignoreEventWhen: (event) =>
                event.defaultPrevented ||
                pressesFocusedControl(event) ||
                backgroundHotkeyOptions.ignoreEventWhen(event),
            preventDefault: true,
            enabled:
                practiceState.phase === "retry" ||
                practiceState.phase === "learning" ||
                practiceState.phase === "revealed" ||
                (!manualPrompt &&
                    answerCommented &&
                    (practiceState.phase === "correct" || practiceState.phase === "advancing")),
        },
    );

    useEffect(() => {
        if (
            practiceState.phase !== "idle" &&
            (deck.status === "write-blocked" || deck.status === "read-failed")
        )
            endPracticeSession("unwritable");
    }, [deck.status, practiceState.phase, endPracticeSession]);

    useEffect(() => {
        const session = sessionRef.current;
        if (session.phase === "idle") return;
        if (session.phase === "replaying") {
            newPractice("restart");
            return;
        }
        const card = resolveSessionCard(
            { root, headers: { orientation: headers.orientation, start: headers.start } },
            session.positionKey,
            repertoireColor,
            runRequestRef.current,
        );
        if (!card) {
            const latest = sessionStatsRef.current;
            publishStats({ ...latest, ...advancePracticeQueue(latest, latest.mode) });
            newPractice();
        } else if (
            card.fen !== session.currentFen ||
            (session.answer !== undefined &&
                card.answer !== session.answer &&
                // Another reply played in the correct or advancing phase stays the session's answer
                // for as long as the card's node still holds it as a reply of the player's.
                !(
                    (session.phase === "correct" || session.phase === "advancing") &&
                    classifyPracticeAnswer(
                        { ...card, node: card.frame.node },
                        session.answer,
                        root,
                        headers.start || [],
                    ) === "own"
                ))
        ) {
            setSession(
                practiceSessionReducer(session, {
                    type: "rebind",
                    token: session.token,
                    fen: card.fen,
                    answer: card.answer,
                }),
            );
            setPracticePath(card.frame.position);
            if (
                session.phase === "learning" ||
                session.phase === "waiting" ||
                session.phase === "retry" ||
                session.phase === "revealed"
            ) {
                store.getState().goToMove(card.frame.position);
            }
        }
    }, [
        root,
        headers.start,
        headers.orientation,
        repertoireColor,
        deck.positions,
        newPractice,
        publishStats,
        setSession,
        setPracticePath,
        store,
    ]);

    return {
        practiceState,
        sessionStats,
        // Another chapter opened in this tab does not take over the summary.
        completedSummary:
            completedSummary?.deck.file === deckIdentity.file &&
            completedSummary.deck.game === deckIdentity.game
                ? completedSummary
                : null,
        newPerSession,
        unrated,
        mistake,
        currentCard,
        liveCard,
        answerFrame,
        answerComment,
        answerCoachComment,
        manualPrompt,
        startPractice,
        startFullPractice,
        showMove,
        advancePresentation,
        handleQualityRating,
        endPracticeSession,
        goBackToPosition,
    };
}
