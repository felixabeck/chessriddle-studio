import type { TFunction } from "i18next";
import type { RunDifficulty, RunFocus, RunOrigin, RunPhase } from "@/bindings";
import { motifLabel } from "@/components/chessriddle/trainingLabels";

export function phaseLabel(phase: RunPhase, t: TFunction): string {
    return {
        warmup: t("TrainingRun.Phase.Warmup"),
        main: t("TrainingRun.Phase.Main"),
        cooldown: t("TrainingRun.Phase.Cooldown"),
    }[phase];
}

export function focusLabel(focus: RunFocus, t: TFunction): string {
    return {
        tactics: t("Training.Tactics"),
        visualization: t("TrainingRun.Visualization"),
    }[focus];
}

export function runDifficultyLabel(difficulty: RunDifficulty, t: TFunction): string {
    return {
        easy: t("TrainingRun.Easy"),
        normal: t("Training.Difficulty.Normal"),
        difficult: t("TrainingRun.Difficult"),
    }[difficulty];
}

/** What a session was started from, in one line. */
export function originLabel(origin: RunOrigin, t: TFunction): string {
    const parts =
        origin.kind === "plan"
            ? [origin.name]
            : [
                  t("TrainingRun.Quickstart"),
                  focusLabel(origin.choice.focus, t),
                  runDifficultyLabel(origin.choice.difficulty, t),
                  ...(origin.choice.motif ? [motifLabel(origin.choice.motif, t)] : []),
              ];
    const { minutes } = origin.kind === "plan" ? origin : origin.choice;
    return [...parts, t("Training.Settings.Minutes", { minutes })].join(" · ");
}
