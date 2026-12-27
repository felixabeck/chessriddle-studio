import type { TFunction } from "i18next";
import type { TrainingActivity, TrainingArea, TrainingSessionNote } from "@/bindings";
import type { EmojiId } from "@/components/common/iconCatalog";

/** What a task or an area can name (#21), in the order the dialogs offer it. */
export const TRAINING_ACTIVITIES = [
    "chessriddle",
    "practice",
    "offlinePuzzles",
    "endgames",
    "coordinates",
    "onlineGames",
    "gameAnalysis",
] as const satisfies readonly TrainingActivity[];

/** An activity's name as the training page shows it. */
export function activityLabel(t: TFunction, activity: TrainingActivity): string {
    switch (activity) {
        case "chessriddle":
            return t("Coach.Training.Activity.Chessriddle");
        case "practice":
            return t("Coach.Training.Activity.Practice");
        case "offlinePuzzles":
            return t("Coach.Training.Activity.OfflinePuzzles");
        case "endgames":
            return t("Coach.Training.Activity.Endgames");
        case "coordinates":
            return t("Coach.Training.Activity.Coordinates");
        case "onlineGames":
            return t("Coach.Training.Activity.OnlineGames");
        case "gameAnalysis":
            return t("Coach.Training.Activity.GameAnalysis");
    }
}

type AutomaticEntry = Pick<
    TrainingSessionNote,
    "source" | "solvedElsewhere" | "exercises" | "subject"
>;

/** What an automatic entry records, such as "Repertoire practice"; `null` for one logged by hand. */
export function entryActivityLabel(t: TFunction, note: AutomaticEntry): string | null {
    if (!note.source) return null;
    return note.solvedElsewhere
        ? t("Coach.Training.Activity.ChessriddleElsewhere")
        : activityLabel(t, note.source);
}

/** The line under an entry Studio logged by itself (#21); `null` for one logged by hand. */
export function automaticEntryLine(t: TFunction, note: AutomaticEntry): string | null {
    const trainer = entryActivityLabel(t, note);
    if (trainer === null) return null;
    if (note.subject)
        return t("Coach.Training.Session.AutomaticGame", { trainer, subject: note.subject });
    if (note.exercises === null) return t("Coach.Training.Session.AutomaticPlain", { trainer });
    return t("Coach.Training.Session.Automatic", { trainer, count: note.exercises });
}

/** The icon of each activity's kind of training; an area shows the one of its first activity. */
const ACTIVITY_ICONS: Record<TrainingActivity, EmojiId> = {
    chessriddle: "puzzles",
    offlinePuzzles: "puzzles",
    coordinates: "puzzles",
    practice: "repertoire",
    endgames: "repertoire",
    onlineGames: "play",
    gameAnalysis: "analysis",
};

/** The chart colours in the order areas take them: red comes last, because it reads as a warning. */
const AREA_COLOURS = [1, 2, 6, 4, 7, 8, 5, 3];

/** How an area looks wherever its minutes are shown: its icon and its colour by its place in the plan. */
export type AreaLook = { icon: EmojiId; colour: string };

export function areaLook(area: Pick<TrainingArea, "activities">, index: number): AreaLook {
    const [first] = area.activities;
    return {
        icon: first ? ACTIVITY_ICONS[first] : "coachTraining",
        colour: `var(--cf-chart-${AREA_COLOURS[index % AREA_COLOURS.length]})`,
    };
}
