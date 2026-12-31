import type { Page } from "@playwright/test";
import {
    test,
    expect,
    activeWorkspaceTab,
    createLiveGameState,
    focusByKeyboard,
    seedAnalysisEngines,
    seedGameEngine,
    waitForTransitionsSettled,
} from "./fixtures";
import { deserializeStorageValue } from "../src/state/store/debouncedStorage";

const liveState = createLiveGameState();
const moves = [
    {
        uci: "e2e4",
        san: "e4",
        clock: null,
        whiteTime: null,
        blackTime: null,
        fenAfter: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    },
];
const result = {
    type: "interrupted",
    reason: "engineFailure",
    snapshot: {
        kind: "protocol-failure",
        exitStatus: { code: 1, signal: null },
        reason: "Invalid engine command",
        entries: [
            { type: "infoString", value: "Invalid engine command" },
            { type: "stderr", value: "Safe final engine diagnostic" },
            { type: "truncated" },
        ],
    },
};

/** Starts a game against the seeded engine and returns the id the renderer gave it. */
async function startEngineGame(page: Page) {
    await page.goto("/");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await page.getByText("Engine", { exact: true }).last().click();
    await page.getByRole("button", { name: "Start game", exact: true }).click();
    await expect(page.getByRole("button", { name: "Resign", exact: true })).toBeVisible();
    const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    const gameId = invocations.find(({ command }) => command === "start_game")?.args.gameId;
    expect(gameId).toBeTruthy();
    return gameId;
}

for (const delivery of ["event", "snapshot"] as const) {
    test(`game-interruption: ${delivery} preserves the board without a chess result`, async ({
        page,
        mockScenario,
        emitTauriEvent,
    }) => {
        await page.clock.setFixedTime(new Date("2026-10-12T12:00:00Z"));
        if (delivery === "event") {
            await page.addInitScript(() =>
                localStorage.setItem("erase-drawables-on-click", "false"),
            );
        }
        await seedGameEngine(page);
        await mockScenario({
            commands: {
                start_game: { gameState: liveState },
                get_game_state: { gameState: liveState },
            },
        });
        const gameId = await startEngineGame(page);
        const terminal = { ...liveState, revision: 3, moves, status: { finished: { result } } };
        if (delivery === "snapshot") {
            await page.evaluate(
                (gameState) =>
                    window.__E2E_TAURI__.configure({
                        commands: {
                            get_game_state: { gameState },
                        },
                    }),
                terminal,
            );
        } else {
            await emitTauriEvent({
                event: "game-over-event",
                payload: {
                    gameId,
                    session: 1,
                    revision: 3,
                    result,
                    moves,
                },
            });
        }
        const notice = page.getByRole("alert");
        await expect(notice).toHaveText(
            "Game interrupted: Invalid engine command (Engine exited with code 1)",
        );
        await emitTauriEvent({
            event: "game-over-event",
            payload: {
                gameId,
                session: 1,
                revision: 3,
                result,
                moves,
            },
        });
        await expect(notice).toHaveCount(1);
        await expect(page.getByRole("cell", { name: "e4, White Pawn", exact: true })).toHaveCount(
            1,
        );
        const tab = await activeWorkspaceTab(page);
        await expect
            .poll(async () => {
                const stored = await page.evaluate(
                    (tabId) => sessionStorage.getItem(String(tabId)),
                    tab?.value,
                );
                return stored
                    ? deserializeStorageValue<{ state: { headers: { result: string } } }>(stored)
                          ?.state.headers.result
                    : null;
            })
            .toBe("*");
        if (delivery === "event") {
            await expect(page).toHaveScreenshot("game-interrupted.png", { fullPage: true });
        }
        await page.getByRole("button", { name: "Logs", exact: true }).click();
        await expect(page.getByText("Terminal diagnostics", { exact: true })).toBeVisible();
        await expect(page.getByText("Safe final engine diagnostic", { exact: true })).toBeVisible();
        if (delivery === "event") {
            await expect(page).toHaveScreenshot("game-terminal-logs.png", { fullPage: true });
        }
        await page.getByRole("button", { name: "Close engine logs", exact: true }).click();
        await page.getByRole("button", { name: "New Game", exact: true }).click();
        await expect(notice).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Start game", exact: true })).toBeVisible();
    });
}

test("game-finished: a loss on time is explained, marked at its last move, and leaves the engine log readable", async ({
    page,
    mockScenario,
    emitTauriEvent,
}) => {
    await seedGameEngine(page);
    await mockScenario({
        commands: {
            start_game: { gameState: liveState },
            get_game_state: { gameState: liveState },
            get_game_engine_logs: { result: [{ type: "engine", value: "bestmove e7e5" }] },
        },
    });
    const gameId = await startEngineGame(page);
    await emitTauriEvent({
        event: "game-over-event",
        payload: {
            gameId,
            session: 1,
            revision: 3,
            result: { type: "blackWins", reason: "timeout" },
            moves,
        },
    });
    const reason = page.getByRole("status").filter({ hasText: "A player ran out of time" });
    await expect(reason).toBeVisible();
    await expect(page.locator("[data-notation-game-end]")).toHaveText(
        "0-1 · Black wins · Time forfeit",
    );
    await page.getByRole("button", { name: "Logs", exact: true }).click();
    await expect(page.getByText("bestmove e7e5", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close engine logs", exact: true }).click();
    await page.getByRole("button", { name: "New Game", exact: true }).click();
    await expect(reason).toHaveCount(0);
});

test("play form: an engine opponent without a clock explains its search limit", async ({
    page,
}) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await page.getByText("Engine", { exact: true }).last().click();
    // A new engine opponent plays per move, without a clock, and thinks 3 seconds by default.
    await expect(page.getByText("Per move", { exact: true })).toBeVisible();
    const help = page.getByText("Thinking time for each move the engine plays.", { exact: true });
    await expect(help).toBeVisible();
    // The first Stack is the search-limit control with its help line, the second the engine
    // opponent's settings that hold it, so the shot keeps the line between its neighbours.
    const form = help.locator("xpath=ancestor::div[contains(@class, 'mantine-Stack-root')][2]");
    await expect(form).toHaveScreenshot("opponent-search-limit-help.png");
    // Leaving the emptied field keeps the engine's thinking time.
    const time = page.getByRole("textbox", { name: "Thinking time", exact: true });
    await expect(time).toHaveValue("3");
    await time.fill("");
    await expect(time).toHaveValue("");
    await time.blur();
    await expect(time).toHaveValue("3");
});

test("play form: an engine with a strength limit offers a target rating, and its threads stay under Advanced settings", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            get_engine_config: {
                result: {
                    name: "E2E Stockfish",
                    options: [
                        { type: "check", value: { name: "UCI_LimitStrength", default: false } },
                        {
                            type: "spin",
                            value: { name: "UCI_Elo", default: 1320, min: 1320, max: 3190 },
                        },
                    ],
                },
            },
        },
    });
    await seedAnalysisEngines(page, [
        {
            id: "stockfish",
            name: "Stockfish 19",
            handleId: "engine-handle",
            settings: [
                { type: "string", name: "Threads", value: "1" },
                { type: "string", name: "Hash", value: "256" },
            ],
        },
    ]);
    await page.goto("/");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    const black = page.getByRole("group", { name: "Black", exact: true });
    await black.getByText("Engine", { exact: true }).first().click();
    await expect(black.getByText("Full strength", { exact: true })).toBeVisible();
    await black.getByText("Limited", { exact: true }).click();
    const rating = black.getByRole("slider", { name: "Target Elo", exact: true });
    await expect(rating).toHaveAttribute("aria-valuenow", "1320");
    // Focus returns to the board after a pointer action; a keyboard user reaches the slider.
    await focusByKeyboard(rating);
    await expect(rating).toBeFocused();
    // Each step builds on the one before while the player's settings are still being saved.
    for (let elo = 1330; elo <= 1500; elo += 10) {
        await page.keyboard.press("ArrowRight");
        await expect(rating).toHaveAttribute("aria-valuenow", String(elo));
    }
    await expect(black.getByText("About 1500 Elo", { exact: true })).toBeVisible();
    // An engine on Per move keeps its own time, so the same-clock option is not offered.
    await expect(page.getByText("Same clock for both sides", { exact: true })).toHaveCount(0);
    const advanced = black.getByRole("button", { name: "Advanced settings", exact: true });
    await expect(advanced).toHaveAttribute("aria-expanded", "false");
    // Each segment indicator is placed by Mantine after measuring; the shot waits until every one
    // covers its chosen segment on all four edges.
    await expect
        .poll(() =>
            black.evaluate((group) =>
                [...group.querySelectorAll(".mantine-SegmentedControl-root")].every((root) => {
                    const indicator = root.querySelector(".mantine-SegmentedControl-indicator");
                    const active = root.querySelector(
                        ".mantine-SegmentedControl-control[data-active]",
                    );
                    if (!indicator || !active) return false;
                    const a = indicator.getBoundingClientRect();
                    const b = active.getBoundingClientRect();
                    return (["top", "left", "bottom", "right"] as const).every(
                        (edge) => Math.abs(a[edge] - b[edge]) < 0.5,
                    );
                }),
            ),
        )
        .toBe(true);
    await waitForTransitionsSettled(page);
    await expect(black).toHaveScreenshot("opponent-engine-strength.png");
    await advanced.click();
    await expect(advanced).toHaveAttribute("aria-expanded", "true");
    await expect(black.getByText("Size of Hash", { exact: true })).toBeVisible();
});
