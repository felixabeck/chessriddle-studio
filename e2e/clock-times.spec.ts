import type { Locator, Page } from "@playwright/test";
import type { NormalizedGame, Token } from "../src/bindings/generated";
import { deserializeStorageValue } from "../src/state/store/debouncedStorage";
import {
    activeWorkspaceTab,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    gameOpeningCommands,
    gameOpeningFixture,
    invocationArgs,
    type MockScenario,
    pgnFileCommands,
    preserveStorageForReload,
    requestClose,
    scrollbarFreeScreenshot,
    selectFilesTreeRow,
    test,
    unsavedChangesDialog,
    waitForFontsSettled,
} from "./fixtures";

const clockGamePgn =
    '[Event "E2E Clock"]\n[White "Weiss"]\n[Black "Schwarz"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 *';

const clockGameTokens: Token[] = [
    { type: "Header", value: { tag: "Event", value: "E2E Clock" } },
    { type: "Header", value: { tag: "White", value: "Weiss" } },
    { type: "Header", value: { tag: "Black", value: "Schwarz" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    { type: "San", value: "e4" },
    { type: "San", value: "e5" },
    { type: "San", value: "Nf3" },
    { type: "Outcome", value: "*" },
];

const scoresheetGamePgn =
    '[Event "E2E Scoresheet"]\n[White "Weiss"]\n[Black "Schwarz"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 *';

const scoresheetGameTokens: Token[] = [
    { type: "Header", value: { tag: "Event", value: "E2E Scoresheet" } },
    { type: "Header", value: { tag: "White", value: "Weiss" } },
    { type: "Header", value: { tag: "Black", value: "Schwarz" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    ...["e4", "e5", "Nf3", "Nc6", "Bb5"].map((san): Token => ({ type: "San", value: san })),
    { type: "Outcome", value: "*" },
];

/** Opens a clock game (by default the three-ply one) from the Library, without any recorded clock. */
async function openClockGame(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    game: { pgn: string; tokens: Token[] } = { pgn: clockGamePgn, tokens: clockGameTokens },
) {
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
            read_games: {
                result: [
                    {
                        pgn: game.pgn,
                        stamp: "e".repeat(64),
                        revision: "e2e-pgn-revision",
                        present: true,
                    },
                ],
            },
            read_game: {
                result: {
                    pgn: game.pgn,
                    stamp: "e".repeat(64),
                    revision: "e2e-pgn-revision",
                    present: true,
                },
            },
            write_game: { result: { stamp: "e".repeat(64), revision: "e2e-pgn-revision" } },
            lex_pgn: { pgnTokens: { [game.pgn]: game.tokens } },
        }),
    });
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
    });

    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(page).toHaveURL("/");
}

/** Types a clock for 1. e4 and leaves the cursor in the field. */
async function typeClockOfFirstMove(page: Page) {
    await page.getByRole("tab", { name: "Annotate", exact: true }).click();
    await page.locator("#bottomRight").getByRole("button", { name: "e4", exact: true }).click();
    await page.getByLabel("Clock", { exact: true }).click();
    await page.keyboard.type("1:23:45");
}

test("a clock still in its field is stored when the window closes", async ({
    page,
    mockScenario,
}) => {
    await openClockGame(page, mockScenario);
    await typeClockOfFirstMove(page);
    const tab = (await activeWorkspaceTab(page))!;

    await requestClose(page);

    await expect.poll(() => invocationArgs(page, "close_settled_window")).toHaveLength(1);
    await expect(unsavedChangesDialog(page)).toHaveCount(0);
    const writes = (await invocationArgs(page, "write_workspace_session_leaf")) as {
        key: string;
        content: string;
    }[];
    const stored = writes.filter((write) => write.key === (tab.treeKey ?? tab.value)).at(-1);
    const tree = deserializeStorageValue<{ state: { root: { children: { clock?: number }[] } } }>(
        stored!.content,
    );
    expect(tree?.state.root.children[0]?.clock).toBe(5025);
});

test("a wheel click on the shown tab asks about a clock still in its field", async ({
    page,
    mockScenario,
}) => {
    await openClockGame(page, mockScenario);
    await typeClockOfFirstMove(page);

    await page.getByRole("tab", { selected: true }).first().click({ button: "middle" });

    await expect(unsavedChangesDialog(page)).toBeVisible();
});

/** The clock pill in one board bar, the hidden one included. */
const clockPill = (bar: Locator) => bar.locator('[class*="whiteClock"], [class*="blackClock"]');

test("Annotate clock entry shows board clocks without a tag and Info preset updates plain words and tooltips", async ({
    page,
    mockScenario,
}) => {
    await openClockGame(page, mockScenario);

    const notation = page.locator("#bottomRight");
    await page.getByRole("tab", { name: "Annotate", exact: true }).click();
    await notation.getByRole("button", { name: "e4", exact: true }).click();

    const clockField = page.getByLabel("Clock", { exact: true });
    await clockField.click();
    await page.keyboard.type("86");
    await page.keyboard.press("Tab");

    // A node clock shows the board clock even without a TimeControl header.
    await expect(page.locator("#left").getByText("1:26:00")).toBeVisible();

    await page.keyboard.type("85");
    await page.keyboard.press("Tab");
    await expect(page.locator("#left").getByText("1:25:00")).toBeVisible();

    // Entering White's second move clock shows time spent on the move.
    await page.keyboard.type("84");
    await page.keyboard.press("Enter");
    await expect(page.locator("#left").getByText("1:24:00")).toBeVisible();
    await expect(page.locator("#left").getByText("02:00")).toBeVisible();

    // Stepping through the moves never moves the board buttons or the clock: the move time keeps
    // its slot even while empty, and the clock is always the bar's last item.
    // Flipped, White's bar (the one with a move time on Nf3) sits on top beside the buttons.
    const topBar = page.locator('[data-board-bar="above"]');
    const bottomBar = page.locator('[data-board-bar="below"]');
    await topBar.getByRole("button", { name: /^Flip Board/ }).click();
    const more = topBar.getByRole("button", { name: "More actions", exact: true });
    const positions = [];
    for (const move of ["e4", "e5", "♘f3"]) {
        await notation.getByRole("button", { name: move, exact: true }).click();
        // White's move time shows only on its second move; measure once it is drawn.
        if (move === "♘f3") await expect(topBar.getByText("02:00")).toBeVisible();
        else await expect(topBar.getByText("02:00")).toHaveCount(0);
        const [button, topClock, bottomClock] = await Promise.all([
            more.boundingBox(),
            clockPill(topBar).boundingBox(),
            clockPill(bottomBar).boundingBox(),
        ]);
        positions.push({ button: button!.x, clockRight: topClock!.x + topClock!.width });
        // Both pills keep one fixed width whatever they show, the hidden one included.
        expect(topClock!.width).toBe(bottomClock!.width);
        // Both clocks end at the same right edge.
        expect(
            Math.abs(topClock!.x + topClock!.width - (bottomClock!.x + bottomClock!.width)),
        ).toBeLessThan(0.5);
    }
    expect(new Set(positions.map((p) => p.button)).size).toBe(1);
    expect(new Set(positions.map((p) => p.clockRight)).size).toBe(1);
    await topBar.getByRole("button", { name: /^Flip Board/ }).click();

    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(page).toHaveScreenshot("clock-times-annotate.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Pick a time control preset in Info and verify plain words + clock tooltips.
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    const timeControlSelect = page.getByRole("textbox", { name: "Time control", exact: true });
    await timeControlSelect.click();
    await page.getByRole("option", { name: "90 min + 30 s per move", exact: true }).click();

    await expect(timeControlSelect).toHaveValue("90 min + 30 s per move");
    await expect(page.locator('#left [data-tooltip="90 min + 30 s per move"]')).toHaveCount(2);

    await page.keyboard.press("Escape");
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(page.locator("#topRight")).toHaveScreenshot("clock-times-info.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Open Custom, fill 90 / 30 / after move 40 / add 30, assert plain words, and capture layout.
    await timeControlSelect.click();
    await page.getByRole("option", { name: "Custom", exact: true }).click();
    const topRight = page.locator("#topRight");
    await topRight.getByLabel("Minutes", { exact: true }).fill("90");
    await topRight.getByLabel("Increment (s)", { exact: true }).fill("30");
    await topRight.getByLabel("After move", { exact: true }).fill("40");
    await topRight.getByLabel("Add (min)", { exact: true }).fill("30");

    await expect(
        topRight.getByText("40 moves in 90 min, then 30 min, + 30 s per move", { exact: true }),
    ).toBeVisible();

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(topRight).toHaveScreenshot("clock-times-info-custom.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("the Annotate clock is one compact line, and its error does not move the comment", async ({
    page,
    mockScenario,
}, testInfo) => {
    await openClockGame(page, mockScenario);
    await page.getByRole("tab", { name: "Annotate", exact: true }).click();
    await page.locator("#bottomRight").getByRole("button", { name: "e4", exact: true }).click();

    await waitForFontsSettled(page);
    const panel = page.locator("#topRight");
    const field = panel.getByLabel("Clock", { exact: true });
    const label = panel.getByText("Clock", { exact: true });
    const comment = panel.locator(".mantine-RichTextEditor-root");
    const [fieldBox, labelBox, commentBox] = await Promise.all([
        field.boundingBox(),
        label.boundingBox(),
        comment.boundingBox(),
    ]);
    // The label stands beside the field, which stays far narrower than the comment editor.
    expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(fieldBox!.x);
    expect(
        Math.abs(labelBox!.y + labelBox!.height / 2 - (fieldBox!.y + fieldBox!.height / 2)),
    ).toBeLessThan(2);
    expect(fieldBox!.width).toBeLessThan(commentBox!.width / 3);

    // The longest usual time fits without scrolling inside the field.
    await field.fill("1:26:00");
    expect(
        await field.evaluate((input: HTMLInputElement) => input.scrollWidth - input.clientWidth),
    ).toBeLessThanOrEqual(0);

    await field.fill("601");
    await field.press("Enter");
    const error = panel.getByText("Invalid clock time", { exact: true });
    await expect(error).toBeVisible();
    const errorBox = await error.boundingBox();
    expect(errorBox!.x).toBeGreaterThanOrEqual(fieldBox!.x + fieldBox!.width);
    expect((await comment.boundingBox())!.y).toBe(commentBox!.y);
    // The WebKit project checks the geometry only; one project pins the pixels.
    if (testInfo.project.name === "clock-times") {
        await expect(panel).toHaveScreenshot("clock-times-annotate-error.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }

    // As narrow as the slimmest layout column: the error is shortened instead of wrapping.
    await panel.evaluate((element) => {
        element.style.width = "210px";
    });
    const oneLine = await error.evaluate((element) => ({
        cut: element.scrollWidth > element.clientWidth,
        overflow: getComputedStyle(element).overflowX,
        textOverflow: getComputedStyle(element).textOverflow,
        height: element.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
    }));
    expect(oneLine.cut).toBe(true);
    expect(oneLine.overflow).toBe("hidden");
    expect(oneLine.textOverflow).toBe("ellipsis");
    expect(oneLine.height).toBeCloseTo(oneLine.lineHeight, 0);
    await expect(error).toHaveAttribute("data-tooltip", "Invalid clock time");
});

test("the further Annotate symbols fill every row but the last in a narrow panel", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await openClockGame(page, mockScenario);
    await page.getByRole("tab", { name: "Annotate", exact: true }).click();
    const panel = page.locator("#topRight");
    await panel.getByRole("button", { name: "Show more annotation symbols", exact: true }).click();

    const symbols = panel.locator('[class*="symbols"] button');
    await expect(symbols).toHaveCount(19);
    // At the start position the symbols are disabled, and no narrower than after a move.
    await expect(symbols.first()).toBeDisabled();
    const widthAtStart = (await symbols.first().boundingBox())!.width;
    await page.locator("#bottomRight").getByRole("button", { name: "e4", exact: true }).click();
    await expect(symbols.first()).toBeEnabled();
    expect((await symbols.first().boundingBox())!.width).toBeCloseTo(widthAtStart, 1);
    await expect(symbols.last()).toBeInViewport({ ratio: 1 });
    const rows = await symbols.evaluateAll((buttons) => {
        const counts = new Map<number, number>();
        for (const button of buttons) {
            const top = (button as HTMLElement).offsetTop;
            counts.set(top, (counts.get(top) ?? 0) + 1);
        }
        return [...counts.values()];
    });
    expect(rows.length).toBeGreaterThan(1);
    expect(new Set(rows.slice(0, -1)).size).toBe(1);
    expect(rows.at(-1)!).toBeLessThanOrEqual(rows[0]);

    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(panel).toHaveScreenshot("clock-times-annotate-symbols.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("double-clicking a board clock opens the clock field of that side's last move, which takes minutes:seconds", async ({
    page,
    mockScenario,
}) => {
    await openClockGame(page, mockScenario);

    const notation = page.locator("#bottomRight");
    const annotateTab = page.getByRole("tab", { name: "Annotate", exact: true });
    await annotateTab.click();
    await notation.getByRole("button", { name: "e4", exact: true }).click();
    const clockField = page.getByLabel("Clock", { exact: true });
    await clockField.click();
    await page.keyboard.type("86");
    await page.keyboard.press("Tab");
    await page.keyboard.type("85");
    await page.keyboard.press("Tab");

    // On Nf3, with another panel showing, Black's clock (top bar) shows the time recorded on e5.
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    await expect(clockField).toHaveCount(0);
    const topBar = page.locator('[data-board-bar="above"]');
    const bottomBar = page.locator('[data-board-bar="below"]');
    await expect(topBar.getByText("1:25:00")).toBeVisible();

    // The double-click must not select the clock's digits.
    expect(
        await clockPill(topBar).evaluate((pill) => {
            const style = getComputedStyle(pill);
            return style.userSelect || style.webkitUserSelect;
        }),
    ).toBe("none");
    await clockPill(topBar).dblclick();
    await expect(annotateTab).toHaveAttribute("aria-selected", "true");
    await expect(clockField).toBeFocused();
    await expect(clockField).toHaveValue("1:25:00");
    expect(
        await clockField.evaluate((input: HTMLInputElement) => [
            input.selectionStart,
            input.selectionEnd,
        ]),
    ).toEqual([0, 7]);

    // Under an hour the time is typed as minutes:seconds; Enter saves it on e5 and goes on to Nf3.
    await page.keyboard.type("59:13");
    await page.keyboard.press("Enter");
    await expect(topBar.getByText("59:13")).toBeVisible();

    // White just moved: its clock opens the field of the current move, Nf3, which has no time yet.
    await page.mouse.move(0, 0);
    await clockPill(bottomBar).dblclick();
    await expect(clockField).toBeFocused();
    await expect(clockField).toHaveValue("");
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("recorded clock times show after their moves in the notation until switched off in View", async ({
    page,
    mockScenario,
}) => {
    await openClockGame(page, mockScenario);

    const notation = page.locator("#bottomRight");
    await page.getByRole("tab", { name: "Annotate", exact: true }).click();
    await notation.getByRole("button", { name: "e4", exact: true }).click();
    await page.getByLabel("Clock", { exact: true }).click();
    await page.keyboard.type("86");
    await page.keyboard.press("Tab");
    await page.keyboard.type("85");
    await page.keyboard.press("Enter");

    // Each recorded time follows its move, outside the move's button.
    const times = notation.locator("[data-notation-clock]");
    await expect(times).toHaveText(["1:26:00", "1:25:00"]);
    await expect(notation.getByRole("button", { name: "e4", exact: true })).toBeVisible();
    await expect(notation.getByLabel("Clock time: 1:26:00", { exact: true })).toBeVisible();

    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(notation).toHaveScreenshot("clock-times-notation.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    const viewOptions = notation.getByRole("button", { name: "View options", exact: true });
    const clockItem = page.getByRole("menuitemcheckbox", { name: "Show clock times", exact: true });
    await viewOptions.click();
    await expect(clockItem).toHaveAttribute("aria-checked", "true");
    await clockItem.click();
    await expect(clockItem).toHaveAttribute("aria-checked", "false");
    await expect(times).toHaveCount(0);
    await page.keyboard.press("Escape");

    // The switch is a preference: it stays off after a restart.
    await preserveStorageForReload(page);
    await expect(page).toHaveURL("/");
    await page
        .locator("#bottomRight")
        .getByRole("button", { name: "View options", exact: true })
        .click();
    await expect(clockItem).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Escape");
    // The restored game still has its clocks; they stay hidden until switched back on.
    await expect(notation.getByRole("button", { name: "e4", exact: true })).toBeVisible();
    await expect(times).toHaveCount(0);
    await notation.getByRole("button", { name: "View options", exact: true }).click();
    await clockItem.click();
    await expect(times).toHaveText(["1:26:00", "1:25:00"]);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("untimed moves show the opening fill and the carried last clock, marked as estimates", async ({
    page,
    mockScenario,
}) => {
    await openClockGame(page, mockScenario, {
        pgn: scoresheetGamePgn,
        tokens: scoresheetGameTokens,
    });

    // Like a scoresheet: 90 min + 30 s, nothing written for move 1, then 2. Nf3 86 and 2... Nc6 88.
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    await page.getByRole("textbox", { name: "Time control", exact: true }).click();
    await page.getByRole("option", { name: "90 min + 30 s per move", exact: true }).click();
    await page.keyboard.press("Escape");
    const notation = page.locator("#bottomRight");
    await page.getByRole("tab", { name: "Annotate", exact: true }).click();
    await notation.getByRole("button", { name: "♘f3", exact: true }).click();
    await page.getByLabel("Clock", { exact: true }).click();
    await page.keyboard.type("86");
    await page.keyboard.press("Tab");
    await page.keyboard.type("88");
    await page.keyboard.press("Enter");

    const whiteBar = page.locator('[data-board-bar="below"]');
    const blackBar = page.locator('[data-board-bar="above"]');
    const estimatedTitle = "Estimated: no time recorded for this move\n90 min + 30 s per move";

    // Move 1 is the opening fill for both sides: the start plus one increment, marked.
    await notation.getByRole("button", { name: "e5", exact: true }).click();
    for (const bar of [whiteBar, blackBar]) {
        await expect(clockPill(bar)).toHaveText("1:30:30");
        await expect(clockPill(bar)).toHaveAttribute("data-estimated", "true");
        await expect(clockPill(bar)).toHaveAttribute("data-tooltip", estimatedTitle);
    }
    await expect(page.getByLabel(/^Time spent on this move/)).toHaveCount(0);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    for (const [bar, name] of [
        [whiteBar, "clock-times-estimated-white.png"],
        [blackBar, "clock-times-estimated-black.png"],
    ] as const) {
        await expect(clockPill(bar)).toHaveScreenshot(name);
    }

    // The first written time is a reading, and its time spent comes from the fill: 90:30 + 30 s - 86:00.
    await notation.getByRole("button", { name: "♘f3", exact: true }).click();
    await expect(clockPill(whiteBar)).toHaveText("1:26:00");
    await expect(clockPill(whiteBar)).not.toHaveAttribute("data-estimated");
    await expect(whiteBar.getByLabel("Time spent on this move: 05:00")).toBeVisible();

    // White's untimed 3. Bb5 carries 1:26:00 forward, marked; Black's 1:28:00 is a reading.
    await notation.getByRole("button", { name: /b5$/ }).click();
    await expect(clockPill(whiteBar)).toHaveText("1:26:00");
    await expect(clockPill(whiteBar)).toHaveAttribute("data-estimated", "true");
    await expect(clockPill(blackBar)).toHaveText("1:28:00");
    await expect(clockPill(blackBar)).not.toHaveAttribute("data-estimated");
    await expect(page.getByLabel(/^Time spent on this move/)).toHaveCount(0);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("a base in minutes and a daily game of Chess.com show the time each side really has", async ({
    page,
    mockScenario,
}) => {
    const game = (headers: Record<string, string>, clocks: (string | null)[]) => {
        const sans = ["e4", "e5", "Nf3"];
        const tags = { Event: "E2E", White: "Weiss", Black: "Schwarz", Result: "*", ...headers };
        const clk = (ply: number) => (clocks[ply] ? ` {[%clk ${clocks[ply]}]}` : "");
        return {
            pgn: `${Object.entries(tags)
                .map(([tag, value]) => `[${tag} "${value}"]\n`)
                .join("")}\n1. e4${clk(0)} e5${clk(1)} 2. Nf3${clk(2)} *`,
            tokens: [
                ...Object.entries(tags).map(
                    ([tag, value]): Token => ({ type: "Header", value: { tag, value } }),
                ),
                ...sans.flatMap((san, ply): Token[] => [
                    { type: "San", value: san },
                    ...(clocks[ply]
                        ? [{ type: "Comment", value: `[%clk ${clocks[ply]}]` } as Token]
                        : []),
                ]),
                { type: "Outcome", value: "*" } as Token,
            ],
        };
    };
    const whiteBar = page.locator('[data-board-bar="below"]');
    const blackBar = page.locator('[data-board-bar="above"]');

    await openClockGame(page, mockScenario, game({ TimeControl: "90+30" }, [null, null, null]));
    for (const bar of [whiteBar, blackBar]) {
        await expect(clockPill(bar)).toHaveText("1:30:00");
        await expect(clockPill(bar)).toHaveAttribute("data-tooltip", "90 min + 30 s per move");
    }

    // Chess.com records a tenth of the time each move took: 87 s, 44:24 and 34:05 of three days.
    await openClockGame(
        page,
        mockScenario,
        game({ Site: "Chess.com", TimeControl: "1/259200" }, [
            "0:00:08.7",
            "0:04:26.4",
            "0:03:24.5",
        ]),
    );
    const notation = page.locator("#bottomRight");
    await expect(notation.locator("[data-notation-clock]")).toHaveText([
        "71:58:33",
        "71:15:36",
        "71:25:55",
    ]);
    await notation.getByRole("button", { name: "♘f3", exact: true }).click();
    await expect(clockPill(whiteBar)).toHaveText("71:25:55");
    await expect(clockPill(blackBar)).toHaveText("71:15:36");
    await expect(whiteBar.getByLabel("Time spent on this move: 34:05")).toBeVisible();
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("read-only database preview fits the resolved time control at 20rem", async ({
    page,
    mockScenario,
}) => {
    const timedGame: NormalizedGame = {
        ...gameOpeningFixture.games[0],
        time_control: "40/5400+30:1800+30",
    };
    const games = [timedGame, gameOpeningFixture.games[1]];
    await mockScenario({
        commands: {
            ...gameOpeningCommands,
            get_games: { result: { data: games, count: 2 } },
            get_db_game: { databaseGames: games },
        },
    });
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("database-table-percentage", "80");
    });

    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.locator("tbody tr").filter({ hasText: "First White" }).click();

    const previewPane = page.locator('[data-database-pane="preview"]');
    const previewText = previewPane.getByText(
        "Time control: 40 moves in 90 min, then 30 min, + 30 s per move",
    );
    await expect(previewText).toBeVisible();
    await expect(
        previewPane.getByRole("textbox", { name: "Time control", exact: true }),
    ).toHaveCount(0);

    await waitForFontsSettled(page);
    const overflow = await previewPane.locator("[data-game-info-fields]").evaluate((grid) => {
        const card = grid.closest(".mantine-Paper-root")!.getBoundingClientRect();
        return {
            cardWidth: card.width,
            clipped: [...grid.querySelectorAll("input, button, span, a, p")]
                .filter((el) => el.getBoundingClientRect().width > 0)
                .some((el) => {
                    const box = el.getBoundingClientRect();
                    return box.left < card.left - 1 || box.right > card.right + 1;
                }),
        };
    });
    // 20rem card width (320 px) plus the card's padding and border.
    const MAX_20REM_CARD_WIDTH_PX = 340;
    expect(overflow.clipped).toBe(false);
    expect(overflow.cardWidth).toBeLessThanOrEqual(MAX_20REM_CARD_WIDTH_PX);

    await page.mouse.move(0, 0);
    await expect(previewPane.locator(".mantine-Paper-root").first()).toHaveScreenshot(
        "clock-times-database-preview-20rem.png",
        { stylePath: scrollbarFreeScreenshot },
    );
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("in a narrow preview every move stays whole and a clock time that does not fit is hidden, never cut", async ({
    page,
    mockScenario,
}) => {
    const sans = ["Nf3", "Nf6", "Nc3", "Nc6", "Nb5", "Nb4", "Nxa7", "Nxa2", "Nxc8", "Nxc1"];
    const clocks = sans.map((_, ply) => `1:${String(29 - ply).padStart(2, "0")}:5${ply % 10}`);
    const moves = `${sans
        .map(
            (san, ply) =>
                `${ply % 2 === 0 ? `${ply / 2 + 1}. ` : ""}${san} {[%clk ${clocks[ply]}]}`,
        )
        .join(" ")} *`;
    const clockedGame: NormalizedGame = {
        ...gameOpeningFixture.games[0],
        ply_count: sans.length,
        moves,
    };
    const tokens: Token[] = [
        { type: "Header", value: { tag: "Event", value: clockedGame.event } },
        { type: "Header", value: { tag: "White", value: clockedGame.white } },
        { type: "Header", value: { tag: "Black", value: clockedGame.black } },
        ...sans.flatMap((san, ply): Token[] => [
            { type: "San", value: san },
            { type: "Comment", value: `[%clk ${clocks[ply]}]` },
        ]),
        { type: "Outcome", value: "*" },
    ];
    const games = [clockedGame, gameOpeningFixture.games[1]];
    await mockScenario({
        commands: {
            ...gameOpeningCommands,
            get_games: { result: { data: games, count: 2 } },
            get_db_game: { databaseGames: games },
            lex_pgn: { pgnTokens: { [moves]: tokens }, lexUnknown: true },
        },
    });
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("database-table-percentage", "80");
        localStorage.setItem("table-view", JSON.stringify(true));
    });

    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.locator("tbody tr").filter({ hasText: "First White" }).click();

    // The Games view's preview: the Players and Tournaments views keep their own preview panes.
    const previewPane = page
        .locator('[data-database-pane="preview"]')
        .filter({ has: page.locator("[data-notation-clock]") });
    await expect(previewPane.locator("[data-notation-clock]")).toHaveCount(sans.length);
    const rows = previewPane.locator("[data-notation-rows][data-notation-table]");
    const measure = () =>
        rows.evaluate((notation) => {
            const textRect = (element: Element) => {
                const range = document.createRange();
                range.selectNodeContents(element);
                return range.getBoundingClientRect();
            };
            // Painted where it is laid out: the topmost element there is the text's own.
            const paintedAt = (element: Element, rect: DOMRect) =>
                element.contains(
                    document.elementFromPoint(
                        rect.left + rect.width / 2,
                        rect.top + rect.height / 2,
                    ),
                );
            const moves = [...notation.querySelectorAll("button [class*='moveText']")].map(
                (text) => {
                    text.scrollIntoView({ block: "nearest" });
                    const glyphs = textRect(text);
                    const box = text.getBoundingClientRect();
                    const cell = text.closest("td")!.getBoundingClientRect();
                    return {
                        move: text.textContent,
                        whole: glyphs.right <= box.right + 0.5 && box.right <= cell.right + 0.5,
                    };
                },
            );
            const clocks = [...notation.querySelectorAll("[data-notation-clock]")].map((clock) => {
                clock.scrollIntoView({ block: "nearest" });
                const box = clock.getBoundingClientRect();
                const glyphs = textRect(clock);
                const shown =
                    glyphs.width > 0 &&
                    glyphs.left >= box.left - 0.5 &&
                    glyphs.right <= box.right + 0.5 &&
                    glyphs.top >= box.top - 0.5 &&
                    glyphs.bottom <= box.bottom + 0.5 &&
                    paintedAt(clock, glyphs);
                const hidden = glyphs.top >= box.bottom - 0.5 && !paintedAt(clock, glyphs);
                return { clock: clock.textContent, shown, hidden, cut: !shown && !hidden };
            });
            return { moves, clocks };
        });

    // With room for both, every move and every time stands whole on its row.
    await waitForFontsSettled(page);
    const roomy = await measure();
    expect(roomy.moves.filter((move) => !move.whole)).toEqual([]);
    expect(roomy.clocks.filter((clock) => !clock.shown)).toEqual([]);

    // As narrow as the notation beside a large preview board (about 210 px in Felix's window); the
    // pane itself has a floor, and in this viewport the board stands above the notation.
    await rows.evaluate((notation: HTMLElement) => {
        notation.style.width = "13rem";
    });
    const narrow = await measure();
    // Every move's text is whole: the clock time gives way, never the move.
    expect(narrow.moves.filter((move) => !move.whole)).toEqual([]);
    expect(narrow.moves).toHaveLength(sans.length);
    // Each time is either whole beside its move or not painted at all, never cut in half.
    expect(narrow.clocks.filter((clock) => clock.cut)).toEqual([]);
    // The notation is narrow enough that at least one time had to give way.
    expect(narrow.clocks.some((clock) => clock.hidden)).toBe(true);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

/** The PGN of every write of the game so far. */
const writtenPgns = (page: Page) =>
    page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "write_game")
            .map(({ args }) => String(args.pgn)),
    );

test("Save acts from a text field and stores the time still being typed", async ({
    page,
    mockScenario,
}) => {
    await page.addInitScript(() => localStorage.setItem("auto-save", "false"));
    await openClockGame(page, mockScenario);
    await page.getByRole("tab", { name: "Annotate", exact: true }).click();
    await page.locator("#bottomRight").getByRole("button", { name: "e4", exact: true }).click();

    const clockField = page.getByLabel("Clock", { exact: true });
    await clockField.click();
    await page.keyboard.type("86");
    await page.keyboard.press("Control+s");
    await expect.poll(async () => (await writtenPgns(page)).at(-1)).toContain("[%clk 1:26:00]");
    await expect(clockField).toBeFocused();

    const comment = page.getByRole("textbox", { name: "Comment", exact: true });
    await comment.click();
    await page.keyboard.type("Best by test");
    await page.keyboard.press("Control+s");
    await expect.poll(async () => (await writtenPgns(page)).at(-1)).toContain("Best by test");
    await expect(comment).toBeFocused();

    // The editor keeps its own keys.
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+b");
    await expect(comment.locator("strong")).toHaveText("Best by test");
    await page.keyboard.press("Control+z");
    await expect(comment.locator("strong")).toHaveCount(0);
    await expect(comment).toHaveText("Best by test");
});

test("tab and file commands act from a text field, but not while a dialog is open", async ({
    page,
    mockScenario,
    browserName,
}) => {
    test.skip(browserName === "chromium", "Chromium keeps Ctrl+T, Ctrl+N and Ctrl+W for itself.");
    await openClockGame(page, mockScenario);
    const tabs = page.locator("header [role='tablist'] [role='tab']");
    await expect(tabs).toHaveCount(1);
    const comment = page.getByRole("textbox", { name: "Comment", exact: true });
    const enterComment = async () => {
        await page.getByRole("tab", { name: "Annotate", exact: true }).click();
        await comment.click();
        await expect(comment).toBeFocused();
    };

    await enterComment();
    await page.keyboard.press("Control+t");
    await expect(tabs).toHaveCount(2);
    await expect(comment).toHaveCount(0);
    await page.keyboard.press("Control+1");
    await enterComment();
    await page.keyboard.press("Control+2");
    await expect(comment).toHaveCount(0);
    await page.keyboard.press("Control+1");
    await enterComment();
    await page.keyboard.press("Control+Tab");
    await expect(comment).toHaveCount(0);
    await page.keyboard.press("Control+w");
    await expect(tabs).toHaveCount(1);

    await enterComment();
    await page.keyboard.press("Control+Shift+D");
    const dialog = page.getByRole("dialog", { name: "Save a copy…", exact: true });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Control+t");
    await page.keyboard.press("Control+w");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(tabs).toHaveCount(1);

    const activeTab = () => activeWorkspaceTab(page).then((tab) => tab?.value);
    const before = await activeTab();
    await enterComment();
    await page.keyboard.press("Control+n");
    await expect.poll(activeTab).not.toBe(before);
    await expect(tabs).toHaveCount(1);
});
