import type { TFunction } from "i18next";
import type { RunDifficulty, RunFocus, RunOrigin, RunPhase } from "@/bindings";
import { DIFFICULTY_GLYPHS } from "@/components/chessriddle/motifCatalog";
import { motifLabel } from "@/components/chessriddle/trainingLabels";
import { emojiOf } from "@/components/common/iconCatalog";

export const FOCUS_GLYPHS: Record<RunFocus, string> = {
    tactics: emojiOf("tactics"),
    visualization: emojiOf("visualization"),
};

export const PHASE_GLYPHS: Record<RunPhase, string> = {
    warmup: emojiOf("phaseWarmup"),
    main: emojiOf("phaseMain"),
    cooldown: emojiOf("phaseCooldown"),
};

/** The first, middle and last step of the website's five puzzle difficulties. */
export const RUN_DIFFICULTY_GLYPHS: Record<RunDifficulty, string> = {
    easy: DIFFICULTY_GLYPHS[0],
    normal: DIFFICULTY_GLYPHS[2],
    difficult: DIFFICULTY_GLYPHS[4],
};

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
