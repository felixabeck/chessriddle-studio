import { fileURLToPath } from "node:url";
import { expect, scrollbarFreeScreenshot, test, waitForTransitionsSettled } from "./fixtures";
import { showGamesTab } from "./coachGamesTabs";

const coachCardScreenshot = fileURLToPath(new URL("./coach-card-screenshot.css", import.meta.url));

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function game(id: number, white: string, black: string) {
    return {
        id,
        fen: START_FEN,
        event: "Club Championship",
        event_id: 1,
        site: "Local",
        site_id: 1,
        date: `2026.11.${String(10 + id).padStart(2, "0")}`,
        time: "18:30:00",
        round: String(id),
        white,
        white_id: id * 2,
        white_elo: null,
        black,
        black_id: id * 2 + 1,
        black_elo: null,
        result: "1-0",
        time_control: "5400+30",
        eco: "C20",
        ply_count: 14,
        moves: "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 1-0",
    };
}

test("the unmatched-games warning names the most frequent player and adds the name with one click", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    const dbHandle = { id: { id: "db-own-1" }, kind: "database" };

    await page.addInitScript(() => {
        localStorage.setItem(
            "own-games-identity",
            JSON.stringify({
                names: ["FelixB"],
                sources: [{ kind: "database", fileName: "my-games.db3" }],
            }),
        );
        localStorage.setItem(
            "engines",
            JSON.stringify({
                version: 1,
                value: [
                    {
                        type: "local",
                        id: "sf-local",
                        name: "Stockfish 17",
                        version: "17",
                        handle: { id: { id: "eng-sf-1" }, kind: "engine" },
                        filename: "stockfish",
                        loaded: true,
                    },
                ],
                receipts: {},
            }),
        );
    });

    await mockScenario({
        commands: {
            list_workspace_databases: {
                result: {
                    entries: [
                        {
                            handle: dbHandle,
                            filename: "my-games.db3",
                            availability: "available",
                        },
                    ],
                    unread: [],
                },
            },
            get_db_info: {
                result: {
                    status: "ready",
                    filename: "my-games.db3",
                    title: "My Games",
                    description: "",
                    player_count: 5,
                    event_count: 1,
                    game_count: 4,
                    storage_size: 1024,
                    indexed: true,
                },
            },
            get_games: {
                result: {
                    data: [
                        game(1, "Beck, Felix", "Linseisen, Stefan"),
                        game(2, "Mayer, Anna", "Beck, Felix"),
                        game(3, "Beck, Felix", "Huber, Jonas"),
                        game(4, "Mayer, Anna", "Huber, Jonas"),
                    ],
                    count: 4,
                },
            },
            // Every listed game counts as reviewed already, so the pass ends after the listing.
            review_cache_reconcile_source: {
                result: { pending: [], counts: { reviewed: 0, failed: 0 } },
            },
        },
    });

    await page.goto("/");
    await page
        .getByRole("navigation")
        .getByRole("link", { name: /^Coach/ })
        .click();
    await expect(page).toHaveURL(/\/coach$/);

    await showGamesTab(page, "setup");
    const card = page.getByTestId("coach-your-games-card");
    const warning = card.getByRole("alert");
    await expect(warning).toContainText(
        "4 games in your sources did not match your names. Add a player name if they are yours. Most of them are played by Beck, Felix.",
    );
    const addSuggested = warning.getByRole("button", { name: "Add Beck, Felix", exact: true });
    await expect(addSuggested).toBeVisible();
    await expect(warning.getByRole("button", { name: "Add a name", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("coach-review-status-text")).toHaveText(
        "Up to date. Waiting for new games.",
    );

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(card).toHaveScreenshot("coach-name-suggestion.png", {
        stylePath: [scrollbarFreeScreenshot, coachCardScreenshot],
    });

    // One click adds the name; the next listing finds its three games and keeps only the game
    // that is nobody's.
    await addSuggested.click();
    await expect(
        card.getByRole("button", { name: "Remove Beck, Felix", exact: true }),
    ).toBeVisible();
    await expect(warning).toContainText(
        "1 game in your sources did not match your names. Add a player name if it is yours.",
    );
    await expect(warning).not.toContainText("Most of them");
    await expect(warning.getByRole("button", { name: "Add a name", exact: true })).toBeVisible();
});
