import {
    expect,
    dueRepertoireCommands,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    pgnFileCommands,
    preserveStorageForReload,
    gotoPreservingStorage,
    selectFilesTreeRow,
    test,
    gameOpeningCommands,
    gameOpeningFixture,
    dragMosaicDivider,
    activeWorkspaceTab,
    newWorkspaceTabButton,
    closeSelectedWorkspaceTab,
    playBoardMove,
    drawMark,
    settleWithPausedClock,
    assertNothingClipped,
    assertButtonGlyphsUnclipped,
    seedBoardLayouts,
    waitForFontsSettled,
    chooseColorScheme,
    expectColorScheme,
    contrastRatio,
    paintedText,
    type MockScenario,
} from "./fixtures";
import { scoresheetPhotoCommands } from "./scoresheetPhotoImport";
import { deserializeStorageValue } from "../src/state/store/debouncedStorage";
import { getBoardState } from "../src/utils/treeReducer";
import { createEmptyCard } from "ts-fsrs";
import type { PositionStats, PracticeReviewWrite } from "../src/bindings/generated";
import type { Locator, Page } from "@playwright/test";
import { Chess } from "chessops/chess";
import { INITIAL_FEN, makeFen, parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";

function positionStats(move: string): PositionStats[] {
    return [
        {
            move,
            white: 100,
            draw: 0,
            black: 0,
            unknown: 0,
            last_played: null,
            rating_bands: [],
            year_counts: [],
            recent: [],
        },
    ];
}

/** Board-state FENs collectStatisticsFens emits for a root-to-leaf SAN path. */
function boardStatesAlong(moves: readonly string[]): string[] {
    const position = Chess.fromSetup(parseFen(INITIAL_FEN).unwrap()).unwrap();
    const fens = [getBoardState(makeFen(position.toSetup()))];
    for (const san of moves) {
        const move = parseSan(position, san);
        if (move === undefined) throw new Error(`illegal ${san}`);
        position.play(move);
        fens.push(getBoardState(makeFen(position.toSetup())));
    }
    return fens;
}

/**
 * Chessground paints autoShapes on an animation frame, and the board effect that hands it the
 * hint can commit after any one step of the paused clock. Step one frame at a time until the
 * single hint arrow is drawn, instead of assuming a single 16 ms step is enough.
 */
async function expectPracticeHintArrow(page: import("@playwright/test").Page) {
    await expect(async () => {
        await page.clock.runFor(16);
        await expect(page.locator("svg.cg-shapes line")).toHaveCount(1, { timeout: 100 });
    }).toPass({ timeout: 8000 });
}

async function assertWordsUnbroken(label: Locator) {
    const splitWords = await label.evaluate((element) => {
        const split: string[] = [];
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode;
            for (const match of (node.textContent ?? "").matchAll(/\S+/g)) {
                const range = document.createRange();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + match[0].length);
                const lines = new Set([...range.getClientRects()].map((rect) => rect.top));
                if (lines.size > 1) split.push(match[0]);
            }
        }
        return split;
    });
    expect(splitWords, `${await label.textContent()} wraps only between words`).toEqual([]);
}

test("workspace-tabs: a paused clock is stepped until a gesture passes its frame wait, however late it gets there (f-20261202-04)", async ({
    page,
}) => {
    const now = new Date("2026-12-02T12:00:00Z");
    await page.clock.install({ time: now });
    await page.setContent("<div></div>");
    await page.clock.pauseAt(now.getTime() + 1000);
    // Reaches its frame wait only after 3 s of real time, as the board drag did on CI (8.6 s in).
    const late = (async () => {
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        await page.evaluate(
            () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
        );
        return "passed its frame";
    })();
    expect(await settleWithPausedClock(page, late)).toBe("passed its frame");

    // An action that never settles fails within its bound instead of at the test timeout, and a
    // failing action's error comes through.
    const started = Date.now();
    await expect(settleWithPausedClock(page, new Promise<never>(() => {}), 200)).rejects.toThrow(
        "action did not settle within 200 ms of stepping the clock",
    );
    expect(Date.now() - started).toBeLessThan(10_000);
    await expect(
        settleWithPausedClock(page, Promise.reject(new Error("the drag failed"))),
    ).rejects.toThrow("the drag failed");
});

test("workspace-tabs: home has compact actions and one reachable Library list", async ({
    page,
    mockScenario,
}, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const recents: unknown[] = Array.from({ length: 10 }, (_, i) => ({
        name: `Recent ${i + 1}`,
        handle: { id: { id: `home-${i}` }, kind: "fileWorkspace" },
        type: i % 3 === 0 ? "repertoire" : "game",
        lastOpened: Date.UTC(2026, 9, 31 - i),
    }));
    recents[1] = {
        kind: "database",
        name: "White - Black",
        database: { id: { id: "home-db" }, kind: "database" },
        gameId: 42,
        databaseTitle: "Meine Partien",
        lastOpened: (recents[1] as { lastOpened: number }).lastOpened,
    };
    await page.addInitScript(
        (stored) => localStorage.setItem("recent-files", stored),
        JSON.stringify(recents),
    );
    await mockScenario({
        commands: {
            ...dueRepertoireCommands,
            get_db_game: {
                error: {
                    tag: "backend-error",
                    category: "database",
                    message: "Database unavailable",
                },
            },
        },
    });
    await page.goto("/");
    const library = page.locator("[data-home-library]");
    const viewport = library.locator(".mantine-ScrollArea-viewport");
    const rows = library.locator("[data-library-row]");
    await expect(rows).toHaveCount(10);
    await expect(page.locator("[data-home-library]")).toHaveCount(1);
    const filterLabels = library.locator(".mantine-SegmentedControl-label");
    await expect(filterLabels).toHaveCount(4);
    const actionLabels = page.locator("[data-home-action] .mantine-Button-label");
    const libraryLinkLabel = library
        .getByRole("button", { name: "Open Library", exact: true })
        .locator(".mantine-Button-label");
    for (const label of [
        ...(await filterLabels.all()),
        ...(await actionLabels.all()),
        libraryLinkLabel,
    ]) {
        const lineCount = await label.evaluate((element) => {
            const style = getComputedStyle(element);
            const contentHeight =
                element.getBoundingClientRect().height -
                Number.parseFloat(style.paddingTop) -
                Number.parseFloat(style.paddingBottom);
            // Rounded: an emoji glyph's line box can be a few percent taller than the
            // line-height (1.06 measured on the hosted runner), while a wrap measures about 2.
            return Math.round(contentHeight / Number.parseFloat(style.lineHeight));
        });
        expect(lineCount, `${await label.textContent()} stays on one line at 1440px`).toBe(1);
        await assertNothingClipped(label);
    }
    await assertButtonGlyphsUnclipped(page.locator("[data-home-action]").first());
    await assertButtonGlyphsUnclipped(libraryLinkLabel);
    const card = (await library.boundingBox())!;
    const list = (await viewport.boundingBox())!;
    expect(list.height).toBeGreaterThan(300);
    expect(Math.abs(card.y + card.height - 1000)).toBeLessThan(32);
    const actions = await Promise.all(
        (await page.locator("[data-home-action]").all()).map(
            async (action) => (await action.boundingBox())!,
        ),
    );
    expect(actions).toHaveLength(9);
    // One row: training on the left, files on the right.
    const FILES = 6;
    for (let i = 1; i < actions.length; i++) {
        expect(actions[i].y).toBeCloseTo(actions[0].y, 0);
        const gap = actions[i].x - (actions[i - 1].x + actions[i - 1].width);
        if (i === FILES) expect(gap).toBeGreaterThan(12);
        else expect(gap).toBeCloseTo(12, 0);
    }
    const lastAction = actions.at(-1)!;
    expect(card.y - (lastAction.y + lastAction.height)).toBeCloseTo(16, 0);
    for (let i = 0; i < 10; i++) {
        await rows.nth(i).scrollIntoViewIfNeeded();
        await expect(rows.nth(i)).toBeInViewport();
    }
    await rows.first().focus();
    await expect(rows.first()).toBeFocused();
    expect(await rows.first().evaluate((row) => row.matches(":focus-visible"))).toBe(true);
    await page.getByText("To train", { exact: true }).click();
    await expect(rows).toHaveCount(4);
    await expect(
        library.getByText("4 positions to train across 4 repertoires", { exact: true }),
    ).toBeVisible();
    await testInfo.attach("home-library-desktop.png", {
        body: await page.screenshot(),
        contentType: "image/png",
    });
    await page.setViewportSize({ width: 320, height: 720 });
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows.last()).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
    );
    await testInfo.attach("home-library-narrow.png", {
        body: await page.screenshot(),
        contentType: "image/png",
    });
    await page.addInitScript(() => localStorage.setItem("font-size", "200"));
    await page.reload();
    await page.getByText("To train", { exact: true }).click();
    await expect(rows).toHaveCount(4);
    for (const row of await rows.all()) {
        await row.scrollIntoViewIfNeeded();
        await assertNothingClipped(row);
    }
    for (const control of [...(await filterLabels.all()), libraryLinkLabel]) {
        await control.scrollIntoViewIfNeeded();
        await assertWordsUnbroken(control);
        await assertNothingClipped(control);
    }
    await assertButtonGlyphsUnclipped(libraryLinkLabel);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
    );
    await testInfo.attach("home-library-narrow-scaled.png", {
        body: await page.screenshot(),
        contentType: "image/png",
    });
});

test("workspace-tabs: home actions wrap without horizontal scrolling at 200% font scale", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 600, height: 720 });
    await mockScenario({ commands: {} });
    await page.addInitScript(() => localStorage.setItem("font-size", "200"));
    await page.goto("/");
    const actions = page.locator("[data-home-action]");
    await expect(actions).toHaveCount(9);
    const first = (await actions.first().boundingBox())!;
    const last = (await actions.last().boundingBox())!;
    expect(last.y).toBeGreaterThan(first.y);
    for (const width of [600, 320]) {
        await page.setViewportSize({ width, height: 720 });
        for (const action of await actions.all()) {
            await action.scrollIntoViewIfNeeded();
            const box = (await action.boundingBox())!;
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(width);
            await assertWordsUnbroken(action.locator(".mantine-Button-label"));
            await assertNothingClipped(action);
            await assertButtonGlyphsUnclipped(action);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
            true,
        );
    }
});

test("workspace-tabs: search opens a Library file outside recents and replaces only the requesting New Tab", async ({
    page,
    mockScenario,
}) => {
    const file = {
        ...filesWorkspaceFixture.pgnFile,
        name: "Unopened Najdorf",
        lastModified: Math.floor(Date.now() / 1000) - 86_400,
    };
    await page.addInitScript(
        (workspace) => localStorage.setItem("file-workspace", JSON.stringify(workspace)),
        filesWorkspaceFixture.workspace,
    );
    await mockScenario({
        commands: filesWorkspaceCommands([[file]], {
            ...pgnFileCommands,
            count_pgn_games: { result: 1 },
        }),
    });
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const existing = (await activeWorkspaceTab(page))!;
    await newWorkspaceTabButton(page).click();
    const requesting = (await activeWorkspaceTab(page))!;
    expect(requesting.type).toBe("new");
    expect(await page.evaluate(() => localStorage.getItem("recent-files") ?? "")).not.toContain(
        "Unopened Najdorf",
    );
    await page
        .getByRole("textbox", { name: "Search files and players", exact: true })
        .fill("Unopened");
    const row = page.locator("[data-library-row]").filter({ hasText: "Unopened Najdorf" });
    await expect(row).toContainText("yesterday");
    const all = page.locator("button[data-tab-id]");
    await expect(all).toHaveCount(2);
    // The wheel opens the file behind the New Tab page, which keeps its search.
    await row.click({ button: "middle" });
    await expect(all).toHaveCount(3);
    expect((await activeWorkspaceTab(page))?.value).toBe(requesting.value);
    await expect(row).toBeVisible();
    await all.nth(2).click({ button: "middle" });
    await expect(all).toHaveCount(2);
    await row.click();
    const opened = (await activeWorkspaceTab(page))!;
    expect(opened.type).toBe("analysis");
    expect(opened.gameOrigin).toMatchObject({ kind: "file", file: { name: file.name } });
    const tabs = page.getByRole("tablist").first().getByRole("tab");
    await expect(tabs).toHaveCount(2);
    const stored = await page.evaluate(() => sessionStorage.getItem("workspace"));
    const workspace = deserializeStorageValue<{ tabs: { value: string }[] }>(stored!);
    expect(workspace?.tabs.some((tab) => tab.value === existing.value)).toBe(true);
    expect(workspace?.tabs.some((tab) => tab.value === requesting.value)).toBe(false);
    await expect(tabs.filter({ hasText: "Weiss - Schwarz" })).toHaveAttribute(
        "aria-selected",
        "true",
    );
});

/** A library with one repertoire that has a position due. */
async function seedDueRepertoire(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
) {
    const file = {
        ...filesWorkspaceFixture.pgnFile,
        metadata: { type: "repertoire", tags: [] },
    };
    await page.addInitScript(
        (workspace) => localStorage.setItem("file-workspace", JSON.stringify(workspace)),
        filesWorkspaceFixture.workspace,
    );
    await mockScenario({ commands: filesWorkspaceCommands([[file]], dueRepertoireCommands) });
    return file;
}

for (const filter of ["All", "To train"] as const) {
    test(`workspace-tabs: Home ${filter} opens a repertoire on ${filter === "To train" ? "Practice" : "Repertoire"}`, async ({
        page,
        mockScenario,
    }) => {
        const file = await seedDueRepertoire(page, mockScenario);
        await page.goto("/");
        await page.getByText(filter, { exact: true }).click();
        await page.locator("[data-library-row]").filter({ hasText: file.name }).click();
        await expect(
            page.getByRole("tab", {
                name: filter === "To train" ? "Practice" : "Repertoire",
                exact: true,
            }),
        ).toHaveAttribute("aria-selected", "true");
    });
}

for (const scheme of ["light", "dark", "dim"] as const) {
    test(`workspace-tabs: the badge of a repertoire with due positions reads at 4.5:1 in ${scheme}`, async ({
        page,
        mockScenario,
    }) => {
        const file = await seedDueRepertoire(page, mockScenario);
        await chooseColorScheme(page, scheme);
        await page.goto("/");
        await expectColorScheme(page, scheme);
        const label = page
            .locator("[data-library-row]")
            .filter({ hasText: file.name })
            .locator(".mantine-Badge-label", { hasText: /to train/i });
        await expect(label).toBeVisible();
        const paint = await paintedText(label);
        expect(contrastRatio(paint.color, paint.layers)).toBeGreaterThanOrEqual(4.5);
    });
}

for (const { count, linked } of [
    { count: 0, linked: false },
    { count: 3, linked: false },
    { count: 3, linked: true },
]) {
    test(`workspace-tabs: fresh first save appends at destination count ${count}${linked ? " in a linked collection" : ""}`, async ({
        page,
        mockScenario,
        capture,
    }) => {
        if (linked) {
            await page.addInitScript(() =>
                localStorage.setItem("auto-save", JSON.stringify(false)),
            );
        }
        const handle = { id: { id: "first-save-destination" }, kind: "fileWorkspace" } as const;
        const revision = "first-save-revision";
        const locator = {
            collection: "22222222-2222-4222-8222-222222222222",
            generation: revision,
            ordinal: count,
            stamp: "a".repeat(64),
        };
        await mockScenario({
            commands: {
                issue_pgn_export_destination: {
                    result: { handle, displayName: "First save.pgn", availability: "available" },
                },
                count_pgn_games: { result: count },
                write_game: {
                    result: {
                        stamp: "a".repeat(64),
                        revision,
                        ...(linked ? { linked: locator } : {}),
                    },
                },
                file_revision: { result: revision },
                ...(linked
                    ? {
                          read_game: {
                              result: {
                                  pgn: '[Result "*"]\n\n1. e4 e5 {First saved analysis comment} *',
                                  stamp: "a".repeat(64),
                                  revision,
                                  present: true,
                                  linked: locator,
                              },
                          },
                          lex_pgn: {
                              result: [
                                  { type: "Header", value: { tag: "Result", value: "*" } },
                                  { type: "San", value: "e4" },
                                  { type: "San", value: "e5" },
                                  { type: "Comment", value: "First saved analysis comment" },
                                  { type: "Outcome", value: "*" },
                              ],
                          },
                      }
                    : {}),
            },
        });
        await page.goto("/");
        await page.getByRole("button", { name: /^Analysis Board$/ }).click();
        const before = (await activeWorkspaceTab(page))!;
        expect(before.gameOrigin).toEqual({ kind: "none" });
        const board = page.getByRole("group", {
            name: "Chessboard, White orientation",
            exact: true,
        });
        await expect(board).toBeVisible();
        await playBoardMove(page, page.locator("cg-board").first(), "e2", "e4");
        await playBoardMove(page, page.locator("cg-board").first(), "e7", "e5");
        await page.getByRole("tab", { name: "Annotate", exact: true }).click();
        const comment = "First saved analysis comment";
        await page.locator('[contenteditable="true"]').fill(comment);
        await page.getByRole("button", { name: /^save pgn/i }).click();
        await expect(page.locator("[data-file-freshness]")).toHaveAttribute(
            "data-file-freshness",
            /^verified:/,
        );
        const after = (await activeWorkspaceTab(page))!;
        expect(after.value).toBe(before.value);
        expect(after.treeKey).toBe(before.treeKey);
        expect(after.gameOrigin).toMatchObject({
            kind: "file",
            gameNumber: count,
            file: { handle, numGames: count + 1, name: "First save" },
        });
        const calls = await page.evaluate(() => window.__E2E_TAURI__.invocations());
        expect(
            calls.filter(({ command }) => command === "issue_pgn_export_destination"),
        ).toHaveLength(1);
        expect(calls.filter(({ command }) => command === "issue_pgn_workspace")).toHaveLength(0);
        const firstWriteIndex = calls.findIndex(({ command }) => command === "write_game");
        const countsBeforeWrite = (
            firstWriteIndex === -1 ? calls : calls.slice(0, firstWriteIndex)
        ).filter(({ command }) => command === "count_pgn_games");
        expect(countsBeforeWrite).toMatchObject([
            { command: "count_pgn_games", args: { file: handle } },
        ]);
        const writes = calls.filter(({ command }) => command === "write_game");
        expect(writes).toHaveLength(1);
        expect(writes[0].args).toMatchObject({
            file: handle,
            n: count,
            expected: { kind: "append" },
            pgn: expect.stringContaining("1. e4 e5"),
        });
        expect(writes[0].args).toMatchObject({ pgn: expect.stringContaining(comment) });
        expect(calls.filter(({ command }) => command === "read_game")).toHaveLength(0);
        await expect(board).toBeVisible();
        await expect(page.getByRole("cell", { name: "e4, White Pawn", exact: true })).toHaveCount(
            1,
        );
        await expect(page.getByRole("cell", { name: "e5, Black Pawn", exact: true })).toHaveCount(
            1,
        );
        await expect(page.locator('[contenteditable="true"]')).toHaveText(comment);
        if (linked) {
            await expect
                .poll(async () => {
                    const raw = await page.evaluate(
                        (key) => sessionStorage.getItem(key),
                        after.treeKey ?? after.value,
                    );
                    return raw
                        ? deserializeStorageValue<{ state: { linkedSource: unknown } }>(raw)?.state
                              .linkedSource
                        : undefined;
                })
                .toEqual(locator);
            await page.locator('[contenteditable="true"]').fill("A later linked edit");
            await page.getByRole("button", { name: /^save pgn/i }).click();
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            window.__E2E_TAURI__
                                .invocations()
                                .filter(({ command }) => command === "write_game").length,
                    ),
                )
                .toBe(2);
            const later = await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter(({ command }) => command === "write_game")
                    .at(-1),
            );
            expect(later?.args).toMatchObject({
                expected: { kind: "linkedGame", stamp: locator.stamp, revision },
            });
            const laterReads = await page.evaluate(() =>
                window.__E2E_TAURI__.invocations().filter(({ command }) => command === "read_game"),
            );
            expect(laterReads).toHaveLength(1);
        }
        await capture(`workspace-tabs-first-save-${count}${linked ? "-linked" : ""}`);
    });
}

test("workspace-tabs: analysis row and nested column drags resize panes and restore committed percentages", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[gameOpeningFixture.file]], gameOpeningCommands),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, gameOpeningFixture.file.name);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    const mosaic = page.locator(".mosaic-root");
    const left = page.locator(".mosaic-tile:has(> #left)");
    const top = page.locator(".mosaic-tile:has(> #topRight)");
    const bottom = page.locator(".mosaic-tile:has(> #bottomRight)");
    const beforeLeft = (await left.boundingBox())!.width;
    const beforeTop = (await top.boundingBox())!.height;
    const beforeBottom = (await bottom.boundingBox())!.height;
    for (const [direction, ratio] of [
        ["row", 60],
        ["column", 65],
    ] as const) {
        await dragMosaicDivider(page, {
            root: mosaic,
            split: mosaic.locator(`.mosaic-split.-${direction}`),
            percentage: ratio,
            direction,
            crossAxisRatio: direction === "row" ? 0.25 : 0.75,
        });
    }
    const percentages = () =>
        page.evaluate(() => {
            const node = JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game
                .arrangement;
            return { row: node.splitPercentage, column: node.second.splitPercentage };
        });
    await expect.poll(async () => Math.abs((await percentages()).row - 60)).toBeLessThan(0.5);
    await expect.poll(async () => Math.abs((await percentages()).column - 65)).toBeLessThan(0.5);
    const committed = await percentages();
    expect((await left.boundingBox())!.width).toBeGreaterThan(beforeLeft);
    expect((await top.boundingBox())!.height).toBeGreaterThan(beforeTop);
    expect((await bottom.boundingBox())!.height).toBeLessThan(beforeBottom);
    const dimensions = [
        await left.boundingBox(),
        await top.boundingBox(),
        await bottom.boundingBox(),
    ];
    await preserveStorageForReload(page);
    await expect.poll(percentages).toEqual(committed);
    await expect
        .poll(async () => [
            await left.boundingBox(),
            await top.boundingBox(),
            await bottom.boundingBox(),
        ])
        .toEqual(dimensions);
});

test("workspace-tabs: closing the last tab of an opened repertoire file leaves no tab and shows the Library", async ({
    page,
    mockScenario,
    capture,
}) => {
    const repertoireFile = {
        ...filesWorkspaceFixture.pgnFile,
        metadata: { type: "repertoire" as const, tags: [] },
    };
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoireFile]], { ...pgnFileCommands }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    await page.getByRole("button", { name: "Open chapter", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    // A repertoire board opens on its Repertoire panel.
    await expect(
        page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    // The Practice panel is mounted, so its cleanup runs when the tab closes.
    await expect(page.locator("[data-practice-scroll]")).toBeVisible();
    await page
        .locator("header [role='tablist'] [role='tab'][aria-selected='true'] + button")
        .click();
    await expect(page.getByText(/an error occurred/i)).toHaveCount(0);
    const workspaceTabs = page.locator("header [role='tablist'] [role='tab']");
    await expect(page).toHaveURL("/library");
    await expect(workspaceTabs).toHaveCount(0);

    // The empty workspace is what restores; no New Tab is recreated behind the user's back.
    await preserveStorageForReload(page);
    await expect(page).toHaveURL("/library");
    await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
    await expect(workspaceTabs).toHaveCount(0);
    await capture("workspace-tabs-no-tab-library");

    // Opening the board view with the restored empty workspace lands on the Library as well.
    await gotoPreservingStorage(page, "/");
    await expect(page).toHaveURL("/library");
    await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
    await expect(workspaceTabs).toHaveCount(0);

    await newWorkspaceTabButton(page).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(workspaceTabs).toHaveCount(1);
    await expect(workspaceTabs).toHaveText("New Tab");
    await expect(workspaceTabs).toHaveAttribute("aria-selected", "true");
});

for (const surface of [
    { name: "desktop", width: 1440, scale: "100" },
    { name: "320-200", width: 320, scale: "200" },
]) {
    test(`workspace-tabs: repertoire coverage failure stays unknown and explicit Retry recovers at ${surface.name}`, async ({
        page,
        mockScenario,
        assertNoHorizontalOverflow,
    }, testInfo) => {
        const clockStart = new Date("2026-10-21T00:00:00Z");
        await page.clock.install({ time: clockStart });
        await page.clock.pauseAt(clockStart.getTime() + 1000);
        await page.setViewportSize({ width: surface.width, height: 1000 });
        const database = { id: { id: "coverage-reference" }, kind: "database" } as const;
        await seedBoardLayouts(page);
        await page.addInitScript(
            ({ scale, database }) => {
                localStorage.setItem("font-size", scale);
                localStorage.setItem("reference-database", JSON.stringify(database));
                localStorage.setItem("auto-save", "false");
            },
            { scale: surface.scale, database },
        );
        const repertoireFile = {
            ...filesWorkspaceFixture.pgnFile,
            metadata: { type: "repertoire" as const, tags: [] },
        };
        const fens = [
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -",
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -",
            "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -",
        ];
        const coverage = [
            { fen: fens[0], moves: positionStats("e4") },
            { fen: fens[1], moves: positionStats("c5") },
            { fen: fens[2], moves: [] },
        ];
        await mockScenario({
            commands: filesWorkspaceCommands([[repertoireFile]], {
                ...pgnFileCommands,
                collection_for_database: {
                    result: {
                        id: "22222222-2222-4222-8222-222222222222",
                        name: "Coverage reference",
                        file: { id: { id: "coverage-source" }, kind: "fileWorkspace" },
                        database,
                        status: "ready",
                        generation: "ready-coverage-generation",
                        omitted: 0,
                        account: null,
                        retiredDatabase: null,
                        fetchSinceMs: null,
                    },
                },
                search_position: { result: [positionStats("e4"), []] },
                search_positions_counts: {
                    outcomes: [
                        // The cursor's position is read on its own first.
                        { result: coverage },
                        // The tree's batch then fails.
                        {
                            error: {
                                tag: "backend-error",
                                category: "database",
                                message: "Repertoire coverage query failed",
                            },
                        },
                        // Retry covers the e4 and c5 positions from pgnFileCommands.
                        { result: coverage },
                    ],
                    result: coverage,
                },
            }),
        });
        await page.goto("/library");
        await expect(page.locator("html")).toHaveCSS(
            "font-size",
            surface.scale === "200" ? "32px" : "16px",
        );
        await page.getByRole("button", { name: "Choose folder", exact: true }).click();
        await selectFilesTreeRow(page, repertoireFile.name);
        await page.getByRole("button", { name: "Open chapter", exact: true }).click();
        // A repertoire board opens on its Repertoire panel.
        await expect(
            page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }),
        ).toHaveAttribute("aria-selected", "true");
        const build = page.getByRole("tabpanel", { name: "Repertoire", exact: true });
        const completeness = build.getByText("No gaps found — your repertoire is complete!", {
            exact: true,
        });
        const prepared = build.locator('[data-repertoire-row="e4"]');
        const queries = (command = "search_positions_counts") =>
            page.evaluate(
                (command) =>
                    window.__E2E_TAURI__.invocations().filter((call) => call.command === command),
                command,
            );
        const error = build.getByRole("alert");
        const retry = error.getByRole("button", { name: "Retry", exact: true });
        await expect(retry).toBeVisible();
        await retry.scrollIntoViewIfNeeded();
        await testInfo.attach(`repertoire-retry-geometry-${surface.name}.json`, {
            body: JSON.stringify(
                await retry.evaluate((element) => {
                    const ancestors = [];
                    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
                        const style = getComputedStyle(node);
                        ancestors.push({
                            tag: node.tagName,
                            className: node.className,
                            rect: node.getBoundingClientRect().toJSON(),
                            clientWidth: node.clientWidth,
                            clientHeight: node.clientHeight,
                            scrollWidth: node.scrollWidth,
                            scrollHeight: node.scrollHeight,
                            scrollLeft: node.scrollLeft,
                            scrollTop: node.scrollTop,
                            overflowX: style.overflowX,
                            overflowY: style.overflowY,
                            padding: style.padding,
                            border: style.borderWidth,
                        });
                    }
                    return { viewport: { width: innerWidth, height: innerHeight }, ancestors };
                }),
                null,
                2,
            ),
            contentType: "application/json",
        });
        await expect(retry).toBeInViewport({ ratio: 1 });
        await expect(error).toContainText("Error");
        await expect(completeness).toHaveCount(0);
        await expect(build.getByRole("button", { name: /Next gap|Biggest gap/i })).toHaveCount(0);
        // The position's own figures arrived before the tree's batch failed.
        await expect(prepared).toBeVisible();
        await expect(prepared).toContainText("100");
        await expect(prepared.getByRole("progressbar")).toHaveCount(3);
        await assertNothingClipped(error, { mode: "reachable" });
        await assertButtonGlyphsUnclipped(error);
        await assertNoHorizontalOverflow();
        expect(await queries()).toHaveLength(2);
        const failedAt = await page.evaluate(() => Date.now());
        await page.clock.runFor(2000);
        expect(await page.evaluate(() => Date.now())).toBe(failedAt + 2000);
        expect(await queries()).toHaveLength(2);
        await expect(retry).toBeVisible();
        const coverageNotification = page
            .locator(".mantine-Notification-root")
            .filter({ hasText: "The action could not be completed. Please try again." });
        await expect(coverageNotification).toHaveCount(1);
        await expect(coverageNotification).toBeVisible();
        await coverageNotification.locator(".mantine-Notification-closeButton").click();
        await page.clock.resume();
        await expect(coverageNotification).toHaveCount(0);
        await retry.scrollIntoViewIfNeeded();
        await expect(retry).toBeInViewport({ ratio: 1 });
        await testInfo.attach(`repertoire-coverage-error-${surface.name}.png`, {
            body: await page.screenshot({ fullPage: true }),
            contentType: "image/png",
        });

        await retry.click();
        await expect(completeness).toBeVisible();
        await expect(error).toHaveCount(0);
        await expect(build.locator("[data-coverage-loading]")).toHaveCount(0);
        await expect(prepared.getByRole("progressbar")).toHaveCount(4);
        await expect(prepared.getByRole("progressbar").last()).toHaveAttribute(
            "aria-valuenow",
            "100",
        );
        const calls = await queries();
        expect(calls.map(({ args }) => (args as { fens: string[] }).fens)).toEqual([
            [fens[0]],
            [fens[1], fens[2]],
            [fens[1], fens[2]],
        ]);
        // The cursor's position goes through the same statistics read.
        expect(await queries("search_position")).toHaveLength(0);
        // Centred: "if needed" aligns it to the panel's fractional bottom edge, a sub-pixel cut.
        await completeness.evaluate((element) => element.scrollIntoView({ block: "center" }));
        await expect(completeness).toBeInViewport({ ratio: 1 });
        await assertNothingClipped(completeness, { mode: "reachable" });
        await assertNoHorizontalOverflow();
        await testInfo.attach(`repertoire-coverage-recovered-${surface.name}.png`, {
            body: await page.screenshot({ fullPage: true }),
            contentType: "image/png",
        });

        // A board arrow changes no position: no request.
        const board = page.locator("cg-board").first();
        await drawMark(page, board, "a3", "a5");
        await expect(completeness).toBeVisible();
        expect(await queries()).toHaveLength(3);

        // Returns to the panel with the same repertoire and database (row 39) request nothing and
        // never show the loading line: watched from before each return.
        const watchLoading = () =>
            page.evaluate(() => {
                const seen = { loading: false };
                (
                    window as unknown as { __coverageLoadingSeen: typeof seen }
                ).__coverageLoadingSeen = seen;
                const check = () => {
                    if (document.querySelector("[data-coverage-loading]")) seen.loading = true;
                };
                new MutationObserver(check).observe(document.body, {
                    childList: true,
                    subtree: true,
                });
            });
        const sawLoading = () =>
            page.evaluate(
                () =>
                    (window as unknown as { __coverageLoadingSeen: { loading: boolean } })
                        .__coverageLoadingSeen.loading,
            );
        const repertoireTab = page
            .locator("#topRight")
            .getByRole("tab", { name: "Repertoire", exact: true });
        await watchLoading();
        await page.locator("#topRight").getByRole("tab", { name: "Info", exact: true }).click();
        await repertoireTab.click();
        await expect(completeness).toBeVisible();
        expect(await sawLoading()).toBe(false);
        expect(await queries()).toHaveLength(3);

        const workspaceTabs = page.locator("header [role='tablist'] [role='tab']");
        await newWorkspaceTabButton(page).click();
        await expect(workspaceTabs).toHaveCount(2);
        await workspaceTabs.first().click();
        await expect(completeness).toBeVisible();
        expect(await sawLoading()).toBe(false);
        expect(await queries()).toHaveLength(3);

        await page.getByRole("link", { name: "Library", exact: true }).click();
        await expect(page).toHaveURL("/library");
        await workspaceTabs.first().click();
        await expect(page).toHaveURL("/");
        await expect(completeness).toBeVisible();
        expect(await sawLoading()).toBe(false);
        expect(await queries()).toHaveLength(3);
    });
}

/**
 * A one-chapter repertoire file. The chapter is White by default, which keeps the "Train as White /
 * Black" notice for uncolored chapters out of the Train layout; `colored: false` leaves the
 * chapter, and so the whole file, without a color, which shows that notice.
 */
function practiceFeedbackSetup(now: Date, { colored = true }: { colored?: boolean } = {}) {
    const repertoireFile = {
        ...filesWorkspaceFixture.pgnFile,
        metadata: { type: "repertoire" as const, tags: [] },
    };
    const pgn = `[Event "Practice feedback"]\n[White "Weiss"]\n[Black "Schwarz"]\n[Result "*"]\n${
        colored ? '[Orientation "white"]\n' : ""
    }\n1. e4 e5 2. Nf3 *`;
    const game = {
        pgn,
        stamp: "c".repeat(64),
        revision: "practice-feedback-revision",
        present: true,
    };
    const cardFen = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    const commands = filesWorkspaceCommands([[repertoireFile]], {
        ...pgnFileCommands,
        read_games: { result: [game] },
        read_game: { result: game },
        count_pgn_games: { result: 1 },
        file_revision: { result: game.revision },
        lex_pgn: {
            result: [
                { type: "Header", value: { tag: "Event", value: "Practice feedback" } },
                { type: "Header", value: { tag: "White", value: "Weiss" } },
                { type: "Header", value: { tag: "Black", value: "Schwarz" } },
                { type: "Header", value: { tag: "Result", value: "*" } },
                ...(colored
                    ? [{ type: "Header", value: { tag: "Orientation", value: "white" } }]
                    : []),
                { type: "San", value: "e4" },
                { type: "San", value: "e5" },
                { type: "San", value: "Nf3" },
                { type: "Outcome", value: "*" },
            ],
        },
        load_practice_deck: {
            result: {
                epoch: "e2e-practice-epoch",
                deck: {
                    positionsDocument: JSON.stringify({
                        positions: [
                            {
                                fen: cardFen,
                                answer: "Nf3",
                                card: { ...createEmptyCard(now), reps: 1 },
                            },
                        ],
                    }),
                    revision: 1,
                    generation: 0,
                    migrated: false,
                    unappliedReviews: 0,
                    orphansAcknowledged: true,
                },
            },
        },
        record_practice_review: { result: 2 },
    });
    return { repertoireFile, pgn, game, cardFen, commands };
}

test("workspace-tabs: Train reaches Start Practice by wheel, focus, and pointer at 800×340", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}, testInfo) => {
    const now = new Date("2026-10-21T12:00:00Z");
    await page.clock.install({ time: now });
    await page.setViewportSize({ width: 800, height: 340 });
    await seedBoardLayouts(page);
    await page.addInitScript(() => localStorage.setItem("auto-save", "false"));
    const { repertoireFile, commands } = practiceFeedbackSetup(now);
    await mockScenario({ commands });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    await page.getByRole("button", { name: "Open chapter", exact: true }).click();
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    const train = page.getByRole("tabpanel", { name: "Practice", exact: true });
    const start = train.getByRole("button", { name: /Start Practice/ });
    const geometry = () =>
        start.evaluate((button) => {
            const panel = button.closest<HTMLElement>("[data-practice-scroll]")!;
            const panelBox = panel.getBoundingClientRect();
            const buttonBox = button.getBoundingClientRect();
            const top = panelBox.top + panel.clientTop;
            const bottom = top + panel.clientHeight;
            return {
                clientHeight: panel.clientHeight,
                scrollHeight: panel.scrollHeight,
                scrollTop: panel.scrollTop,
                top,
                bottom,
                buttonTop: buttonBox.top,
                buttonBottom: buttonBox.bottom,
                inside: buttonBox.top >= top && buttonBox.bottom <= bottom,
            };
        });
    const measure = async (stage: string) => {
        const result = await geometry();
        console.log(`Train ${stage}: ${JSON.stringify(result)}`);
        await testInfo.attach(`train-${stage}.json`, {
            body: JSON.stringify(result, null, 2),
            contentType: "application/json",
        });
        return result;
    };
    const expectInitiallyClipped = async () => {
        await expect(start).toBeEnabled();
        const initial = await measure("initial");
        expect(initial.scrollTop).toBe(0);
        expect(
            initial.buttonBottom,
            "Start Practice must initially extend below the Practice panel",
        ).toBeGreaterThan(initial.bottom);
        expect(initial.scrollHeight).toBeGreaterThan(initial.clientHeight);
    };
    const wheelToStart = async (stage: string) => {
        const box = (await train.boundingBox())!;
        const before = await geometry();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        // One wheel turn of at least 40 px, enough to bring the clipped button's bottom in.
        await page.mouse.wheel(0, Math.max(40, Math.ceil(before.buttonBottom - before.bottom) + 8));
        await expect.soft
            .poll(async () => (await geometry()).scrollTop, {
                message: `${stage}: wheel must scroll Train`,
                timeout: 1500,
            })
            .toBeGreaterThan(before.scrollTop);
        await expect.soft
            .poll(async () => (await geometry()).inside, {
                message: `${stage}: wheel must reveal all of Start Practice`,
                timeout: 1500,
            })
            .toBe(true);
        await measure(stage);
    };

    await expectInitiallyClipped();
    await wheelToStart("wheel");

    // Reload the unchanged default mosaic so wheel scrolling cannot help keyboard focus.
    await preserveStorageForReload(page);
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    await expectInitiallyClipped();
    await page.locator("#topRight").getByRole("tab", { name: "Practice", exact: true }).focus();
    for (let tabs = 0; tabs < 30; tabs++) {
        await page.keyboard.press("Tab");
        if (await start.evaluate((button) => button === document.activeElement)) break;
    }
    await expect(start).toBeFocused();
    await expect.soft
        .poll(async () => (await geometry()).inside, {
            message: "keyboard focus must reveal all of Start Practice",
            timeout: 1500,
        })
        .toBe(true);
    await measure("focus");

    const mosaic = page.locator(".mosaic-root");
    const resize = async (percentage: number) =>
        dragMosaicDivider(page, {
            root: mosaic,
            split: mosaic.locator(".mosaic-split.-column"),
            percentage,
            direction: "column",
            crossAxisRatio: 0.75,
        });
    // Reset only after measuring wheel and focus, then establish the resize control case.
    await train.locator("[data-practice-scroll]").evaluate((panel) => {
        panel.scrollTop = 0;
    });
    await resize(80);
    await expect.poll(async () => (await geometry()).inside).toBe(true);
    const tall = await measure("tall");
    expect(tall.scrollTop).toBe(0);
    await resize(50);
    // The divider moves in steps and the mosaic re-lays out after the drag. Measure only once Train
    // is shorter than the tall layout and its bottom holds still between two polls.
    let previousBottom = Number.NaN;
    await expect
        .poll(async () => {
            const { bottom } = await geometry();
            const settled = bottom < tall.bottom && bottom === previousBottom;
            previousBottom = bottom;
            return settled;
        })
        .toBe(true);
    const restored = await measure("restored");
    expect(restored.scrollTop).toBe(0);
    expect(restored.buttonBottom).toBeGreaterThan(restored.bottom);
    expect(restored.scrollHeight).toBeGreaterThan(restored.clientHeight);
    await wheelToStart("restored-wheel");
    await assertNoHorizontalOverflow();
    await assertNothingClipped(start, { mode: "reachable" });

    const point = await start.evaluate((button) => {
        const box = button.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        return { x, y, hitsButton: button.contains(document.elementFromPoint(x, y)) };
    });
    expect(point.hitsButton, "visible button center must hit Start Practice").toBe(true);
    await page.mouse.click(point.x, point.y);
    await expect(train.getByText("Make your move on the board...", { exact: true })).toBeVisible();
    const board = page.getByRole("group", { name: "Chessboard, White orientation", exact: true });
    await expect(board).toBeVisible();
    await expect(board.getByRole("cell", { name: "e5, Black Pawn", exact: true })).toHaveCount(1);
    await assertNoHorizontalOverflow();
});

test("workspace-tabs: an uncolored chapter's color notice keeps Start Practice reachable at 800×500", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    const now = new Date("2026-10-21T12:00:00Z");
    await page.clock.install({ time: now });
    await page.setViewportSize({ width: 800, height: 500 });
    await seedBoardLayouts(page);
    await page.addInitScript(() => localStorage.setItem("auto-save", "false"));
    const { repertoireFile, commands } = practiceFeedbackSetup(now, { colored: false });
    await mockScenario({ commands });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    await page.getByRole("button", { name: "Open chapter", exact: true }).click();
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    const train = page.getByRole("tabpanel", { name: "Practice", exact: true });
    await expect(train.getByRole("button", { name: "Train as White", exact: true })).toBeVisible();
    await expect(train.getByRole("button", { name: "Train as Black", exact: true })).toBeVisible();
    const start = train.getByRole("button", { name: /Start Practice/ });
    await expect(start).toBeEnabled();
    const startInside = () =>
        start.evaluate((button) => {
            const panel = button.closest<HTMLElement>("[data-practice-scroll]")!;
            const top = panel.getBoundingClientRect().top + panel.clientTop;
            const box = button.getBoundingClientRect();
            return box.top >= top && box.bottom <= top + panel.clientHeight;
        });
    expect(
        await startInside(),
        "the notice must push Start Practice below the Practice panel",
    ).toBe(false);

    const box = (await train.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect
        .poll(
            async () => {
                if (await startInside()) return true;
                await page.mouse.wheel(0, 40);
                return false;
            },
            { message: "wheel must reveal all of Start Practice" },
        )
        .toBe(true);

    await train.locator("[data-practice-scroll]").evaluate((panel) => {
        panel.scrollTop = 0;
    });
    await page.locator("#topRight").getByRole("tab", { name: "Practice", exact: true }).focus();
    for (let tabs = 0; tabs < 30; tabs++) {
        await page.keyboard.press("Tab");
        if (await start.evaluate((button) => button === document.activeElement)) break;
    }
    await expect(start).toBeFocused();
    await expect
        .poll(startInside, { message: "keyboard focus must reveal all of Start Practice" })
        .toBe(true);
    await assertNothingClipped(start, { mode: "reachable" });
    await assertNoHorizontalOverflow();

    await start.click();
    await expect(train.getByText("Make your move on the board...", { exact: true })).toBeVisible();
});

test("workspace-tabs: incorrect practice reveals the existing answer and its review log names the completed move", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}, testInfo) => {
    const now = new Date("2026-10-21T12:00:00Z");
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now.getTime() + 1000);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await seedBoardLayouts(page);
    await page.addInitScript(() => localStorage.setItem("auto-save", "false"));
    const { repertoireFile, game, cardFen, commands } = practiceFeedbackSetup(now);
    await mockScenario({ commands });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    await page.getByRole("button", { name: "Open chapter", exact: true }).click();
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    const start = page.getByRole("button", { name: /Start Practice/ });
    await expect(start).toBeEnabled();
    await start.click();
    const board = page.getByRole("group", { name: "Chessboard, White orientation", exact: true });
    await expect(board).toBeVisible();
    await expect(page.getByText("Replaying the line...", { exact: true })).toBeVisible();
    await page.clock.runFor(450);
    await expect(board.getByRole("cell", { name: "e4, White Pawn", exact: true })).toHaveCount(1);
    await expect(board.getByRole("cell", { name: "e7, Black Pawn", exact: true })).toHaveCount(1);
    await page.clock.runFor(450);
    await expect(board.getByRole("cell", { name: "e5, Black Pawn", exact: true })).toHaveCount(1);
    const tab = (await activeWorkspaceTab(page))!;
    const storedTree = async () => {
        const raw = await page.evaluate((key) => {
            window.dispatchEvent(new Event("pagehide"));
            return sessionStorage.getItem(key);
        }, tab.treeKey ?? tab.value);
        expect(raw).not.toBeNull();
        return deserializeStorageValue<{
            state: {
                root: unknown;
                headers: unknown;
                position: number[];
                practicePath: number[];
                dirty: boolean;
                sourceStamp: string;
            };
        }>(raw!)!.state;
    };
    // Ordinary forward navigation remains bounded at the active card, before its answer.
    await page.keyboard.press("ArrowRight");
    await page.clock.runFor(300);
    const before = await storedTree();
    expect(before).toMatchObject({
        position: [0, 0],
        practicePath: [0, 0],
        dirty: false,
        sourceStamp: game.stamp,
    });
    await playBoardMove(page, page.locator("cg-board").first(), "b1", "c3");
    await page.clock.runFor(1);
    await expect(page.getByText("Not this move — try again", { exact: true })).toBeVisible();
    await page.clock.runFor(300);
    expect((await storedTree()).position).toEqual([0, 0]);
    // Assert the actual Chessground piece, whose visual move precedes controller submission.
    await expect
        .poll(async () =>
            page
                .locator("cg-board")
                .first()
                .evaluate((element) => {
                    const box = element.getBoundingClientRect();
                    return [...element.querySelectorAll("piece.white.knight")].some((piece) => {
                        const square = piece.getBoundingClientRect();
                        return (
                            Math.abs(square.left - (box.left + box.width / 8)) < 2 &&
                            Math.abs(square.top - (box.top + (box.height * 7) / 8)) < 2
                        );
                    });
                }),
        )
        .toBe(true);
    await playBoardMove(page, page.locator("cg-board").first(), "b1", "c3");
    await page.clock.runFor(1);
    await expect(
        page.getByText("Play ♘f3 on the board, or press Space", { exact: true }),
    ).toBeVisible();
    await expectPracticeHintArrow(page);
    await testInfo.attach("practice-reveal-arrow.png", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
    });
    await playBoardMove(page, page.locator("cg-board").first(), "g1", "f3");
    await page.clock.runFor(1);
    await expect(board.getByRole("cell", { name: "f3, White Knight", exact: true })).toHaveCount(1);
    const after = await storedTree();
    expect(after).toMatchObject({
        position: [0, 0, 0],
        practicePath: [0, 0],
        dirty: false,
        sourceStamp: game.stamp,
    });
    expect(after.root).toEqual(before.root);
    expect(after.headers).toEqual(before.headers);
    const calls = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(calls.filter(({ command }) => command === "sync_practice_positions")).toHaveLength(0);
    expect(calls.filter(({ command }) => command === "write_game")).toHaveLength(0);
    const writes = calls.filter(({ command }) => command === "record_practice_review");
    expect(writes).toHaveLength(1);
    const reviewArgs = writes[0].args as {
        fileId: string;
        expectedEpoch: string;
        write: PracticeReviewWrite;
    };
    expect(reviewArgs).toMatchObject({
        fileId: repertoireFile.handle.id.id,
        expectedEpoch: "e2e-practice-epoch",
    });
    const review = reviewArgs.write;
    expect(review).toMatchObject({
        generation: 0,
        revision: 1,
        baseRevision: 1,
    });
    expect(JSON.parse(review.entry)).toMatchObject({ fen: cardFen, rating: 1 });
    expect(JSON.parse(review.positionsDocument).positions).toHaveLength(1);
    expect(JSON.parse(review.positionsDocument).positions[0]).toMatchObject({
        fen: cardFen,
        answer: "Nf3",
    });
    await testInfo.attach("practice-existing-answer-revealed.png", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
    });
    // Let the measured practice flow finish before the history modal's ordinary transition.
    await page.clock.resume();
    // The native history response returns the actual entry and ID produced by the rating path.
    await page.evaluate(
        ({ commands, entry }) =>
            window.__E2E_TAURI__.configure({
                commands: {
                    ...commands,
                    load_practice_reviews: { result: { entries: [entry], nextCursor: null } },
                },
            }),
        { commands, entry: { id: review.entryId, entry: review.entry } },
    );
    await page.getByRole("button", { name: "Show logs", exact: true }).click();
    const log = page.locator(`[data-practice-entry-id="${review.entryId}"]`);
    await expect(log.getByText("1... e5", { exact: true })).toBeVisible();
    await expect(log.getByText("2. e5", { exact: true })).toHaveCount(0);
    await assertNothingClipped(log, { mode: "reachable" });
    await assertNoHorizontalOverflow();
    await testInfo.attach("practice-completed-move-review-log.png", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
    });
});

test("workspace-tabs: successful Italian marked-start coverage with a missing continuation stays incomplete and preparation recovers", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const database = { id: { id: "italian-reference" }, kind: "database" } as const;
    await page.addInitScript((reference) => {
        localStorage.setItem("reference-database", JSON.stringify(reference));
        localStorage.setItem("coverage-min-games", "10");
        localStorage.setItem("auto-save", "false");
    }, database);
    const repertoireFile = {
        ...filesWorkspaceFixture.pgnFile,
        metadata: { type: "repertoire" as const, tags: [] },
    };
    const game = {
        pgn: '[Event "Italian start"]\n[Result "*"]\n\n*',
        stamp: "d".repeat(64),
        revision: "italian-start",
        present: true,
    };
    const rootFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
    const startFen = "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq -";
    const afterBc5Fen = "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq -";
    const afterD3Fen = "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R b KQkq -";
    const markedStartPathFens = boardStatesAlong(["e4", "e5", "Nf3", "Nc6", "Bc4"]);
    const commands = filesWorkspaceCommands([[repertoireFile]], {
        ...pgnFileCommands,
        read_game: { result: game },
        read_games: { result: [game] },
        count_pgn_games: { result: 1 },
        file_revision: { result: game.revision },
        lex_pgn: {
            result: [
                { type: "Header", value: { tag: "Event", value: "Italian start" } },
                { type: "Header", value: { tag: "Result", value: "*" } },
                { type: "Outcome", value: "*" },
            ],
        },
        collection_for_database: { result: null },
        search_position: { result: [[], []] },
        search_positions_counts: { result: [{ fen: rootFen, moves: [] }] },
    });
    await mockScenario({ commands });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    await page.getByRole("button", { name: "Open chapter", exact: true }).click();
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    await page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }).click();
    const build = page.getByRole("tabpanel", { name: "Repertoire", exact: true });
    const complete = build.getByText("No gaps found — your repertoire is complete!", {
        exact: true,
    });
    const queries = (command = "search_positions_counts") =>
        page.evaluate(
            (command) =>
                window.__E2E_TAURI__.invocations().filter((call) => call.command === command),
            command,
        );
    await expect(
        build.getByText("No moves found in the reference database for this position.", {
            exact: true,
        }),
    ).toBeVisible();
    await expect(build.getByText("Loading position data...", { exact: true })).toHaveCount(0);
    expect(await queries()).toHaveLength(1);
    // The cursor's own moves come from the same statistics read, never from a position search.
    expect(await queries("search_position")).toHaveLength(0);
    await page.evaluate(
        ({ commands, startFen, openings }) =>
            window.__E2E_TAURI__.configure({
                commands: {
                    ...commands,
                    search_position: { result: [openings, []] },
                    search_positions_counts: { result: [{ fen: startFen, moves: openings }] },
                },
            }),
        { commands, startFen, openings: positionStats("Bc5") },
    );
    await build.getByRole("button", { name: "Italian Game", exact: true }).click();
    const continuation = build.getByRole("button", { name: /3\.\.\. ♗c5/ });
    await expect(continuation).toBeVisible();
    await expect(build.getByText("Loading position data...", { exact: true })).toHaveCount(0);
    await expect(complete).toHaveCount(0);
    await expect(build.getByRole("button", { name: /Next gap|Biggest gap/i })).toHaveCount(0);
    await expect(build.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    // The cursor's read carries the tree's positions the session does not hold, cursor first.
    expect(await queries()).toHaveLength(2);
    expect((await queries()).map(({ args }) => (args as { fens: string[] }).fens)).toEqual([
        [rootFen],
        [startFen, ...markedStartPathFens.filter((fen) => fen !== rootFen && fen !== startFen)],
    ]);
    expect(await queries("search_position")).toHaveLength(0);
    await assertNoHorizontalOverflow();
    await testInfo.attach("repertoire-italian-successful-incomplete.png", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
    });

    await page.evaluate(
        ({ commands, openings, coverage }) =>
            window.__E2E_TAURI__.configure({
                commands: {
                    ...commands,
                    search_position: { result: [openings, []] },
                    search_positions_counts: { result: coverage },
                },
            }),
        {
            commands,
            openings: positionStats("d3"),
            coverage: [
                { fen: startFen, moves: positionStats("Bc5") },
                { fen: afterBc5Fen, moves: positionStats("d3") },
            ],
        },
    );
    await continuation.click();
    const response = build.getByRole("button", { name: /4\. d3/ });
    await expect(response).toBeVisible();
    await expect(build.getByText("Loading position data...", { exact: true })).toHaveCount(0);
    // The session keeps what it read: the edit asks for the one new position only.
    expect(await queries()).toHaveLength(3);
    expect((await queries()).at(-1)!.args).toMatchObject({
        file: database,
        fens: [afterBc5Fen],
    });
    expect(await queries("search_position")).toHaveLength(0);
    await page.evaluate(
        ({ commands, coverage }) =>
            window.__E2E_TAURI__.configure({
                commands: {
                    ...commands,
                    search_position: { result: [[], []] },
                    search_positions_counts: { result: coverage },
                },
            }),
        {
            commands,
            coverage: [
                { fen: startFen, moves: positionStats("Bc5") },
                { fen: afterBc5Fen, moves: positionStats("d3") },
                { fen: afterD3Fen, moves: [] },
            ],
        },
    );
    await response.click();
    await expect(build.getByText("Loading position data...", { exact: true })).toHaveCount(0);
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(complete).toBeVisible();
    await expect(continuation.getByRole("progressbar").last()).toHaveAttribute(
        "aria-valuenow",
        "100",
    );
    expect(await queries()).toHaveLength(4);
    expect((await queries()).at(-1)!.args).toMatchObject({
        file: database,
        fens: [afterD3Fen],
    });
    expect(await queries("search_position")).toHaveLength(0);
    const calls = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(calls.filter(({ command }) => command === "write_game")).toHaveLength(0);
    await assertNothingClipped(complete, { mode: "reachable" });
    await assertNoHorizontalOverflow();
    await testInfo.attach("repertoire-italian-prepared-complete.png", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
    });
});

test("workspace-tabs: real transposed practice card selects and reveals the existing answer-bearing occurrence", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}, testInfo) => {
    const now = new Date("2026-10-21T12:00:00Z");
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now.getTime() + 1000);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await seedBoardLayouts(page);
    await page.addInitScript(() => localStorage.setItem("auto-save", "false"));
    const repertoireFile = {
        ...filesWorkspaceFixture.pgnFile,
        metadata: { type: "repertoire" as const, tags: [] },
    };
    const game = {
        pgn: '[Event "Transposed practice"]\n[Result "*"]\n\n1. Nf3 (1. Nc3 Nc6 2. Nf3 Nf6 3. e4) Nf6 2. Nc3 Nc6 *',
        stamp: "f".repeat(64),
        revision: "transposed-practice",
        present: true,
    };
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoireFile]], {
            ...pgnFileCommands,
            read_game: { result: game },
            read_games: { result: [game] },
            count_pgn_games: { result: 1 },
            file_revision: { result: game.revision },
            lex_pgn: {
                result: [
                    { type: "Header", value: { tag: "Event", value: "Transposed practice" } },
                    { type: "Header", value: { tag: "Result", value: "*" } },
                    { type: "San", value: "Nf3" },
                    { type: "ParenOpen" },
                    ...["Nc3", "Nc6", "Nf3", "Nf6", "e4"].map((value) => ({ type: "San", value })),
                    { type: "ParenClose" },
                    ...["Nf6", "Nc3", "Nc6"].map((value) => ({ type: "San", value })),
                    { type: "Outcome", value: "*" },
                ],
            },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    await page.getByRole("button", { name: "Open chapter", exact: true }).click();
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    const full = page.getByRole("button", { name: /Practice whole chapter/ });
    await expect(full).toBeVisible();
    // Deliver the existing 250ms deck-sync debounce before starting the held-clock drill.
    await page.clock.runFor(300);
    await expect(full).toBeEnabled();
    await full.click();
    const board = page.getByRole("group", { name: "Chessboard, White orientation", exact: true });
    await page.clock.runFor(900);
    for (const [from, to] of [
        ["b1", "c3"],
        ["g1", "f3"],
    ]) {
        await playBoardMove(page, page.locator("cg-board").first(), from, to);
        await page.clock.runFor(1);
        await page.clock.runFor(1200);
    }
    const tab = (await activeWorkspaceTab(page))!;
    const storedTree = async () => {
        const raw = await page.evaluate((key) => {
            window.dispatchEvent(new Event("pagehide"));
            return sessionStorage.getItem(key);
        }, tab.treeKey ?? tab.value);
        expect(raw).not.toBeNull();
        return deserializeStorageValue<{
            state: {
                root: unknown;
                headers: unknown;
                position: number[];
                practicePath: number[];
                dirty: boolean;
                sourceStamp: string;
                linkedSource?: unknown;
            };
        }>(raw!)!.state;
    };
    const before = await storedTree();
    expect(before).toMatchObject({
        position: [1, 0, 0, 0],
        practicePath: [1, 0, 0, 0],
        dirty: false,
        sourceStamp: game.stamp,
    });
    await page.keyboard.press("ArrowRight");
    await playBoardMove(page, page.locator("cg-board").first(), "d2", "d4");
    await page.clock.runFor(1);
    await expect(page.getByText("Not this move — try again", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Show move", exact: true }).click();
    await expect(
        page.getByText("Play e4 on the board, or press Space", { exact: true }),
    ).toBeVisible();
    await expectPracticeHintArrow(page);
    expect((await storedTree()).position).toEqual(before.position);
    await playBoardMove(page, page.locator("cg-board").first(), "e2", "e4");
    await page.clock.runFor(1);
    await expect(board.getByRole("cell", { name: "e4, White Pawn", exact: true })).toHaveCount(1);
    const after = await storedTree();
    expect(after.position).toEqual([1, 0, 0, 0, 0]);
    expect(after.practicePath).toEqual(before.practicePath);
    expect(after.root).toEqual(before.root);
    expect(after.headers).toEqual(before.headers);
    expect(after.linkedSource).toEqual(before.linkedSource);
    expect(after.sourceStamp).toBe(before.sourceStamp);
    expect(after.dirty).toBe(false);
    const calls = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    const sync = calls.filter(({ command }) => command === "sync_practice_positions");
    expect(sync).toHaveLength(1);
    expect(sync[0].args).toMatchObject({
        fileId: repertoireFile.handle.id.id,
        generation: 0,
        revision: 0,
        expectedEpoch: "e2e-practice-epoch",
    });
    expect(
        JSON.parse((sync[0].args as { positionsDocument: string }).positionsDocument).positions.map(
            (position: { answer: string }) => position.answer,
        ),
    ).toEqual(["Nc3", "Nf3", "e4"]);
    expect(calls.filter(({ command }) => command === "record_practice_review")).toHaveLength(0);
    expect(calls.filter(({ command }) => command === "write_game")).toHaveLength(0);
    await testInfo.attach("practice-transposed-existing-answer.png", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
    });
    await page.clock.resume();
    await page.getByRole("button", { name: "Show all positions", exact: true }).click();
    const positionCard = page
        .locator(".mantine-Card-root")
        .filter({ has: page.getByText("3. e4", { exact: true }) });
    await expect(positionCard).toBeVisible();
    await positionCard.getByRole("button").click();
    await expect.poll(async () => (await storedTree()).position).toEqual([1, 0, 0, 0]);
    await assertNoHorizontalOverflow();
    await testInfo.attach("practice-transposed-card-navigation.png", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
    });
});

async function rejectWorkspaceWrites(page: import("@playwright/test").Page) {
    await page.evaluate(() => {
        const target = window as typeof window & {
            __workspaceSetItem?: typeof Storage.prototype.setItem;
        };
        target.__workspaceSetItem ??= Storage.prototype.setItem;
        const original = target.__workspaceSetItem;
        Storage.prototype.setItem = function (key, value) {
            if (key === "workspace") throw new DOMException("quota", "QuotaExceededError");
            return original.call(this, key, value);
        };
    });
}

async function restoreWorkspaceWrites(page: import("@playwright/test").Page) {
    await page.evaluate(() => {
        const target = window as typeof window & {
            __workspaceSetItem?: typeof Storage.prototype.setItem;
        };
        if (target.__workspaceSetItem) Storage.prototype.setItem = target.__workspaceSetItem;
    });
}

test("workspace-tabs: creates, focuses, and cycles workspace tabs", async ({
    page,
    assertAccessible,
    assertNoHorizontalOverflow,
    capture,
}) => {
    await page.goto("/");

    await expect(page).toHaveTitle(/ChessRiddle Studio/i);
    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveCount(1);
    // Focusing the selected tab from code at launch drew the keyboard focus ring on it.
    await expect(tabs.first()).not.toBeFocused();

    await newWorkspaceTabButton(page).click();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");

    await page.keyboard.press("Control+1");
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await capture("workspace-tabs");
    await expect(page).toHaveScreenshot("workspace-tabs.png", { fullPage: true });
});

test("workspace-tabs: the new-tab button follows the last tab and stays reachable on overflow", async ({
    page,
    assertNoHorizontalOverflow,
}) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/");
    const tabs = page.getByRole("tablist").first().getByRole("tab");
    const newTab = page.getByRole("button", { name: /^new tab$/i });
    await expect(tabs).toHaveCount(1);
    const gapAfterLastTab = async () => {
        const lastTab = tabs.last();
        const lastBox = await lastTab.evaluate((tab) => {
            const item = tab.parentElement ?? tab;
            const box = item.getBoundingClientRect();
            return { x: box.x, width: box.width };
        });
        const button = (await newTab.boundingBox())!;
        return button.x - (lastBox.x + lastBox.width);
    };
    await newTab.click();
    await expect(tabs).toHaveCount(2);
    const gap = await gapAfterLastTab();
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(8);

    // Reordering still works with the button beside the droppable list.
    const firstId = await tabs.first().getAttribute("id");
    const secondId = await tabs.nth(1).getAttribute("id");
    const from = (await tabs.first().boundingBox())!;
    const to = (await tabs.nth(1).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 5 });
    await page.mouse.move(to.x + to.width * 0.75, to.y + to.height / 2, { steps: 20 });
    await page.mouse.up();
    await expect(tabs.first()).toHaveAttribute("id", secondId!);
    await expect(tabs.nth(1)).toHaveAttribute("id", firstId!);
    expect(await gapAfterLastTab()).toBeLessThanOrEqual(8);
    // A plain click still selects a tab, and Space and the arrow keys stay tab navigation.
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await tabs.first().click();
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Space");
    // Space activates the tab; it does not lift it into a keyboard drag.
    await expect(page.locator("[data-rfd-placeholder-context-id]")).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(tabs.first()).toHaveAttribute("id", secondId!);

    for (let count = 3; count <= 14; count++) {
        await newTab.click();
        await expect(tabs).toHaveCount(count);
    }
    const strip = page.locator("[data-tab-strip]");
    const stripBox = (await strip.boundingBox())!;
    const button = (await newTab.boundingBox())!;
    // Overflowing tabs scroll; the button stays at the strip's end, inside the viewport.
    expect(
        await strip.evaluate((node) => {
            const list = node.querySelector('[role="tablist"]')!;
            return list.scrollWidth > list.clientWidth;
        }),
    ).toBe(true);
    const allTabs = page.getByRole("button", { name: /all tabs/i });
    await expect(allTabs).toBeVisible();
    const allBox = (await allTabs.boundingBox())!;
    expect(button.x + button.width).toBeLessThanOrEqual(allBox.x + 0.5);
    expect(allBox.x + allBox.width).toBeLessThanOrEqual(stripBox.x + stripBox.width + 0.5);
    expect(stripBox.x + stripBox.width - (allBox.x + allBox.width)).toBeLessThanOrEqual(8);
    await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
    await expect(tabs.last()).toBeInViewport();
    await assertNoHorizontalOverflow();
});

test("workspace-tabs: right-click closes the inactive target through the shared tab menu", async ({
    page,
}) => {
    await page.goto("/");
    const tabs = page.getByRole("tablist").first().getByRole("tab");
    await expect(tabs).toHaveCount(1);
    await newWorkspaceTabButton(page).click();
    await expect(tabs).toHaveCount(2);
    const targetId = await tabs.first().getAttribute("id");
    const activeId = await tabs.nth(1).getAttribute("id");
    expect(targetId).toBeTruthy();
    expect(activeId).toBeTruthy();
    await tabs.first().click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveText([
        "Duplicate tab",
        "Rename tab",
        "Close tab",
    ]);
    await expect(tabs.first()).toHaveAttribute("aria-selected", "false");
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveScreenshot("workspace-tab-context-menu.png", { fullPage: true });
    await menu.getByRole("menuitem", { name: "Close tab", exact: true }).click();
    await expect(menu).toBeHidden();
    await expect(page.locator(`[id="${targetId}"]`)).toHaveCount(0);
    await expect(tabs).toHaveCount(1);
    await expect(tabs).toHaveAttribute("id", activeId!);
    await expect(tabs).toHaveAttribute("aria-selected", "true");
});

test("workspace-tabs: middle-click closes the inactive tab without selecting it", async ({
    page,
}) => {
    await page.goto("/");
    const tabs = page.getByRole("tablist").first().getByRole("tab");
    await expect(tabs).toHaveCount(1);
    await newWorkspaceTabButton(page).click();
    await newWorkspaceTabButton(page).click();
    await expect(tabs).toHaveCount(3);
    const targetId = await tabs.first().getAttribute("id");
    const keptId = await tabs.nth(1).getAttribute("id");
    const activeId = await tabs.nth(2).getAttribute("id");
    expect(targetId).toBeTruthy();
    expect(keptId).toBeTruthy();
    expect(activeId).toBeTruthy();
    await tabs.first().click({ button: "middle" });
    await expect(page.locator(`[id="${targetId}"]`)).toHaveCount(0);
    await expect(tabs).toHaveCount(2);
    await expect(tabs.first()).toHaveAttribute("id", keptId!);
    await expect(tabs.nth(1)).toHaveAttribute("id", activeId!);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
});

test("workspace-tabs: native menu is suppressed on a plain surface and preserved in a text input", async ({
    page,
}) => {
    await page.goto("/");
    await expect(page.getByRole("tab")).toHaveCount(1);
    const surface = page.locator("[data-home-title]");
    await expect(surface).toBeVisible();
    // Register after the app's window listener, and observe real pointer events after it runs.
    await page.evaluate(() => {
        window.addEventListener("contextmenu", (event) => {
            document.documentElement.dataset.contextMenuPrevented = String(event.defaultPrevented);
            document.documentElement.dataset.contextMenuTrusted = String(event.isTrusted);
        });
    });
    const plainBox = (await surface.boundingBox())!;
    await page.mouse.click(plainBox.x + plainBox.width / 2, plainBox.y + plainBox.height / 2, {
        button: "right",
    });
    await expect(page.locator("html")).toHaveAttribute("data-context-menu-prevented", "true");
    await expect(page.locator("html")).toHaveAttribute("data-context-menu-trusted", "true");

    await page.locator("header [role='tablist'] [role='tab'][aria-selected='true']").click({
        button: "right",
    });
    await page.getByRole("menuitem", { name: "Rename tab", exact: true }).click();
    const input = page
        .getByRole("dialog")
        .getByRole("textbox", { name: "Rename tab", exact: true });
    await expect(input).toBeFocused();
    await input.click({ button: "right" });
    await expect(page.locator("html")).toHaveAttribute("data-context-menu-prevented", "false");
    await expect(page.locator("html")).toHaveAttribute("data-context-menu-trusted", "true");
    await page.keyboard.press("Escape");
    await expect(input).toHaveCount(0);

    // Chosen from the menu too, the dialog takes what is typed without a click into the field.
    const shownTab = page.locator("header [role='tablist'] [role='tab'][aria-selected='true']");
    await shownTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename tab", exact: true }).click();
    await expect(input).toBeFocused();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("Najdorf");
    await page.keyboard.press("Enter");
    await expect(input).toHaveCount(0);
    await expect(shownTab).toHaveAccessibleName(/Najdorf/);
});

test("workspace-tabs: refuses failed creation and close until durable retry", async ({
    page,
    capture,
}) => {
    await page.goto("/");
    const tabs = page.getByRole("tab");
    const newTab = newWorkspaceTabButton(page);
    const closeTab = page.locator(
        "header [role='tablist'] [role='tab'][aria-selected='true'] + button",
    );
    // Startup restores the workspace session before it writes the first workspace, so the load
    // event no longer means that write is done; wait for the rendered tab before refusing writes.
    await expect(tabs).toHaveCount(1);

    await rejectWorkspaceWrites(page);
    await newTab.click();
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(/session storage is full/i)).toBeVisible();

    await restoreWorkspaceWrites(page);
    await newTab.click();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");

    await rejectWorkspaceWrites(page);
    await closeTab.click();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await capture("workspace-tabs-write-refusal");

    await restoreWorkspaceWrites(page);
    await closeTab.click();
    await expect(tabs).toHaveCount(1);
    await page.reload();
    await expect(tabs).toHaveCount(1);
});

test("workspace-tabs: FEN import keeps its New Tab on a refused write and replaces it on retry", async ({
    page,
    capture,
}) => {
    const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    await page.addInitScript(() => localStorage.setItem("erase-drawables-on-click", "false"));
    await page.goto("/");
    // The analysis board renders its own panel tablist after the workspace one.
    const tabs = page.getByRole("tablist").first().getByRole("tab");
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toHaveText(/new tab/i);

    await page.getByRole("button", { name: /^import$/i }).click();
    const modal = page.getByRole("dialog", { name: /import game/i });
    await modal.getByText("FEN", { exact: true }).click();
    const fenInput = modal.getByRole("textbox", { name: "FEN" });
    await fenInput.fill(fen);

    await rejectWorkspaceWrites(page);
    await modal.getByRole("button", { name: /^import$/i }).click();
    await expect(page.getByText(/session storage is full/i)).toBeVisible();
    await expect(modal).toBeVisible();
    await expect(fenInput).toHaveValue(fen);
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toHaveText(/new tab/i);
    await capture("workspace-tabs-import-refused");
    await expect(page).toHaveScreenshot("workspace-tabs-import-refused.png", { fullPage: true });

    // Dismiss the refusal before retrying so its auto-close timer cannot race the next snapshot.
    await page.locator(".mantine-Notification-closeButton").click();
    await expect(page.getByText(/session storage is full/i)).toBeHidden();
    await restoreWorkspaceWrites(page);
    await modal.getByRole("button", { name: /^import$/i }).click();
    const board = page.getByRole("group", { name: "Chessboard, White orientation", exact: true });
    await expect(board).toBeVisible();
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toHaveText(/Analysis Board/);
    await expect(page.getByRole("cell", { name: "e4, White Pawn", exact: true })).toHaveCount(1);
    await expect(page.getByRole("cell", { name: "e2, empty", exact: true })).toHaveCount(1);
    await capture("workspace-tabs-import-committed");
    await expect(page).toHaveScreenshot("workspace-tabs-import-committed.png", { fullPage: true });

    await preserveStorageForReload(page);
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toHaveText(/Analysis Board/);
    await expect(board).toBeVisible();
    await expect(page.getByRole("cell", { name: "e4, White Pawn", exact: true })).toHaveCount(1);
});

for (const scheme of ["light", "dark"] as const) {
    test(`workspace-tabs: Library chapter picker opens and follows chapters (${scheme})`, async ({
        page,
        mockScenario,
    }, testInfo) => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.addInitScript(
            ({ workspace, scheme }) => {
                localStorage.setItem("file-workspace", JSON.stringify(workspace));
                localStorage.setItem("mantine-color-scheme", scheme);
            },
            { workspace: filesWorkspaceFixture.workspace, scheme },
        );
        const chapters = ["First", "Morra"].map((title, index) => ({
            pgn: `[Event "${title}"]\n\n${index === 0 ? "1. e4 e5 *" : "1. d4 d5 *"}`,
            stamp: String(index + 1).repeat(64),
            revision: "library-chapters",
            present: true,
        }));
        const tokens = Object.fromEntries(
            chapters.map((chapter, index) => [
                chapter.pgn,
                [
                    {
                        type: "Header",
                        value: { tag: "Event", value: index === 0 ? "First" : "Morra" },
                    },
                    { type: "San", value: index === 0 ? "e4" : "d4" },
                    { type: "San", value: index === 0 ? "e5" : "d5" },
                    { type: "Outcome", value: "*" },
                ],
            ]),
        );
        const file = { ...gameOpeningFixture.file, name: "White repertoire.pgn" };
        await mockScenario({
            commands: filesWorkspaceCommands([[file]], {
                ...gameOpeningCommands,
                count_pgn_games: { result: 2 },
                read_games: { pgnGames: chapters },
                read_game: { pgnGames: chapters },
                file_revision: { result: "library-chapters" },
                lex_pgn: { pgnTokens: tokens },
            }),
        });
        await page.goto("/");
        const tabs = page.getByRole("tablist").first().getByRole("tab");
        const row = page.locator("[data-library-row]").filter({ hasText: "White repertoire" });
        await expect(row).toHaveAttribute("aria-expanded", "false");
        await row.focus();
        await page.keyboard.press("Enter");
        await expect(row).toHaveAttribute("aria-expanded", "true");
        await expect(tabs).toHaveCount(1);
        await expect(tabs.first()).toContainText("New Tab");
        const list = page
            .locator("[data-home-library]")
            .getByRole("list", { name: "Games", exact: true });
        await expect(list.getByRole("button")).toHaveCount(2);
        await expect(list.locator('[aria-current="true"]')).toHaveCount(0);
        await testInfo.attach(`library-chapters-expanded-${scheme}.png`, {
            body: await page.screenshot(),
            contentType: "image/png",
        });
        await row.focus();
        await page.keyboard.press("Tab");
        await expect(list.getByRole("button").first()).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(list.getByRole("button").nth(1)).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(tabs).toHaveCount(1);
        await expect(tabs.first()).toHaveText("Morra");
        expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({
            kind: "file",
            gameNumber: 1,
            file: { name: file.name },
        });
        const label = tabs.first().locator("span").last();
        expect(await label.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
            true,
        );
        await tabs.first().hover();
        await expect(
            page.getByRole("tooltip", { name: "White repertoire › Morra", exact: true }),
        ).toBeVisible();
        await page.getByRole("tab", { name: "Info", exact: true }).click();
        await page.getByRole("button", { name: /^2\. Morra/ }).click();
        await page
            .getByRole("list", { name: "Games", exact: true })
            .locator('[role="button"]')
            .filter({ hasText: "First" })
            .click();
        await expect(tabs.first()).toHaveText("First");
        expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({ gameNumber: 0 });
        await tabs.first().hover();
        await expect(
            page.getByRole("tooltip", { name: "White repertoire › First", exact: true }),
        ).toBeVisible();
        await testInfo.attach(`library-chapter-opened-${scheme}.png`, {
            body: await page.screenshot(),
            contentType: "image/png",
        });
    });
}

test("workspace-tabs: selected tab on `/` pairs with its panel through shared ids", async ({
    page,
}) => {
    await page.goto("/");
    const tab = page.locator("header [role='tablist'] [role='tab'][aria-selected='true']");
    await expect(tab).toHaveCount(1);
    const controls = await tab.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    const panel = page.locator(`[id="${controls}"]`);
    await expect(panel).toHaveAttribute("role", "tabpanel");
    const labelledBy = await panel.getAttribute("aria-labelledby");
    expect(labelledBy).toBe(await tab.getAttribute("id"));
});

test("workspace-tabs: tabs stay in the row on Library and Settings, and the Settings page tab stays until closed", async ({
    page,
}) => {
    await page.goto("/");
    await newWorkspaceTabButton(page).click();
    const tabs = page.locator("header [role='tablist'] [role='tab']");
    await expect(tabs).toHaveCount(2);
    await page.getByRole("link", { name: "Library", exact: true }).click();
    await expect(page).toHaveURL("/library");
    await expect(tabs).toHaveCount(2);
    for (const tab of await tabs.all()) {
        await expect(tab).toHaveAttribute("aria-selected", "false");
        expect(await tab.getAttribute("aria-controls")).toBeNull();
    }
    const settings = page.locator("header [data-page-tab='settings']");
    const showSettings = settings.getByRole("button", { name: "Settings", exact: true });
    const closeSettings = settings.getByRole("button", { name: "Close Settings", exact: true });
    const openSettingsFromMenu = async () => {
        await page.getByRole("button", { name: "Application menu", exact: true }).click();
        await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
        await expect(page).toHaveURL("/settings");
    };

    // Closing the shown page returns to Library when the user came from Library.
    await openSettingsFromMenu();
    await expect(tabs).toHaveCount(2);
    await expect(showSettings).toHaveAttribute("aria-current", "page");
    await closeSettings.click();
    await expect(page).toHaveURL("/library");
    await expect(settings).toHaveCount(0);

    // The page tab survives Library and a board, and comes back after a reload.
    await openSettingsFromMenu();
    await page.getByRole("link", { name: "Library", exact: true }).click();
    await expect(page).toHaveURL("/library");
    await expect(settings).toBeVisible();
    await expect(showSettings).not.toHaveAttribute("aria-current", "page");
    await tabs.first().click();
    await expect(page).toHaveURL("/");
    await expect(settings).toBeVisible();
    await preserveStorageForReload(page);
    await expect(tabs).toHaveCount(2);
    await expect(settings).toBeVisible();

    // Its X on the shown page returns to the board the user came from.
    await showSettings.click();
    await expect(page).toHaveURL("/settings");
    await closeSettings.click();
    await expect(page).toHaveURL("/");
    await expect(settings).toHaveCount(0);

    // Switching away from Settings and returning keeps the chosen category; closing resets to Board.
    await openSettingsFromMenu();
    await page.locator('[role="tab"][data-settings-category="sound"]').click();
    await expect(page).toHaveURL("/settings?category=sound");
    await expect(page.locator('[role="tab"][data-settings-category="sound"]')).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await page.getByRole("link", { name: "Library", exact: true }).click();
    await expect(page).toHaveURL("/library");
    await showSettings.click();
    await expect(page).toHaveURL("/settings?category=sound");
    await expect(page.locator('[role="tab"][data-settings-category="sound"]')).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await closeSettings.click();
    await expect(page).toHaveURL("/library");
    await openSettingsFromMenu();
    await expect(page.locator('[role="tab"][data-settings-category="board"]')).toHaveAttribute(
        "aria-selected",
        "true",
    );
});

test("workspace-tabs: F2 and Shift+F10 reach rename and the tab menu", async ({ page }) => {
    await page.goto("/");
    const tab = page.locator("header [role='tablist'] [role='tab']").first();
    await tab.focus();
    await page.keyboard.press("F2");
    const dialog = page.getByRole("dialog");
    // The field, not the close button, has the focus: typing and Enter rename without a click.
    await expect(dialog.getByRole("textbox", { name: "Rename tab", exact: true })).toBeFocused();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("Najdorf");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(tab).toHaveAccessibleName(/Najdorf/);
    await tab.focus();
    await page.keyboard.press("Shift+F10");
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Duplicate tab", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tab).toBeFocused();
});

test("workspace-tabs: an overflowing unselected tab shows its close control on hover and focus", async ({
    page,
}) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/");
    const newTab = page.getByRole("button", { name: /^new tab$/i });
    for (let count = 2; count <= 14; count++) {
        await newTab.click();
        await expect(page.locator("header [role='tablist'] [role='tab']")).toHaveCount(count);
    }
    const unselected = page
        .locator("header [role='tablist'] [role='tab'][aria-selected='false']")
        .first();
    const close = unselected.locator("xpath=following-sibling::button[1]");
    await expect(close).toHaveCSS("opacity", "0");
    await unselected.hover();
    await expect(close).not.toHaveCSS("opacity", "0");
    await page.mouse.move(0, 0);
    await expect(close).toHaveCSS("opacity", "0");
    await unselected.focus();
    await expect(close).not.toHaveCSS("opacity", "0");
});

test.describe("Hindi labels", () => {
    test.use({ appLocale: "hi-IN" });

    // Vowel signs reach above and past the layout box, so no box measurement sees them cut. A label
    // that hides its overflow must paint exactly what it paints with the overflow shown.
    test("show every vowel sign in tabs, buttons and the settings title", async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        // Text edges blend a little differently once the overflow shows, which moves a few pixels.
        // A cut sign is missing far more of them.
        const changedPixels = (before: Buffer, after: Buffer) =>
            page.evaluate(
                async (images) => {
                    const [a, b] = await Promise.all(
                        images.map(async (image) => {
                            const bitmap = await createImageBitmap(
                                await (await fetch(`data:image/png;base64,${image}`)).blob(),
                            );
                            const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
                            const context = canvas.getContext("2d")!;
                            context.drawImage(bitmap, 0, 0);
                            return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
                        }),
                    );
                    let changed = 0;
                    for (let i = 0; i < a.length; i += 4)
                        if ([0, 1, 2].some((c) => Math.abs(a[i + c] - b[i + c]) > 48)) changed++;
                    return changed;
                },
                [before, after].map((image) => image.toString("base64")),
            );
        const paintsAlikeUnclipped = async (locator: Locator) => {
            const label = locator.filter({ visible: true }).first();
            await expect(label).toBeVisible();
            const box = (await label.boundingBox())!;
            const clip = {
                x: box.x - 4,
                y: box.y - 4,
                width: box.width + 8,
                height: box.height + 8,
            };
            const clipped = await page.screenshot({ clip });
            await label.evaluate((node) =>
                (node as HTMLElement).style.setProperty("overflow", "visible", "important"),
            );
            expect(
                await changedPixels(clipped, await page.screenshot({ clip })),
                `pixels of "${await label.textContent()}" cut off`,
            ).toBeLessThanOrEqual(3);
        };

        await page.goto("/");
        await waitForFontsSettled(page);
        await page.mouse.move(0, 899);
        // "लाइब्रेरी" rises above the line, "खेलें" ends in a dot past its width.
        await paintsAlikeUnclipped(page.getByText("लाइब्रेरी", { exact: true }));
        await paintsAlikeUnclipped(page.getByText("नया टैब", { exact: true }));
        await paintsAlikeUnclipped(page.locator(".mantine-Button-label", { hasText: "खेलें" }));

        // The scroll area cuts whatever rises above its first line, so compare the title's upper
        // half there with the same title moved down.
        await page.goto("/settings?category=board");
        await waitForFontsSettled(page);
        const title = page.getByRole("tabpanel").getByText("बोर्ड", { exact: true }).first();
        const box = (await title.boundingBox())!;
        const clip = { x: box.x, y: box.y - 6, width: 60, height: 6 + box.height / 2 };
        const atEdge = await page.screenshot({ clip });
        await title.evaluate((node) => {
            (node as HTMLElement).style.transform = "translateY(12px)";
        });
        const moved = await page.screenshot({ clip: { ...clip, y: clip.y + 12 } });
        expect(
            await changedPixels(atEdge, moved),
            "pixels of the title cut off",
        ).toBeLessThanOrEqual(3);
    });
});

test("application menu: one line per entry, View and Help open beside it", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    // With AI available the menu is at its fullest: Game from Photo shows.
    await mockScenario({ commands: scoresheetPhotoCommands() });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/library");
    await page.getByRole("button", { name: "Application menu", exact: true }).click();
    const root = page.getByRole("menu", { name: "Application menu", exact: true });
    await expect(root.getByRole("menuitem", { name: /^Game from Photo/ })).toBeVisible();
    await expect(root.getByRole("menuitem", { name: "Coach", exact: true })).toHaveCount(0);
    const heights = await root
        .getByRole("menuitem")
        .evaluateAll((items) =>
            items.map((item) => Math.round(item.getBoundingClientRect().height)),
        );
    expect(new Set(heights).size, `entry heights ${heights.join(", ")}`).toBe(1);

    for (const name of ["View", "Help"]) {
        const entry = root.getByRole("menuitem", { name, exact: true });
        await entry.hover();
        const list = page.getByRole("menu", { name, exact: true });
        await expect(list).toBeVisible();
        // Only one list stays open, and it lies outside the menu, not clipped by its scroll box.
        await expect(page.getByRole("menu")).toHaveCount(2);
        const rootBox = (await root.boundingBox())!;
        const listBox = (await list.boundingBox())!;
        expect(listBox.x).toBeGreaterThanOrEqual(rootBox.x + rootBox.width - 8);
        const last = list.getByRole("menuitem").last();
        expect(
            await last.evaluate((item) => {
                const box = item.getBoundingClientRect();
                return item.contains(
                    document.elementFromPoint(box.right - 4, box.top + box.height / 2),
                );
            }),
            `${name} is reachable to its right edge`,
        ).toBe(true);
    }
    await expect(page).toHaveScreenshot("application-menu-help.png");
    await assertNoHorizontalOverflow();
});

for (const width of [1280, 320]) {
    test(`application menu: opening View or Help moves no entry at ${width}px`, async ({
        page,
        mockScenario,
    }) => {
        await mockScenario({});
        await page.setViewportSize({ width, height: 800 });
        await page.goto("/library");
        await page.getByRole("button", { name: "Application menu", exact: true }).click();
        const root = page.getByRole("menu", { name: "Application menu", exact: true });
        const entry = (name: string) => root.getByRole("menuitem", { name, exact: true });
        await expect(entry("Exit")).toBeVisible();
        const positions = async () => {
            const tops: Record<string, number> = {};
            for (const name of ["View", "Help", "Exit"])
                tops[name] = (await entry(name).boundingBox())!.y;
            return tops;
        };
        const closed = await positions();
        // Help first: at 320px the open View list covers Help, so the pointer cannot go on to it.
        for (const name of ["Help", "View"]) {
            await entry(name).hover();
            await expect(page.getByRole("menu", { name, exact: true })).toBeVisible();
            await expect(page.getByRole("menu")).toHaveCount(2);
            expect(await positions(), `positions with ${name} open`).toEqual(closed);
        }
    });
}

test("application menu: a shortcut keeps its distance from the longest label", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({});
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/library");
    await page.getByRole("button", { name: "Application menu", exact: true }).click();
    await page.getByRole("menuitem", { name: "View", exact: true }).hover();
    const entries = page.getByRole("menu", { name: "View", exact: true }).getByRole("menuitem");
    await expect(entries).toHaveCount(2);
    const { gaps, spacing } = await entries.evaluateAll((items) => {
        const probe = document.createElement("div");
        probe.style.width = "var(--mantine-spacing-xs)";
        document.body.append(probe);
        const spacing = probe.getBoundingClientRect().width;
        probe.remove();
        const gaps = items.map((item) => {
            // The contents, not the element: the section's box includes the gap as its padding.
            const textBox = (selector: string) => {
                const range = document.createRange();
                range.selectNodeContents(item.querySelector(selector)!);
                return range.getBoundingClientRect();
            };
            return (
                textBox('.mantine-Menu-itemSection[data-position="right"]').left -
                textBox(".mantine-Menu-itemLabel").right
            );
        });
        return { gaps, spacing };
    });
    expect(spacing).toBeGreaterThan(0);
    // Half a pixel for rounding of the text widths.
    expect(Math.min(...gaps), `gaps ${gaps.join(", ")}`).toBeGreaterThanOrEqual(spacing - 0.5);
});

test("application menu: a language with long labels widens the menu instead of wrapping", async ({
    page,
    mockScenario,
}) => {
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "pt-PT"));
    await mockScenario({ commands: scoresheetPhotoCommands() });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/library");
    await page.getByRole("button", { name: "Menu da aplicação", exact: true }).click();
    const root = page.getByRole("menu", { name: "Menu da aplicação", exact: true });
    await expect(root.getByRole("menuitem", { name: /^Partida a partir de foto/ })).toBeVisible();
    const heights = await root
        .getByRole("menuitem")
        .evaluateAll((items) =>
            items.map((item) => Math.round(item.getBoundingClientRect().height)),
        );
    expect(new Set(heights).size, `entry heights ${heights.join(", ")}`).toBe(1);
    // Wider than the 16rem minimum, which this label does not fit.
    expect((await root.boundingBox())!.width).toBeGreaterThan(256);
});

test("workspace-tabs: a crash stays in its tab while the other tabs stay usable", async ({
    page,
    assertAccessible,
    assertNoHorizontalOverflow,
    capture,
}) => {
    // Chessground makes this element itself, so the board of a tab can be made to fail on demand.
    // React also prints a caught crash; only that deliberate one is kept from the browser log.
    await page.addInitScript(() => {
        const state = window as unknown as { crashBoards?: boolean };
        const createElement = document.createElement.bind(document);
        document.createElement = ((name: string, options?: ElementCreationOptions) => {
            if (state.crashBoards && name === "cg-board") throw new Error("deliberate board crash");
            return createElement(name, options);
        }) as typeof document.createElement;
        const printError = console.error.bind(console);
        console.error = (...args: unknown[]) => {
            if (!args.some((arg) => String(arg).includes("deliberate board crash")))
                printError(...args);
        };
    });
    const crashBoards = (on: boolean) =>
        page.evaluate((value) => {
            (window as unknown as { crashBoards?: boolean }).crashBoards = value;
        }, on);
    const crashLogs = () =>
        page.evaluate(
            () =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter(
                        ({ command, args }) =>
                            command === "plugin:log|log" &&
                            JSON.stringify(args).includes("deliberate board crash"),
                    ).length,
        );
    const tabs = page.locator("header [role='tablist'] [role='tab']");
    const board = page.getByRole("group", { name: /^Chessboard, / });
    const crash = page.getByRole("heading", { name: "An error occurred", exact: true });

    // Tab 1 holds an unsaved game.
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await playBoardMove(page, page.locator("cg-board").first(), "e2", "e4");
    const movedPawn = board.getByRole("cell", { name: "e4, White Pawn", exact: true });
    await expect(movedPawn).toHaveCount(1);
    await newWorkspaceTabButton(page).click();
    await expect(tabs).toHaveCount(2);

    await crashBoards(true);
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await expect(crash).toBeVisible();
    expect(await crashLogs()).toBe(1);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await capture("workspace-tabs-crashed-tab");

    await page.getByRole("button", { name: "Send feedback", exact: true }).last().click();
    const feedback = page.getByRole("dialog");
    await expect(feedback.getByRole("textbox", { name: /message/i })).toHaveValue(
        /deliberate board crash\nboard tab \(analysis\)/,
    );
    await page.keyboard.press("Escape");
    await expect(feedback).toHaveCount(0);

    await crashBoards(false);
    await tabs.first().click();
    await expect(crash).toHaveCount(0);
    await expect(movedPawn).toHaveCount(1);

    await crashBoards(true);
    await tabs.nth(1).click();
    await expect(crash).toBeVisible();
    await crashBoards(false);
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(crash).toHaveCount(0);
    await expect(board).toBeVisible();

    // Tab 1 must be drawn before the next crash is armed, or it crashes itself and is the tab closed.
    await tabs.first().click();
    await expect(movedPawn).toHaveCount(1);
    await crashBoards(true);
    await tabs.nth(1).click();
    await expect(crash).toBeVisible();
    await crashBoards(false);
    await closeSelectedWorkspaceTab(page);
    await expect(tabs).toHaveCount(1);
    await expect(crash).toHaveCount(0);
    await expect(movedPawn).toHaveCount(1);

    // The game of tab 1 is still unsaved: closing it asks.
    await closeSelectedWorkspaceTab(page);
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(tabs).toHaveCount(1);
});
