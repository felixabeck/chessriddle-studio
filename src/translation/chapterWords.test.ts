import { beforeAll, expect, test } from "vitest";
import i18n, { initializeI18n } from "@/i18n";

beforeAll(() => initializeI18n());

test("a repertoire's games are called chapters, other games stay games", () => {
    const words = (context?: "chapter") => [
        i18n.t("Files.GameCountSuffix", { count: 21, number: "21", context }),
        i18n.t("Files.RemoveGames", { count: 1, context }),
        i18n.t("Files.RemoveGames", { count: 2, context }),
        i18n.t("Databases.NewGame", { context }),
        i18n.t("Tab.UnsavedChangesConfirmSwitchGame", { context }),
        i18n.t("Tab.UnsavedChangesConfirmAddGame", { context }),
    ];
    expect(words()).toEqual([
        "21 games",
        "Remove 1 game",
        "Remove 2 games",
        "New game",
        "You have unsaved changes. Do you want to save them before opening the other game?",
        "You have unsaved changes. Do you want to save them before adding a game?",
    ]);
    expect(words("chapter")).toEqual([
        "21 chapters",
        "Remove 1 chapter",
        "Remove 2 chapters",
        "New chapter",
        "You have unsaved changes. Do you want to save them before opening the other chapter?",
        "You have unsaved changes. Do you want to save them before adding a chapter?",
    ]);
});
