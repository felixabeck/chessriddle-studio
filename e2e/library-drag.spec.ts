import type { Locator, Page } from "@playwright/test";
import type { FileWorkspaceDescriptor, PgnFileDrag } from "../src/bindings/generated";
import {
    databaseCommands,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    pgnFileCommands,
    selectFilesTreeRow,
    test,
    waitForFontsSettled,
    type MockScenario,
    releaseHeld,
} from "./fixtures";

const folder = filesWorkspaceFixture.openingDirectory;
const file = filesWorkspaceFixture.pgnFile;
const databaseId = "drag-target-db";
const databaseTitle = "Drag target";

const database = databaseCommands(databaseId, "drag.db3", {
    type: "success",
    title: databaseTitle,
    description: "Games to prepare with",
    player_count: 2,
    event_count: 2,
    game_count: 3,
    storage_size: "2048",
    indexed: false,
});

/** Three distinct games, answered by their index in the file. */
const games = [1, 2, 3].map((number) => ({
    pgn: `[White "White ${number}"]\n[Black "Black ${number}"]\n\n1. e4 c5 *`,
    stamp: String(number).padStart(64, "0"),
    revision: "drag-revision",
    present: true,
}));

/** `readRevision` is what the single-game read of a copy reports; the list reports the games' own. */
function threeGameCommands(readRevision = "drag-revision"): NonNullable<MockScenario["commands"]> {
    return {
        read_games: { pgnGames: games },
        read_game: { pgnGames: games.map((game) => ({ ...game, revision: readRevision })) },
        file_revision: { result: "drag-revision" },
        lex_pgn: {
            pgnTokens: Object.fromEntries(
                games.map((game, index) => [
                    game.pgn,
                    [
                        { type: "Header", value: { tag: "White", value: `White ${index + 1}` } },
                        { type: "Header", value: { tag: "Black", value: `Black ${index + 1}` } },
                        { type: "San", value: "e4" },
                        { type: "San", value: "c5" },
                        { type: "Outcome", value: "*" },
                    ],
                ]),
            ),
        },
    };
}

async function openLibrary(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    {
        type = "game",
        gameCount = file.gameCount,
        moreFiles = 0,
        commands = {},
    }: {
        type?: "game" | "repertoire";
        gameCount?: number;
        /** Further files, to make the list longer than its scroll container. */
        moreFiles?: number;
        commands?: NonNullable<MockScenario["commands"]>;
    } = {},
) {
    const listed = { ...file, gameCount, metadata: { type, tags: [] } };
    const others = Array.from({ length: moreFiles }, (_, index) => ({
        ...file,
        handle: { id: { id: `other-${index}` }, kind: "fileWorkspace" },
        name: `Other ${String(index).padStart(2, "0")}`,
    }));
    await mockScenario({
        commands: filesWorkspaceCommands([], {
            list_file_workspace: { result: { entries: [folder, listed, ...others], unread: [] } },
            ...pgnFileCommands,
            ...database,
            convert_pgn: { result: { skipped_games: 0 } },
            insert_db_game: { result: { id: 7, stamp: "c".repeat(64) } },
            move_workspace_entry: { result: null },
            move_games: { result: { changed: false, start: 0, order: [] } },
            ...commands,
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    const tree = page.getByRole("tree", { name: "Library", exact: true });
    const databaseRow = tree.getByRole("treeitem", { name: databaseTitle, exact: true });
    await expect(databaseRow).toBeVisible();
    await waitForFontsSettled(page);
    return {
        tree,
        databaseRow,
        folderRow: tree.getByRole("treeitem", { name: folder.name, exact: true }),
        fileName: tree
            .getByRole("treeitem", { name: file.name, exact: true })
            .getByText(file.name, { exact: true }),
    };
}

/** Presses on `source` and moves far enough to start the drag, leaving the button down. */
async function startDrag(page: Page, source: Locator, previewSelector: string) {
    await source.scrollIntoViewIfNeeded();
    const from = (await source.boundingBox())!;
    const x = from.x + Math.min(30, from.width / 2);
    const y = from.y + from.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 12, y, { steps: 3 });
    await expect(page.locator(previewSelector)).toBeVisible();
}

/** Drags `source` to `target`, leaving the button down. */
async function dragTo(page: Page, source: Locator, target: Locator, previewSelector: string) {
    await startDrag(page, source, previewSelector);
    // On a narrow window source and target are not on screen together: the wheel scrolls the list
    // and then the page while the button is held, and the drag keeps its payload.
    const height = page.viewportSize()!.height;
    await expect(async () => {
        const box = (await target.boundingBox())!;
        const offset = box.y + box.height / 2 - height / 2;
        if (box.y < 0 || box.y + box.height > height) {
            await page.mouse.wheel(0, offset);
            throw new Error("the target is still off screen");
        }
    }).toPass({ intervals: [100] });
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
}

const treePreview = "body > [inert]";
const linePreview = "[data-line-drag-preview]";

function invocations(page: Page, command: string) {
    return page.evaluate(
        (wanted) =>
            window.__E2E_TAURI__
                .invocations()
                .filter((call) => call.command === wanted)
                .map((call) => call.args),
        command,
    );
}

test("library-drag: a file dragged onto a folder moves there", async ({ page, mockScenario }) => {
    const { fileName, folderRow } = await openLibrary(page, mockScenario);
    await expect(folderRow).toHaveCSS("box-shadow", "none");
    await dragTo(page, fileName, folderRow, treePreview);
    await expect(folderRow).toHaveAttribute("data-drop-highlight", "");
    // A full ring inside the row, unlike the selection's bar and the hover's tint alone.
    await expect(folderRow).toHaveCSS("box-shadow", /0px 0px 0px 2px inset$/);
    await expect(folderRow).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.mouse.up();
    await expect(folderRow).toHaveCSS("box-shadow", "none");
    await expect(page.locator(treePreview)).toHaveCount(0);
    await expect(folderRow).not.toHaveAttribute("data-drop-highlight");
    await expect
        .poll(() => invocations(page, "move_workspace_entry"))
        .toEqual([expect.objectContaining({ entry: file.handle, targetDirectory: folder.handle })]);
    expect(await invocations(page, "convert_pgn")).toEqual([]);
});

test("library-drag: a file dragged onto a database is added to it", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    const { fileName, databaseRow, tree } = await openLibrary(page, mockScenario);
    await dragTo(page, fileName, databaseRow, treePreview);
    await expect(databaseRow).toHaveAttribute("data-drop-highlight", "");
    await assertNoHorizontalOverflow();
    await expect(tree.locator('[data-section="databases"]')).toHaveScreenshot(
        "database-drop-highlight.png",
    );
    await page.mouse.up();
    await expect(databaseRow).not.toHaveAttribute("data-drop-highlight");
    await expect
        .poll(() => invocations(page, "convert_pgn"))
        .toEqual([
            expect.objectContaining({
                files: [file.handle],
                database: { id: { id: databaseId }, kind: "database" },
            }),
        ]);
    expect(await invocations(page, "issue_pgn_workspace")).toEqual([]);
    expect(await invocations(page, "move_workspace_entry")).toEqual([]);
});

/** Opens the three-game file with its second game previewed and returns the third line. */
async function thirdLine(page: Page, listName = "Games") {
    await selectFilesTreeRow(page, file.name);
    const list = page.getByRole("list", { name: listName, exact: true });
    const second = list.locator('[data-line-index="1"] [role="button"]');
    await second.click();
    await expect(second).toHaveAttribute("aria-current", "true");
    const third = list.locator('[data-line-index="2"] [role="button"]');
    await expect(third).toContainText("White 3");
    return third;
}

for (const type of ["game", "repertoire"] as const) {
    test(`library-drag: a ${type} line dragged onto a database is copied`, async ({
        page,
        mockScenario,
    }) => {
        const { databaseRow } = await openLibrary(page, mockScenario, {
            type,
            gameCount: games.length,
            commands: threeGameCommands(),
        });
        const third = await thirdLine(page, type === "repertoire" ? "Chapters" : "Games");
        await dragTo(page, third, databaseRow, linePreview);
        await expect(databaseRow).toHaveAttribute("data-drop-highlight", "");
        await expect(page.locator("[data-line-drop-marker]:visible")).toHaveCount(0);
        await page.mouse.up();
        await expect(page.locator(linePreview)).toHaveCount(0);
        await expect(page.getByText(`Game copied to ${databaseTitle}.`)).toBeVisible();
        // The dragged game, neither the first nor the previewed one.
        expect(await invocations(page, "read_game")).toEqual([
            expect.objectContaining({ file: file.handle, n: 2 }),
        ]);
        expect(await invocations(page, "insert_db_game")).toEqual([
            { file: { id: { id: databaseId }, kind: "database" }, pgn: games[2].pgn },
        ]);
        expect(await invocations(page, "move_games")).toEqual([]);
        expect(await invocations(page, "convert_pgn")).toEqual([]);
    });
}

test("library-drag: a line of a changed file is not copied and the list is read again", async ({
    page,
    mockScenario,
}) => {
    const { databaseRow } = await openLibrary(page, mockScenario, {
        gameCount: games.length,
        commands: threeGameCommands("changed-revision"),
    });
    const line = await thirdLine(page);
    // The list reads all three games; the preview reads one at a time.
    const listReads = async () =>
        (await invocations(page, "read_games")).filter((args) => {
            const { start, end } = args as { start: number; end: number };
            return start === 0 && end === games.length - 1;
        }).length;
    const before = await listReads();
    await dragTo(page, line, databaseRow, linePreview);
    await page.mouse.up();
    await expect(page.getByText(`Copying a game to ${databaseTitle} failed`)).toBeVisible();
    await expect(page.getByText(/The file changed, so the game was not copied/)).toBeVisible();
    await expect.poll(listReads).toBeGreaterThan(before);
    expect(await invocations(page, "insert_db_game")).toEqual([]);
});

test("library-drag: a drag resting at the list's edge scrolls the list", async ({
    page,
    mockScenario,
}) => {
    const { fileName } = await openLibrary(page, mockScenario, { moreFiles: 30 });
    const list = page.locator("[data-drag-scroll]");
    const scrollTop = () => list.evaluate((element) => element.scrollTop);
    await startDrag(page, fileName, treePreview);
    const box = (await list.boundingBox())!;
    const x = box.x + box.width / 2;
    const visibleBottom = Math.min(box.y + box.height, page.viewportSize()!.height);
    // One move each: while the pointer rests, only the drag's own frames can scroll.
    await page.mouse.move(x, visibleBottom - 4);
    await expect.poll(scrollTop).toBeGreaterThan(300);
    await page.mouse.move(x, Math.max(box.y, 0) + 4);
    await expect.poll(scrollTop).toBe(0);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await invocations(page, "move_workspace_entry")).toEqual([]);
});

// The operating system's drag cannot be driven; these send the events the native side sends.
const droppedFiles: FileWorkspaceDescriptor[] = ["First dropped", "Second dropped"].map((name) => ({
    handle: { id: { id: name }, kind: "fileWorkspace" },
    displayName: `${name}.pgn`,
    availability: "available",
}));

function emitPgnDrag(page: Page, payload: PgnFileDrag) {
    return page.evaluate((event) => window.__E2E_TAURI__.emit("pgn-file-drag", event), payload);
}

/** The centre of `target` in the viewport's CSS pixels, scrolled into view first. */
async function centreOf(target: Locator) {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    return { window: "main" as const, x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** As the native side reports a drop: the release at once, then the granted files. */
async function dropPgnFiles(page: Page, target: Locator) {
    const position = await centreOf(target);
    await emitPgnDrag(page, { kind: "dropping", drop: 1, position });
    await emitPgnDrag(page, {
        kind: "drop",
        drop: 1,
        position,
        files: droppedFiles,
        skipped: 0,
        failed: 0,
    });
}

test("library-drag: an os drop drag highlights a database row and its drop adds the files", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    const { databaseRow, tree } = await openLibrary(page, mockScenario);
    const position = await centreOf(databaseRow);
    await emitPgnDrag(page, {
        kind: "enter",
        carriesPgn: true,
        carriesPictures: false,
        position: { window: "main", x: 0, y: 0 },
    });
    await expect(databaseRow).not.toHaveAttribute("data-drop-highlight");
    await emitPgnDrag(page, { kind: "over", position });
    await expect(databaseRow).toHaveAttribute("data-drop-highlight", "");
    await assertNoHorizontalOverflow();
    await expect(tree.locator('[data-section="databases"]')).toHaveScreenshot(
        "os-drop-database-highlight.png",
    );
    await dropPgnFiles(page, databaseRow);
    await expect(databaseRow).not.toHaveAttribute("data-drop-highlight");
    await expect
        .poll(() => invocations(page, "convert_pgn"))
        .toEqual([
            expect.objectContaining({
                files: droppedFiles.map((dropped) => dropped.handle),
                database: { id: { id: databaseId }, kind: "database" },
            }),
        ]);
    await expect(page).toHaveURL("/library");
    expect(await invocations(page, "count_pgn_games")).toEqual([]);
});

test("library-drag: an os drop elsewhere opens the files as tabs on the board", async ({
    page,
    mockScenario,
}) => {
    const { folderRow } = await openLibrary(page, mockScenario, {
        commands: { count_pgn_games: { result: 1 } },
    });
    await dropPgnFiles(page, folderRow);
    await expect(page).toHaveURL(/\/$/);
    const tabs = page.getByRole("tab", { name: /Weiss - Schwarz/ });
    await expect(tabs).toHaveCount(2);
    await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
    expect(await invocations(page, "read_game")).toEqual(
        droppedFiles.map((dropped) => expect.objectContaining({ file: dropped.handle, n: 0 })),
    );
    expect(await invocations(page, "convert_pgn")).toEqual([]);
});

test("library-drag: an os drop on a converting database imports nothing and says so", async ({
    page,
    mockScenario,
}) => {
    const { fileName, databaseRow } = await openLibrary(page, mockScenario, {
        commands: { convert_pgn: { hold: true, result: { skipped_games: 0 } } },
    });
    // An import started inside the app keeps the database busy.
    await dragTo(page, fileName, databaseRow, treePreview);
    await page.mouse.up();
    const progress = page.locator('[data-database-drop][role="group"]');
    await expect(progress).toBeVisible();

    await emitPgnDrag(page, {
        kind: "enter",
        carriesPgn: true,
        carriesPictures: false,
        position: await centreOf(progress),
    });
    await expect(page.locator("[data-drop-highlight]")).toHaveCount(0);
    await dropPgnFiles(page, progress);
    await expect(page.getByText(`${databaseTitle} cannot take games right now.`)).toBeVisible();
    expect(await invocations(page, "convert_pgn")).toHaveLength(1);
    expect(await invocations(page, "count_pgn_games")).toEqual([]);
    await expect(page).toHaveURL("/library");
    await releaseHeld(page, "convert_pgn");
    await expect(progress).toHaveCount(0);
});

const databaseHandle = { id: { id: databaseId }, kind: "database" } as const;
const databaseFolder = (id: string, name: string, parent: string | null) => ({
    handle: { id: { id }, kind: "databaseFolder" },
    name,
    parent: parent ? { id: { id: parent }, kind: "databaseFolder" } : null,
});
const onlineGames = databaseFolder("folder-online", "Online games", null);
const year = databaseFolder("folder-2025", "2025", "folder-online");

/** The Databases tree with `Online games / 2025` beside the database at the top level. */
function databaseTreeCommands(
    move: NonNullable<MockScenario["commands"]>[string] = { result: null },
): NonNullable<MockScenario["commands"]> {
    return {
        list_workspace_databases: {
            result: {
                entries: [
                    {
                        handle: databaseHandle,
                        filename: "drag.db3",
                        availability: "available",
                        parent: null,
                    },
                ],
                folders: [onlineGames, year],
                unread: [],
            },
        },
        move_database_entry: move,
    };
}

async function openOnlineGames(tree: Locator) {
    const online = tree.getByRole("treeitem", { name: onlineGames.name, exact: true });
    await online.click();
    const nested = tree.getByRole("treeitem", { name: year.name, exact: true });
    await expect(nested).toBeVisible();
    return { online, nested };
}

test("library-drag: a database dragged onto a database folder moves into it", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    const { tree, databaseRow } = await openLibrary(page, mockScenario, {
        commands: databaseTreeCommands(),
    });
    const { nested } = await openOnlineGames(tree);
    await assertNoHorizontalOverflow();
    await expect(tree.locator('[data-section="databases"]')).toHaveScreenshot(
        "database-folders.png",
    );
    await dragTo(page, databaseRow.getByText(databaseTitle, { exact: true }), nested, treePreview);
    await expect(nested).toHaveAttribute("data-drop-highlight", "");
    await page.mouse.up();
    await expect(nested).not.toHaveAttribute("data-drop-highlight");
    await expect
        .poll(() => invocations(page, "move_database_entry"))
        .toEqual([{ entry: databaseHandle, destination: year.handle }]);
});

test("library-drag: a database folder dragged onto the Databases heading moves to the top", async ({
    page,
    mockScenario,
}) => {
    const { tree } = await openLibrary(page, mockScenario, { commands: databaseTreeCommands() });
    const { online, nested } = await openOnlineGames(tree);
    const heading = tree.locator("[data-database-root-drop]");
    // A folder is no destination for itself, nor for the folder it already sits in.
    await dragTo(page, nested.getByText(year.name, { exact: true }), online, treePreview);
    await expect(online).not.toHaveAttribute("data-drop-highlight");
    const box = (await heading.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
    await expect(heading).toHaveAttribute("data-drop-highlight", "");
    await page.mouse.up();
    await expect
        .poll(() => invocations(page, "move_database_entry"))
        .toEqual([{ entry: year.handle, destination: null }]);
});

test("library-drag: a refused database move says why", async ({ page, mockScenario }) => {
    const { tree, databaseRow } = await openLibrary(page, mockScenario, {
        commands: databaseTreeCommands({
            error: {
                tag: "backend-error",
                category: "conflict",
                message: "database folder move is in progress",
                databaseBusy: true,
            },
        }),
    });
    const online = tree.getByRole("treeitem", { name: onlineGames.name, exact: true });
    await dragTo(page, databaseRow.getByText(databaseTitle, { exact: true }), online, treePreview);
    await page.mouse.up();
    await expect(page.getByText("Could not move", { exact: true })).toBeVisible();
    await expect(
        page.getByText("A database in it is in use. Try again when the work on it has finished.", {
            exact: true,
        }),
    ).toBeVisible();
    await expect(databaseRow).toBeVisible();
});

test("library-drag: databases and PGN files stay in their own trees", async ({
    page,
    mockScenario,
}) => {
    const { tree, databaseRow, folderRow, fileName } = await openLibrary(page, mockScenario, {
        commands: databaseTreeCommands(),
    });
    const online = tree.getByRole("treeitem", { name: onlineGames.name, exact: true });
    await dragTo(
        page,
        databaseRow.getByText(databaseTitle, { exact: true }),
        folderRow,
        treePreview,
    );
    await expect(folderRow).not.toHaveAttribute("data-drop-highlight");
    await page.mouse.up();
    await dragTo(page, fileName, online, treePreview);
    await expect(online).not.toHaveAttribute("data-drop-highlight");
    await page.mouse.up();
    expect(await invocations(page, "move_database_entry")).toEqual([]);
    expect(await invocations(page, "move_workspace_entry")).toEqual([]);
});

test("library-drag: a database being upgraded keeps its title and the full row width", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    const { tree, databaseRow } = await openLibrary(page, mockScenario, {
        commands: {
            get_db_info: {
                result: { status: "upgrading", filename: "drag.db3", title: databaseTitle },
            },
        },
    });
    const card = databaseRow.locator("button[aria-pressed][tabindex='-1']");
    const status = card.getByRole("status");
    await expect(status).toHaveText("Upgrading…");
    const { width, available } = await card.evaluate((element) => {
        const parent = element.parentElement!;
        const style = getComputedStyle(parent);
        return {
            width: element.getBoundingClientRect().width,
            available:
                parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        };
    });
    expect(Math.abs(width - available)).toBeLessThanOrEqual(1);
    // Beside the name the status starts under the Games caption, like the count it stands for.
    // A narrow row stacks them and shows no captions.
    const caption = tree.locator("[data-library-columns]").last().getByText("Games");
    if (await caption.isVisible()) {
        const [captionBox, statusBox] = [await caption.boundingBox(), await status.boundingBox()];
        expect(Math.abs(captionBox!.x - statusBox!.x)).toBeLessThanOrEqual(1);
    }
    await assertNoHorizontalOverflow();
});
