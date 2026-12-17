import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useSetAtom } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PersonalPuzzleLink, PracticePuzzleRecord } from "@/bindings";
import { actualEvaluation, trainingFeedbackMessage } from "@/components/chessriddle/trainingLabels";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { tabsAtom } from "@/state/atoms";
import { recordedPuzzleTree } from "@/utils/chessRiddleTraining";
import { formatEvaluation } from "@/utils/trainingEvaluation";
import { createTab, runTabCreation } from "@/utils/tabs";

/** The comment on a recorded puzzle's start: which puzzle it is and how the attempt was judged. */
function recordedPuzzleComment(record: PracticePuzzleRecord, t: TFunction, locale: string): string {
    const { verdict } = record.puzzle;
    const { evaluation } = verdict;
    const actual = evaluation && actualEvaluation(evaluation, t);
    return [
        t("PersonalCoach.PuzzleLink.Label", { id: record.puzzleId }),
        t("Training.PuzzleRating", { rating: Math.round(verdict.puzzleRating) }),
        verdict.tooShort
            ? null
            : verdict.isCorrect
              ? t("Training.Feedback.Correct")
              : t("Training.Incorrect"),
        evaluation &&
            evaluation.guess !== null &&
            `${t("Training.Evaluation.YourGuess")}: ${formatEvaluation(evaluation.guess)}`,
        actual && `${t("Training.Evaluation.Actual")}: ${actual.value}`,
        actual?.note,
        // A comment is saved with the game, so its moves stay in the stored notation.
        trainingFeedbackMessage(verdict.feedback, t, (san) => san, locale),
    ]
        .filter(Boolean)
        .join(" · ");
}

export const puzzleLinkKey = (puzzle: PersonalPuzzleLink) => `${puzzle.session}:${puzzle.attempt}`;

/**
 * Opens a puzzle a Coach answer links to in a new analysis tab. A newer click, or unmounting,
 * drops the answer of the one before.
 */
export function useOpenRecordedPuzzle() {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const setTabs = useSetAtom(tabsAtom);
    const [openingKey, setOpeningKey] = useState<string | null>(null);
    const request = useRef(0);
    useEffect(
        () => () => {
            request.current += 1;
        },
        [],
    );
    const open = useCallback(
        async (link: PersonalPuzzleLink) => {
            const own = ++request.current;
            const isCurrent = () => request.current === own;
            setOpeningKey(puzzleLinkKey(link));
            try {
                const record = await tauri.coachPracticePuzzle(link.session, link.attempt);
                if (!isCurrent()) return;
                const initialTree = recordedPuzzleTree(record, {
                    start: recordedPuzzleComment(record, t, i18n.resolvedLanguage || i18n.language),
                    correctMove: t("PersonalCoach.PuzzleLink.CorrectMove"),
                    solution: t("PersonalCoach.PuzzleLink.Solution"),
                });
                await runTabCreation({
                    create: () =>
                        createTab({
                            tab: {
                                name: t("PersonalCoach.PuzzleLink.Label", { id: record.puzzleId }),
                                type: "analysis",
                            },
                            setTabs,
                            initialTree,
                        }),
                    onSuccess: () => navigate({ to: "/" }),
                    onError: (error) =>
                        notifyUnlessCancelled(t("PersonalCoach.PuzzleLink.Failed"), error),
                });
            } catch (error) {
                if (!isCurrent()) return;
                const code = coachErrorCode(error);
                if (code === "cancelled") return;
                const gone = code === "notFound";
                // The other codes of the store say nothing a reader could act on.
                notifications.show({
                    color: gone ? "warning" : "danger",
                    message: gone
                        ? t("PersonalCoach.PuzzleLink.Gone")
                        : t("PersonalCoach.PuzzleLink.Failed"),
                });
            } finally {
                if (isCurrent()) setOpeningKey(null);
            }
        },
        [i18n, navigate, setTabs, t],
    );
    return { open, openingKey };
}
