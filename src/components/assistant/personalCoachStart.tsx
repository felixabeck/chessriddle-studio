import { Button, Stack, Text } from "@mantine/core";
import { type PrimitiveAtom, useAtomValue, useStore as useAtomStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import AppModal from "@/components/common/AppModal";
import type { AiModelSelectionState } from "@/components/panels/coach/AiModelSelection";
import { COACH_EXPLAIN_REQUEST_MAX_AGE_MS, coachExplainRequestFamily } from "@/state/atoms";
import { preparePracticeFeedback } from "@/utils/coach/practiceFeedback";
import {
  PERSONAL_START_REQUEST_MAX_AGE_MS,
  personalConversationAtom,
  personalDraftAtom,
  personalRunningTurnAtom,
  personalStartRequestAtom,
  personalWaitingQuestionAtom,
} from "@/state/personalCoach";
import { loadGamesPacket } from "@/utils/coach/gamesDigest";
import { useTabAtom } from "@/state/tabScope";
import { warnSafely } from "@/platform/errors";
import {
  personalBoardAbandoned,
  startNewPersonalConversation,
  type WaitingQuestionRefusal,
} from "@/state/personalCoachTurns";
import type { PersonalBoardSend } from "@/state/personalCoachBoard";
import {
  type PersonalCoachBoardContext,
  type PersonalCoachSend,
  personalBoardSend,
} from "./usePersonalCoachSend";

/**
 * Why a piece of work cannot start now (step 4, K3 and K5), in the order the body names them: the
 * chosen connection or its models could not be loaded, no connection chosen, the chosen connection has not accepted the
 * Coach's notice, no model, no engine (at the board), a running answer.
 */
export type StartBlocker =
  | "noConnection"
  | "modelsFailed"
  | "noticeNotAccepted"
  | "noModel"
  | "noEngine"
  | "running";

export function startBlocker({
  selection,
  connectionAccepted,
  board,
  running,
}: {
  selection: AiModelSelectionState;
  connectionAccepted: boolean;
  board: PersonalCoachBoardContext | undefined;
  running: boolean;
}): StartBlocker | null {
  const { chosen, problem } = selection;
  if (problem) return "modelsFailed";
  if (!chosen.connection) return "noConnection";
  if (!connectionAccepted) return "noticeNotAccepted";
  if (!chosen.model) return "noModel";
  if (board && !board.engine) return "noEngine";
  if (running) return "running";
  return null;
}

export function startBlockerText(t: ReturnType<typeof useTranslation>["t"], blocker: StartBlocker) {
  switch (blocker) {
    case "noConnection":
      return t("PersonalCoach.Start.NoConnection");
    case "modelsFailed":
      return t("PersonalCoach.Start.ModelsFailed");
    case "noticeNotAccepted":
      return t("PersonalCoach.Start.NoticeNotAccepted");
    case "noModel":
      return t("PersonalCoach.Start.NoModel");
    case "noEngine":
      return t("PersonalCoach.Start.NoEngine");
    case "running":
      return t("PersonalCoach.Start.Running");
  }
}

export type StartAnswer = "new" | "continue" | "notNow";

/**
 * How long a start's line stays: the line before preparation, while the player pressed although
 * something blocks, clears once nothing blocks (the composer shows that state anyway); every other
 * line (a start that was taken and then stopped for a reason the player did not cause) stays until
 * the next start (plan 13, T2).
 */
type NoticeKind = "untilUnblocked" | "untilNextStart";

/** One piece of work that begins with a fixed first message (debrief, pattern review, review). */
export type StartWork = {
  /** Whether the work is still the request's: checked after every wait and the question. */
  stillValid: () => boolean;
  /**
   * Gets what the request needs; `"failed"` shows `failedNotice` and sends nothing, `"movesChanged"`
   * says that the game's moves changed since the review, `"dropped"` stops without a line (a stop
   * the player caused).
   */
  prepare: () => Promise<"ready" | "failed" | "movesChanged" | "dropped">;
  failedNotice: string;
  /** Sends the fixed first message into the conversation that is current then. */
  send: () => void;
};

/**
 * The start procedure shared by the debrief, the pattern review and talking a review through
 * (step 4, K5): it holds the composer while it gets what the request needs, asks once whether to
 * start a new conversation when the current one is not empty, checks the work's token again after
 * the answer, and only then starts a new conversation where that was chosen and sends. A failed
 * preparation and "not now" leave the conversation as it was.
 */
export function useStartProcedure({
  blocker,
  connection,
}: {
  blocker: StartBlocker | null;
  connection: string | null;
}) {
  const { t } = useTranslation();
  const atoms = useAtomStore();
  const [starting, setStarting] = useState(false);
  // The start's line and how long it stays (`NoticeKind`).
  const [notice, setNoticeState] = useState<{ text: string; kind: NoticeKind } | null>(null);
  const setNotice = useCallback(
    (text: string | null, kind: NoticeKind = "untilNextStart") =>
      setNoticeState(text === null ? null : { text, kind }),
    [],
  );
  useEffect(() => {
    if (blocker === null) {
      setNoticeState((current) => (current?.kind === "untilUnblocked" ? null : current));
    }
  }, [blocker]);
  const [question, setQuestion] = useState<((answer: StartAnswer) => void) | null>(null);
  // A newer request answers an open question of an older one with "not now".
  const pendingAnswer = useRef<((answer: StartAnswer) => void) | null>(null);
  const mounted = useRef(true);
  const sequence = useRef(0);
  const connectionRef = useRef(connection);
  connectionRef.current = connection;
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current += 1;
      pendingAnswer.current?.("notNow");
    };
  }, []);

  const begin = useCallback(
    async (work: StartWork) => {
      pendingAnswer.current?.("notNow");
      const seq = ++sequence.current;
      const startConnection = connectionRef.current;
      const valid = () =>
        mounted.current &&
        seq === sequence.current &&
        connectionRef.current === startConnection &&
        work.stillValid();
      setNotice(null);
      const blocked = blockerRef.current;
      if (blocked) {
        // An older start that is still preparing is superseded and cannot release the composer.
        setStarting(false);
        setNotice(startBlockerText(t, blocked), "untilUnblocked");
        return;
      }
      setStarting(true);
      const release = () => {
        if (mounted.current && seq === sequence.current) setStarting(false);
      };
      let prepared: Awaited<ReturnType<StartWork["prepare"]>>;
      try {
        prepared = await work.prepare();
      } catch (cause) {
        warnSafely(`Personal Coach: preparing a start request failed (${String(cause)})`);
        prepared = "failed";
      }
      if (!valid() || prepared === "dropped") {
        release();
        return;
      }
      if (prepared === "failed" || prepared === "movesChanged") {
        release();
        setNotice(
          prepared === "failed" ? work.failedNotice : t("PersonalCoach.Debrief.MovesChanged"),
        );
        return;
      }
      let answer: StartAnswer = "continue";
      if (atoms.get(personalConversationAtom).messages.length > 0) {
        answer = await new Promise<StartAnswer>((resolve) => {
          const answerOnce = (chosen: StartAnswer) => {
            if (pendingAnswer.current !== answerOnce) return;
            pendingAnswer.current = null;
            setQuestion(null);
            resolve(chosen);
          };
          pendingAnswer.current = answerOnce;
          setQuestion(() => answerOnce);
        });
      }
      // The token again: the game, the connection or a newer request may have changed while
      // the question was open; then nothing is cleared and nothing is sent.
      if (answer === "notNow" || !valid()) {
        release();
        return;
      }
      const stillBlocked =
        blockerRef.current ?? (atoms.get(personalRunningTurnAtom) ? "running" : null);
      if (stillBlocked) {
        // The request was taken: a line that cleared itself here could vanish before it was
        // read, and the player would see nothing at all (plan 13, defect 1).
        release();
        setNotice(startBlockerText(t, stillBlocked));
        return;
      }
      if (answer === "new") startNewPersonalConversation(atoms);
      release();
      work.send();
    },
    [atoms, setNotice, t],
  );

  /** A request whose lifetime ran out while the lists were not settled: says so until the next start. */
  const reportNotReadyInTime = useCallback(
    () => setNotice(t("PersonalCoach.Start.NotReadyInTime")),
    [setNotice, t],
  );

  /**
   * For a question that does not go through `begin`: names what blocks it until nothing does, or
   * takes an older line away with `null`.
   */
  const reportBlocker = useCallback(
    (blocked: StartBlocker | null) =>
      setNotice(blocked && startBlockerText(t, blocked), "untilUnblocked"),
    [setNotice, t],
  );

  return {
    starting,
    notice: notice?.text ?? null,
    question,
    begin,
    reportNotReadyInTime,
    reportBlocker,
  };
}

/** The question with three answers before a piece of work replaces or joins a conversation. */
export function StartQuestionModal({ onAnswer }: { onAnswer: (answer: StartAnswer) => void }) {
  const { t } = useTranslation();
  return (
    <AppModal
      opened
      onClose={() => onAnswer("notNow")}
      title={t("PersonalCoach.Start.Question.Title")}
    >
      <Stack gap="sm">
        <Text size="sm">{t("PersonalCoach.Start.Question.Body")}</Text>
        <Button onClick={() => onAnswer("new")} data-testid="personal-coach-start-new">
          {t("PersonalCoach.Start.Question.New")}
        </Button>
        <Button
          variant="default"
          onClick={() => onAnswer("continue")}
          data-testid="personal-coach-start-continue"
        >
          {t("PersonalCoach.Start.Question.Continue")}
        </Button>
        <Button
          variant="subtle"
          onClick={() => onAnswer("notNow")}
          data-testid="personal-coach-start-not-now"
        >
          {t("PersonalCoach.Start.Question.NotNow")}
        </Button>
      </Stack>
    </AppModal>
  );
}

/**
 * Takes a request once the body's lists have settled (step 4, K3 and K5): a request older than
 * `maxAgeMs`, or one `isStale` rejects, is dropped; while the lists are not settled it waits at
 * most until its lifetime ends, and `onExpired` then says that it did not start. Each request is
 * taken at most once, and only while it is still the current one. `staleKey` names what `isStale`
 * reads, so a change checks the request again.
 */
function useTakeRequest<R extends { id: string; clickedAt: number }>({
  requestAtom,
  settled,
  maxAgeMs,
  isStale,
  staleKey,
  take,
  onExpired,
}: {
  requestAtom: PrimitiveAtom<R | null>;
  settled: boolean;
  maxAgeMs: number;
  isStale: (request: R) => boolean;
  staleKey: string;
  take: (request: R) => void;
  onExpired: () => void;
}) {
  const atoms = useAtomStore();
  const request = useAtomValue(requestAtom);
  const isStaleRef = useRef(isStale);
  isStaleRef.current = isStale;
  const takeRef = useRef(take);
  takeRef.current = take;
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;
  // The request that waited for the lists: its lifetime may end in the same moment the lists
  // settle, before the timer fires, and it still says that it did not start.
  const waitedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!request) return undefined;
    const clearIfCurrent = () => {
      if (atoms.get(requestAtom)?.id === request.id) {
        atoms.set(requestAtom, null);
        return true;
      }
      return false;
    };
    const ageMs = Date.now() - request.clickedAt;
    const stale = isStaleRef.current(request);
    if (ageMs > maxAgeMs || stale) {
      if (clearIfCurrent() && !stale && waitedFor.current === request.id) onExpiredRef.current();
      return undefined;
    }
    if (!settled) {
      waitedFor.current = request.id;
      const timer = setTimeout(
        () => {
          if (clearIfCurrent()) onExpiredRef.current();
        },
        Math.max(0, maxAgeMs - ageMs) + 1,
      );
      return () => clearTimeout(timer);
    }
    if (clearIfCurrent()) takeRef.current(request);
    return undefined;
  }, [atoms, maxAgeMs, request, requestAtom, settled, staleKey]);
}

/**
 * The start work of feedback on stored practice session `session`, on the board and on the Coach
 * page alike: it waits for the session's writes, says so when nothing was stored, and sends `text`
 * with the session. Bound to the request only, not to a document or position.
 */
function practiceFeedbackWork(
  session: string,
  text: string,
  send: PersonalCoachSend["send"],
  t: TFunction,
): StartWork {
  return {
    stillValid: () => true,
    prepare: () => preparePracticeFeedback(session),
    failedNotice: t("PersonalCoach.PracticeFeedback.NotStored"),
    send: () => send(text, { work: "practiceFeedback", practiceSession: session }),
  };
}

/** Puts a question that cannot be sent now into the composer, never over what the player typed. */
function fillEmptyDraft(atoms: ReturnType<typeof useAtomStore>, question: string) {
  atoms.set(personalDraftAtom, (draft) => (draft.trim() === "" ? question : draft));
}

/**
 * Consumes a request for the board's Coach panel (step 4, K3) once the lists have settled: the
 * Review panel's Explain and debrief, dropped when the document or the position changed or the
 * request outlived its lifetime, and Practice's feedback on a stored session, which only the
 * lifetime drops. Explain is an ordinary question with the board part: while an answer runs it
 * waits for it like a typed question, but joins only a question already waiting from this game,
 * because the joined question carries one board. When it can neither be sent nor wait, it fills an
 * empty composer, never over a typed draft, and a line says why. A debrief starts through the
 * start procedure, and its moves must still have the request's analysis key; practice feedback
 * starts through the start procedure with {@link practiceFeedbackWork}. Rendered only in a board
 * panel.
 */
export function BoardCoachRequests({
  board,
  settled,
  blocker,
  send,
  wait,
  reportWaitRefusal,
  reportBlocker,
  begin,
  reportNotReadyInTime,
}: {
  board: PersonalCoachBoardContext;
  settled: boolean;
  blocker: StartBlocker | null;
  send: PersonalCoachSend["send"];
  wait: PersonalCoachSend["wait"];
  reportWaitRefusal: (refusal: WaitingQuestionRefusal | null) => void;
  reportBlocker: (blocker: StartBlocker | null) => void;
  begin: (work: StartWork) => Promise<void>;
  reportNotReadyInTime: () => void;
}) {
  const { t } = useTranslation();
  const atoms = useAtomStore();
  const documentId = useStore(board.tree, (state) => state.documentId);
  const currentFen = useStore(board.tree, (state) => state.currentNode().fen);

  const explain = (text: string) => {
    // The lines of an earlier Explain are over.
    reportWaitRefusal(null);
    reportBlocker(null);
    if (!blocker) {
      send(text);
      return;
    }
    const waiting = atoms.get(personalWaitingQuestionAtom)?.request;
    const joinsThisGame =
      !waiting || (waiting.board?.tab === board.tab && waiting.board.documentId === documentId);
    if (blocker === "running" && joinsThisGame) {
      const refusal = wait(text);
      if (refusal === null) return;
      if (refusal !== "notReady") {
        reportWaitRefusal(refusal);
        fillEmptyDraft(atoms, text);
        return;
      }
    }
    fillEmptyDraft(atoms, text);
    reportBlocker(blocker);
  };

  useTakeRequest({
    requestAtom: useTabAtom(coachExplainRequestFamily),
    settled,
    maxAgeMs: COACH_EXPLAIN_REQUEST_MAX_AGE_MS,
    // Practice feedback is about a stored session, not the board's position: a move on the board
    // does not drop it.
    isStale: (request) =>
      request.kind !== "practiceFeedback" &&
      (request.documentId !== documentId || request.fen !== currentFen),
    staleKey: `${documentId}:${currentFen}`,
    onExpired: reportNotReadyInTime,
    take: (request) => {
      if (request.kind === "practiceFeedback") {
        const session = request.practiceSession;
        if (!session) return;
        // Bound to the request only: the board may change while the start question is open.
        void begin(
          practiceFeedbackWork(session, t("PersonalCoach.PracticeFeedback.FirstMessage"), send, t),
        );
        return;
      }
      const text = request.question.trim();
      if (text === "") return;
      if (request.kind !== "debrief") {
        explain(text);
        return;
      }
      const tree = board.tree;
      const requestKey = request.analysisKey;
      const requestDocument = request.documentId;
      // The board part is built before the question, so a part that cannot be built leaves the
      // conversation as it was; the moves it was built from must still be the tab's at the end.
      let prepared: PersonalBoardSend | null = null;
      void begin({
        stillValid: () =>
          tree.getState().documentId === requestDocument &&
          (prepared === null ||
            (tree.getState().root === prepared.root && !personalBoardAbandoned(atoms, prepared))),
        prepare: async () => {
          const boardSend = personalBoardSend(atoms, board, true);
          if (!boardSend) return "dropped";
          const { buildPersonalBoardInput } = await import("@/state/personalCoachBoard");
          const input = await buildPersonalBoardInput(boardSend, () =>
            personalBoardAbandoned(atoms, boardSend),
          );
          if (input === null) return "dropped";
          if (!input.analysisKey) return "failed";
          if (input.analysisKey !== requestKey) return "movesChanged";
          boardSend.prepared = input;
          prepared = boardSend;
          return "ready";
        },
        failedNotice: t("PersonalCoach.Debrief.GameUnreadable"),
        send: () => {
          if (prepared) send(text, { debrief: true, boardSend: prepared });
        },
      });
    },
  });

  return null;
}

/**
 * Consumes the Coach page's start request in the dock (step 4, K5) once the lists have settled:
 * a pattern review reads its games packet first and does not start, with its line, when the
 * games cannot be read or their read was cancelled while the request is still current; talking a
 * review through and planning with the Coach need nothing first, and a plan's question waits in an
 * empty composer while the Coach cannot send yet; feedback on a practice session waits for its
 * writes first (f-20261212-03). All four start through the start procedure,
 * whose token drops a result silently when the body was left, the connection changed or a newer request came. A
 * request that was already older than its lifetime is dropped silently; one whose lifetime ends
 * while it waits for the lists says that the Coach was not ready in time.
 */
export function CoachPageStartRequests({
  settled,
  blocker,
  send,
  begin,
  reportNotReadyInTime,
}: {
  settled: boolean;
  blocker: StartBlocker | null;
  send: PersonalCoachSend["send"];
  begin: (work: StartWork) => Promise<void>;
  reportNotReadyInTime: () => void;
}) {
  const { t } = useTranslation();
  const atoms = useAtomStore();

  useTakeRequest({
    requestAtom: personalStartRequestAtom,
    settled,
    maxAgeMs: PERSONAL_START_REQUEST_MAX_AGE_MS,
    isStale: () => false,
    staleKey: "",
    onExpired: reportNotReadyInTime,
    take: (request) => {
      if (request.kind === "planWithCoach") {
        // While the Coach cannot send yet, the question waits in an empty composer, never over a
        // draft the player typed; the procedure then names what blocks it (step 8, R3.3).
        if (blocker) fillEmptyDraft(atoms, request.question);
        void begin({
          stillValid: () => true,
          prepare: async () => "ready",
          failedNotice: "",
          send: () => send(request.question),
        });
        return;
      }
      if (request.kind === "practiceFeedback") {
        void begin(practiceFeedbackWork(request.practiceSession, request.question, send, t));
        return;
      }
      if (request.kind === "reviewTalk") {
        // Nothing to read first and nothing that can go stale beyond the procedure's own token.
        void begin({
          stillValid: () => true,
          prepare: async () => "ready",
          failedNotice: "",
          send: () => send(request.question, { work: "reviewTalk" }),
        });
        return;
      }
      let packet: string | null = null;
      void begin({
        stillValid: () => true,
        prepare: async () => {
          packet = await loadGamesPacket(request.filters);
          return packet === null ? "failed" : "ready";
        },
        failedNotice: t("PersonalCoach.PatternReview.GamesUnreadable"),
        send: () => {
          if (packet !== null) {
            send(request.question, { work: "patternReview", gamesPacket: packet });
          }
        },
      });
    },
  });

  return null;
}
