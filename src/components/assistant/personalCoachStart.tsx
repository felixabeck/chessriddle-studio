import { Button, Stack, Text } from "@mantine/core";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { ProposedTakeaway } from "@/bindings";
import AppModal from "@/components/common/AppModal";
import type { AiModelSelectionState } from "@/components/panels/coach/AiModelSelection";
import {
  COACH_EXPLAIN_REQUEST_MAX_AGE_MS,
  coachExplainRequestFamily,
  gameNoteRequestFamily,
} from "@/state/atoms";
import {
  personalConversationAtom,
  type PersonalGameNoteProposalMessage,
  personalRunningTurnAtom,
} from "@/state/personalCoach";
import type { TreeStore } from "@/state/store/tree";
import { useTabAtom } from "@/state/tabScope";
import { proposalMoveIndex } from "@/utils/coach/gameNoteProposal";
import { computeAnalysisKeyFromRoot } from "@/utils/coach/reviewDocuments";
import { type GameNoteProposalActions, GameNoteProposalCard } from "../coach/GameNoteProposalCard";
import { warnSafely } from "@/platform/errors";
import { personalBoardAbandoned, startNewPersonalConversation } from "@/state/personalCoachTurns";
import type { PersonalBoardSend } from "@/state/personalCoachBoard";
import {
  type PersonalCoachBoardContext,
  type PersonalSendOptions,
  personalBoardSend,
} from "./usePersonalCoachSend";

/**
 * Why a piece of work cannot start now (step 4, K3 and K5), in the order the body names them: no
 * connection chosen, the models could not be loaded, the personal coach is not turned on for the
 * chosen connection, no model, no engine (at the board), a running answer.
 */
export type StartBlocker =
  | "noConnection"
  | "modelsFailed"
  | "notTurnedOn"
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
  const { chosen, modelsState, connection } = selection;
  if (!chosen.connection) return "noConnection";
  if (modelsState.connection === connection && modelsState.status === "failed") {
    return "modelsFailed";
  }
  if (!connectionAccepted) return "notTurnedOn";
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
    case "notTurnedOn":
      return t("PersonalCoach.Start.NotTurnedOn");
    case "noModel":
      return t("PersonalCoach.Start.NoModel");
    case "noEngine":
      return t("PersonalCoach.Start.NoEngine");
    case "running":
      return t("PersonalCoach.Start.Running");
  }
}

export type StartAnswer = "new" | "continue" | "notNow";

/** One piece of work that begins with a fixed first message (debrief, pattern review, review). */
export type StartWork = {
  /** Whether the work is still the request's: checked after every wait and the question. */
  stillValid: () => boolean;
  /** Gets what the request needs; `"failed"` shows `failedNotice` and sends nothing. */
  prepare: () => Promise<"ready" | "failed" | "dropped">;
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
  const [notice, setNotice] = useState<string | null>(null);
  const [question, setQuestion] = useState<((answer: StartAnswer) => void) | null>(null);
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
    };
  }, []);

  const begin = useCallback(
    async (work: StartWork) => {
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
        setNotice(startBlockerText(t, blocked));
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
      if (prepared === "failed") {
        release();
        setNotice(work.failedNotice);
        return;
      }
      let answer: StartAnswer = "continue";
      if (atoms.get(personalConversationAtom).messages.length > 0) {
        answer = await new Promise<StartAnswer>((resolve) =>
          setQuestion(() => (chosen: StartAnswer) => {
            setQuestion(null);
            resolve(chosen);
          }),
        );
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
        release();
        setNotice(startBlockerText(t, stillBlocked));
        return;
      }
      if (answer === "new") startNewPersonalConversation(atoms);
      release();
      work.send();
    },
    [atoms, t],
  );

  return { starting, notice, setNotice, question, begin };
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
 * Consumes the Review panel's request for the board's Coach panel (step 4, K3) once the lists
 * have settled, with today's rules for a changed document, a changed position and the lifetime.
 * Explain is an ordinary question with the board part, or the draft when it cannot be sent now;
 * a debrief starts through the start procedure, and its moves must still have the request's
 * analysis key. Rendered only in a board panel.
 */
export function BoardCoachRequests({
  board,
  settled,
  blocker,
  send,
  setDraft,
  begin,
}: {
  board: PersonalCoachBoardContext;
  settled: boolean;
  blocker: StartBlocker | null;
  send: (text: string, options?: PersonalSendOptions) => void;
  setDraft: (text: string) => void;
  begin: (work: StartWork) => Promise<void>;
}) {
  const { t } = useTranslation();
  const atoms = useAtomStore();
  const requestAtom = useTabAtom(coachExplainRequestFamily);
  const request = useAtomValue(requestAtom);
  const documentId = useStore(board.tree, (state) => state.documentId);
  const currentFen = useStore(board.tree, (state) => state.currentNode().fen);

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
    if (
      request.documentId !== documentId ||
      request.fen !== currentFen ||
      ageMs > COACH_EXPLAIN_REQUEST_MAX_AGE_MS
    ) {
      clearIfCurrent();
      return undefined;
    }
    if (!settled) {
      const timer = setTimeout(
        clearIfCurrent,
        Math.max(0, COACH_EXPLAIN_REQUEST_MAX_AGE_MS - ageMs) + 1,
      );
      return () => clearTimeout(timer);
    }
    if (!clearIfCurrent()) return undefined;
    const text = request.question.trim();
    if (text === "") return undefined;
    if (request.kind !== "debrief") {
      if (blocker) setDraft(text);
      else send(text);
      return undefined;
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
        if (input.analysisKey !== requestKey) return "dropped";
        boardSend.prepared = input;
        boardSend.analysisKey = input.analysisKey;
        prepared = boardSend;
        return "ready";
      },
      failedNotice: t("PersonalCoach.Debrief.GameUnreadable"),
      send: () => {
        if (prepared) send(text, { debrief: true, boardSend: prepared });
      },
    });
    return undefined;
  }, [
    atoms,
    begin,
    blocker,
    board,
    currentFen,
    documentId,
    request,
    requestAtom,
    send,
    setDraft,
    settled,
    t,
  ]);

  return null;
}

/**
 * The proposal card in a board panel: its actions work while the tab's game still has the moves
 * the proposal was made for (K4); otherwise it shows as text.
 */
export function BoardGameNoteProposal({
  proposal,
  store,
}: {
  proposal: PersonalGameNoteProposalMessage;
  store: TreeStore;
}) {
  const atoms = useAtomStore();
  const requestAtom = useTabAtom(gameNoteRequestFamily);
  const root = useStore(store, (state) => state.root);
  const [currentKey, setCurrentKey] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setCurrentKey(null);
    computeAnalysisKeyFromRoot(root)
      .then((key) => {
        if (active) setCurrentKey(key);
      })
      .catch((cause: unknown) => {
        // The card stays text only (fail closed); the failure is logged, not hidden.
        warnSafely(
          `Personal Coach: the analysis key for a proposed note failed (${String(cause)})`,
        );
        if (active) setCurrentKey(null);
      });
    return () => {
      active = false;
    };
  }, [root]);

  const actions = useMemo<GameNoteProposalActions | null>(() => {
    if (!proposal.analysisKey || currentKey !== proposal.analysisKey) return null;
    let mainlineLength = 0;
    for (let node = root; node.children.length > 0; node = node.children[0]) mainlineLength++;
    return {
      moveIndexOf: (takeaway: ProposedTakeaway) => {
        const index = proposalMoveIndex(root.fen, takeaway.moveNumber, takeaway.side);
        return index !== null && index < mainlineLength ? index : null;
      },
      goToMove: (index: number) => store.getState().goToMove(Array<number>(index).fill(0)),
      review: () =>
        atoms.set(requestAtom, {
          id: crypto.randomUUID(),
          proposal: { analysisKey: proposal.analysisKey!, note: proposal.note },
        }),
    };
  }, [atoms, currentKey, proposal, requestAtom, root, store]);

  return <GameNoteProposalCard proposal={proposal} actions={actions} />;
}
