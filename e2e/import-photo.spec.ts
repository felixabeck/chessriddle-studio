import { expect, preserveStorageForReload, test, waitForTransitionsSettled } from "./fixtures";
import {
    importFromPhoto,
    PHOTO_DATA_URL,
    scoresheetConnection,
    scoresheetModels,
    scoresheetPhotoCommands,
    stubScoresheetGame,
    stubScoresheetPgnTokens,
} from "./scoresheetPhotoImport";

test("import from photo shows hint without a connection", async ({ page, mockScenario }) => {
    await mockScenario({
        commands: {
            coach_available: { result: true },
            coach_connection_handles: { result: [] },
            coach_connections: { result: [] },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Import Game" });
    await dialog.getByRole("button", { name: "Photo", exact: true }).click();
    await expect(
        dialog.getByText("Reading a scoresheet photo requires an AI connection."),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Open AI settings" })).toBeVisible();
    await waitForTransitionsSettled(page);
    await expect(dialog).toHaveScreenshot("import-photo-no-connection.png");
});

test("import from photo reads stubbed game and opens review tab with Photo panel and marked move", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: scoresheetPhotoCommands() });
    await page.goto("/");
    await importFromPhoto(page, {
        onBeforeRead: async (dialog) => {
            await waitForTransitionsSettled(page);
            await expect(dialog).toHaveScreenshot("import-photo-with-connection.png");
        },
    });

    // The new analysis tab opens with the Photo panel active and `e5` marked unsure.
    await expect(page.getByRole("tab", { name: "Photo", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.getByText("1 move to check")).toBeVisible();
    await expect(page.locator("[data-notation-unsure]")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Finish review" })).toHaveCount(0);
    await expect(page.locator("[data-scoresheet-page-overlay]")).toHaveCount(0);
    await expect(page.locator("[data-scoresheet-enlarge-overlay]")).toBeVisible();

    // Controls sit on one row at normal width.
    const rowGeometry = await page.locator("[data-scoresheet-review-row]").evaluate((row) => {
        const count = row.querySelector("[data-scoresheet-unsure-count]")!.getBoundingClientRect();
        const mark = Array.from(row.querySelectorAll("button"))
            .find((b) => b.textContent?.includes("Mark as checked"))!
            .getBoundingClientRect();
        return {
            sameRow: mark.top < count.bottom && count.top < mark.bottom,
        };
    });
    expect(rowGeometry.sameRow).toBe(true);

    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("import-photo-review-tab.png");

    // Checking the only unsure move removes "Mark as checked" and shows "All moves checked".
    await page.getByRole("button", { name: "Next move to check", exact: true }).click();
    const markBtn = page.getByRole("button", { name: "Mark as checked", exact: true });
    await expect(markBtn).toBeEnabled();
    await markBtn.click();
    await expect(page.getByText("All moves checked")).toBeVisible();
    await expect(markBtn).toHaveCount(0);
});

test("a time control picked in the Photo panel starts the board clocks and is remembered", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: scoresheetPhotoCommands() });
    await page.goto("/");
    await importFromPhoto(page);

    const panelTimeControl = page
        .locator("[data-scoresheet-time-control]")
        .getByRole("textbox", { name: "Time control", exact: true });
    await expect(panelTimeControl).toHaveValue("None");
    await panelTimeControl.click();
    await page.getByRole("option", { name: "90 min + 30 s per move", exact: true }).click();
    await expect(panelTimeControl).toHaveValue("90 min + 30 s per move");
    await page.keyboard.press("Escape");

    // The sheet wrote no times, so after 1. e4 both clocks show the starting time.
    await page.locator("#bottomRight").getByRole("button", { name: "e4", exact: true }).click();
    for (const bar of ["above", "below"]) {
        await expect(
            page
                .locator(`[data-board-bar="${bar}"]`)
                .locator('[class*="whiteClock"], [class*="blackClock"]'),
        ).toHaveText("1:30:00");
    }
    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await expect(page.locator("[data-scoresheet-time-control]")).toHaveScreenshot(
        "import-photo-time-control.png",
    );

    // The pick is remembered for the next sheet without a written time control. (The stubbed lexer
    // ignores the PGN it gets, so the hand-over into the next game is proven by unit tests.)
    expect(await page.evaluate(() => localStorage.getItem("scoresheet-time-control-pick"))).toBe(
        JSON.stringify("5400+30"),
    );
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("the blank-time switch gives a move without a time the time above and is remembered", async ({
    page,
    mockScenario,
}) => {
    // White wrote a time on moves 1 and 3 and left move 2 blank; Black wrote none.
    const headers = stubScoresheetPgnTokens.filter((token) => token.type === "Header");
    await mockScenario({
        commands: {
            ...scoresheetPhotoCommands(),
            scoresheet_read: {
                result: {
                    ...stubScoresheetGame,
                    moves: [
                        { san: "e4", unsure: false, clock: 5400 },
                        { san: "e5", unsure: false },
                        { san: "Nf3", unsure: false },
                        { san: "Nc6", unsure: false },
                        { san: "Bb5", unsure: false, clock: 5280 },
                    ],
                },
            },
            lex_pgn: {
                result: [
                    ...headers,
                    { type: "San", value: "e4" },
                    { type: "Comment", value: "[%clk 1:30:00]" },
                    { type: "San", value: "e5" },
                    { type: "San", value: "Nf3" },
                    { type: "San", value: "Nc6" },
                    { type: "San", value: "Bb5" },
                    { type: "Comment", value: "[%clk 1:28:00]" },
                    { type: "Outcome", value: "1-0" },
                ],
            },
        },
    });
    await page.goto("/");
    await importFromPhoto(page);

    const toggle = page.getByRole("switch", { name: "Blank time = same as the move before" });
    const recorded = page.getByLabel(/^Clock time: /);
    await expect(toggle).not.toBeChecked();
    await expect(recorded).toHaveText(["1:30:00", "1:28:00"]);

    await toggle.click({ force: true });
    await expect(toggle).toBeChecked();
    await expect(recorded).toHaveText(["1:30:00", "1:30:00", "1:28:00"]);

    // The copied time is a recorded one on the board too, not an estimate.
    await page.locator("#bottomRight").getByRole("button", { name: "♘f3", exact: true }).click();
    const whiteClock = page.locator('[data-board-bar] [class*="whiteClock"]');
    await expect(whiteClock).toHaveText("1:30:00");
    await expect(whiteClock).not.toHaveAttribute("data-estimated", /.*/);

    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("import-photo-copied-times.png");
    expect(await page.evaluate(() => localStorage.getItem("scoresheet-copy-blank-times"))).toBe(
        "true",
    );

    await toggle.click({ force: true });
    await expect(recorded).toHaveText(["1:30:00", "1:28:00"]);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("Photo panel overlays work in full-size mode without covering scrollbars", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: scoresheetPhotoCommands() });
    await page.goto("/");

    // Return two large (1000x1000) valid JPEGs so full-size mode produces real scrollbars.
    await page.evaluate(() => {
        const internals = (
            window as unknown as {
                __TAURI_INTERNALS__: {
                    invoke: (cmd: string, args?: unknown) => Promise<unknown>;
                };
            }
        ).__TAURI_INTERNALS__;
        const origInvoke = internals.invoke.bind(internals);
        const makeLargeJpeg = (fill: string) => {
            const canvas = document.createElement("canvas");
            canvas.width = 1000;
            canvas.height = 1000;
            const ctx = canvas.getContext("2d")!;
            ctx.fillStyle = fill;
            ctx.fillRect(0, 0, 1000, 1000);
            return canvas.toDataURL("image/jpeg", 0.5);
        };
        const large1 = makeLargeJpeg("#f5f0e6");
        const large2 = makeLargeJpeg("#e6f0f5");
        internals.invoke = async (cmd: string, args?: unknown) => {
            if (cmd === "scoresheet_pick_photos") {
                return {
                    photos: [{ dataUrl: large1 }, { dataUrl: large2 }],
                    skipped: 0,
                    failed: 0,
                };
            }
            return origInvoke(cmd, args);
        };
    });

    await importFromPhoto(page, { expectedPhotoCount: 2 });

    const viewport = page.locator("[data-scoresheet-photo-size]");
    const enlargeOverlay = page.locator("[data-scoresheet-enlarge-overlay]");
    const pageOverlay = page.locator("[data-scoresheet-page-overlay]");
    await expect(viewport).toHaveAttribute("data-scoresheet-photo-size", "fit");
    await expect(enlargeOverlay).toBeVisible();
    await expect(pageOverlay).toBeVisible();
    await expect(pageOverlay.locator("[data-scoresheet-page]")).toHaveText("Page 1 of 2");

    // Switch to full-size mode and verify overflow + overlay geometry stays inside client area (not over scrollbars).
    await page.getByRole("button", { name: "Full size", exact: true }).click();
    await expect(viewport).toHaveAttribute("data-scoresheet-photo-size", "full");

    await expect
        .poll(async () =>
            viewport.evaluate(
                (el) => el.scrollWidth > el.clientWidth && el.scrollHeight > el.clientHeight,
            ),
        )
        .toBe(true);

    const geometry = await page.evaluate(() => {
        const vp = document.querySelector<HTMLElement>("[data-scoresheet-photo-size]")!;
        const enlarge = document.querySelector<HTMLElement>("[data-scoresheet-enlarge-overlay]")!;
        const pager = document.querySelector<HTMLElement>("[data-scoresheet-page-overlay]")!;
        const vpRect = vp.getBoundingClientRect();
        const enlargeRect = enlarge.getBoundingClientRect();
        const pagerRect = pager.getBoundingClientRect();
        const clientRight = vpRect.left + vp.clientWidth;
        const clientBottom = vpRect.top + vp.clientHeight;
        return {
            enlargeTopOk:
                enlargeRect.top >= vpRect.top && enlargeRect.top < vpRect.top + vp.clientHeight / 2,
            enlargeRightOk:
                enlargeRect.right <= clientRight &&
                enlargeRect.left >= vpRect.left + vp.clientWidth / 2,
            pagerBottomOk:
                pagerRect.bottom <= clientBottom &&
                pagerRect.bottom > vpRect.top + vp.clientHeight / 2,
            pagerHorizOk: pagerRect.left >= vpRect.left && pagerRect.right <= clientRight,
        };
    });
    expect(geometry).toEqual({
        enlargeTopOk: true,
        enlargeRightOk: true,
        pagerBottomOk: true,
        pagerHorizOk: true,
    });

    // Both overlays remain clickable in full-size mode.
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(pageOverlay.locator("[data-scoresheet-page]")).toHaveText("Page 2 of 2");
    await page.getByRole("button", { name: "Fit to panel", exact: true }).click();
    await expect(viewport).toHaveAttribute("data-scoresheet-photo-size", "fit");
});

test("import from photo keeps the mode cards even below the header and shows reading progress", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            coach_available: { result: true },
            coach_connection_handles: { result: ["conn-1"] },
            coach_connections: { result: [scoresheetConnection] },
            coach_models: { result: scoresheetModels },
            scoresheet_pick_photos: {
                result: { photos: [{ dataUrl: PHOTO_DATA_URL }], skipped: 0, failed: 0 },
            },
            // Held long enough that the whole progress state can be inspected.
            scoresheet_read: { result: stubScoresheetGame, delay: 600_000 },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Import Game" });
    const photoCard = dialog.getByRole("button", { name: "Photo", exact: true });
    await photoCard.click();

    // A label that wraps must make every card taller together, and the row keeps a gap under the
    // header's divider instead of touching it.
    // The card's accessible name changes with its label, so keep a handle to the same element.
    const photoCardHandle = await photoCard.elementHandle();
    const singleLineHeight = (await photoCard.boundingBox())!.height;
    const relabelled = await photoCardHandle!.evaluate((card) => {
        const label = card.querySelector("p");
        if (!label) return false;
        label.textContent = "A much longer label that has to wrap onto two lines";
        return true;
    });
    expect(relabelled).toBe(true);
    expect((await photoCardHandle!.boundingBox())!.height).toBeGreaterThan(singleLineHeight);
    const header = dialog.locator(".mantine-Modal-header");
    const cards = dialog.locator("fieldset").first().getByRole("button");
    await expect(cards).toHaveCount(4);
    const headerBox = await header.boundingBox();
    const boxes = await Promise.all(
        Array.from({ length: 4 }, (_, index) => cards.nth(index).boundingBox()),
    );
    expect(headerBox).not.toBeNull();
    const heights = boxes.map((box) => Math.round(box!.height));
    expect(new Set(heights).size).toBe(1);
    for (const box of boxes) {
        expect(box!.y - (headerBox!.y + headerBox!.height)).toBeGreaterThanOrEqual(8);
    }
    await photoCardHandle!.evaluate((card) => {
        const label = card.querySelector("p");
        if (label) label.textContent = "Photo";
    });

    await dialog.getByRole("button", { name: "Choose photos or PDF", exact: true }).click();
    await expect(dialog.locator("[data-scoresheet-thumbnails] img")).toHaveCount(1);
    await dialog.getByRole("button", { name: /^AI model: / }).click();
    await page.getByRole("textbox", { name: "Model" }).click();
    await page.getByRole("option", { name: "Vision Model" }).click();
    await dialog.getByText("Import Game", { exact: true }).click();

    await dialog.getByRole("button", { name: "Read game" }).click();
    await page
        .getByRole("dialog", { name: "Before you send photos" })
        .getByRole("button", { name: "Send photos", exact: true })
        .click();

    const progress = dialog.getByRole("button", { name: "Reading the scoresheet…" });
    await expect(progress).toBeVisible();
    await expect(progress).toHaveAttribute("aria-busy", "true");
    await expect(progress.locator(".mantine-Loader-root")).toBeVisible();
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeVisible();
    await expect(dialog.getByText("This can take a minute.", { exact: true })).toBeVisible();
    // The progress button spans the pane, like the button it replaces.
    const progressBox = await progress.boundingBox();
    const cancelBox = await cancel.boundingBox();
    expect(Math.round(progressBox!.width)).toBe(Math.round(cancelBox!.width));
    expect(cancelBox!.y).toBeGreaterThan(progressBox!.y);
    // Switching mode is blocked while the reading runs.
    await expect(dialog.getByRole("button", { name: "PGN", exact: true })).toBeDisabled();
    await waitForTransitionsSettled(page);
    await expect(dialog).toHaveScreenshot("import-photo-reading.png");

    await cancel.click();
    await expect(dialog.getByRole("button", { name: "Read game" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "PGN", exact: true })).toBeEnabled();
    await expect(dialog.locator("[data-scoresheet-thumbnails] img")).toHaveCount(1);
});

test("save imported photo game to PGN file, close tab, and reopen shows Photo tab with photo", async ({
    page,
    mockScenario,
}) => {
    const savedHandle = { id: { id: "e2e-scoresheet-pgn-file" }, kind: "fileWorkspace" } as const;
    const savedRevision = "e2e-scoresheet-pgn-rev-1";
    const savedStamp = "f".repeat(64);
    const savedGrant = {
        handle: savedHandle,
        displayName: "Scoresheet game.pgn",
        availability: "available" as const,
    };

    await mockScenario({
        commands: {
            ...scoresheetPhotoCommands(),
            issue_pgn_export_destination: { result: savedGrant },
            issue_pgn_workspace: { result: savedGrant },
            write_game: { result: { stamp: savedStamp, revision: savedRevision } },
            count_pgn_games: { result: 0 },
            file_revision: { result: savedRevision },
        },
    });
    const installPgnRoundTrip = () =>
        page.evaluate(
            ({ baseTokens, revision, stamp }) => {
                const pgnKey = "__E2E_SAVED_SCORESHEET_PGN__";
                const internals = (
                    window as unknown as {
                        __TAURI_INTERNALS__: {
                            invoke: (
                                cmd: string,
                                args?: Record<string, unknown>,
                            ) => Promise<unknown>;
                        };
                    }
                ).__TAURI_INTERNALS__;
                const origInvoke = internals.invoke.bind(internals);
                internals.invoke = async (cmd: string, args: Record<string, unknown> = {}) => {
                    if (cmd === "write_game") {
                        sessionStorage.setItem(pgnKey, String(args.pgn ?? ""));
                        return origInvoke(cmd, args);
                    }
                    if (cmd === "count_pgn_games") {
                        return sessionStorage.getItem(pgnKey) ? 1 : 0;
                    }
                    if (cmd === "read_game") {
                        const savedPgn = sessionStorage.getItem(pgnKey) ?? "";
                        return { pgn: savedPgn, stamp, revision, present: true };
                    }
                    if (cmd === "read_games") {
                        const savedPgn = sessionStorage.getItem(pgnKey) ?? "";
                        return savedPgn ? [{ pgn: savedPgn, stamp, revision, present: true }] : [];
                    }
                    if (cmd === "lex_pgn") {
                        const pgn = String(args.pgn ?? "");
                        const match = pgn.match(/\[ScoresheetPhotos "([^"]+)"\]/);
                        if (match) {
                            return [
                                {
                                    type: "Header",
                                    value: { tag: "ScoresheetPhotos", value: match[1] },
                                },
                                ...baseTokens,
                            ];
                        }
                        return baseTokens;
                    }
                    return origInvoke(cmd, args);
                };
            },
            { baseTokens: stubScoresheetPgnTokens, revision: savedRevision, stamp: savedStamp },
        );

    await page.goto("/");
    await installPgnRoundTrip();

    await importFromPhoto(page);
    await expect(page.getByRole("tab", { name: "Photo", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );

    // Save the imported game to a PGN file and verify the written PGN carries ScoresheetPhotos.
    await page.getByRole("button", { name: /^save pgn/i }).click();
    await expect(page.locator("[data-file-freshness]")).toHaveAttribute(
        "data-file-freshness",
        /^verified:/,
    );
    const writtenPgn = await page.evaluate(() => {
        const writeCall = window.__E2E_TAURI__
            .invocations()
            .find((item) => item.command === "write_game");
        return String((writeCall?.args as { pgn?: string } | undefined)?.pgn ?? "");
    });
    const tagMatch = writtenPgn.match(/\[ScoresheetPhotos "([0-9a-f]{64})"\]/);
    expect(tagMatch).not.toBeNull();
    const savedPhotoId = tagMatch![1];

    // Close the analysis tab, then reload the page to drop the renderer's in-memory photo cache.
    await page.getByRole("tab", { name: "Alice - Bob" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close tab", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Photo", exact: true })).toHaveCount(0);

    await preserveStorageForReload(page);
    await installPgnRoundTrip();

    // Reopen the saved PGN file via Application menu -> Open File.
    await page.getByRole("button", { name: "Application menu", exact: true }).click();
    await page.getByRole("menuitem", { name: "Open File" }).click();

    // The reopened game has no active review, yet offers the Photo tab and loads the photo through scoresheet_read_photos.
    const photoTab = page.getByRole("tab", { name: "Photo", exact: true });
    await expect(photoTab).toBeVisible();
    await photoTab.click();
    await expect(page.locator("[data-scoresheet-photo-size] img")).toHaveAttribute(
        "src",
        PHOTO_DATA_URL,
    );
    await expect(page.locator("[data-scoresheet-review-row]")).toHaveCount(0);

    const readPhotoCalls = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((item) => item.command === "scoresheet_read_photos")
            .map((item) => item.args),
    );
    expect(readPhotoCalls).toContainEqual(expect.objectContaining({ ids: [savedPhotoId] }));
});

test("multi-page missing photo keeps page overlay anchored inside the empty box", async ({
    page,
    mockScenario,
}) => {
    const idMissing = "a".repeat(64);
    const idOk = "b".repeat(64);
    const grant = {
        handle: { id: { id: "e2e-missing-2page" }, kind: "fileWorkspace" } as const,
        displayName: "Missing photo.pgn",
        availability: "available" as const,
    };
    const pgn = `[ScoresheetPhotos "${idMissing},${idOk}"]\n[White "Alice"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 1-0\n`;

    await mockScenario({
        commands: {
            issue_pgn_workspace: { result: grant },
            count_pgn_games: { result: 1 },
            file_revision: { result: "rev-missing-1" },
            read_game: {
                result: { pgn, stamp: "c".repeat(64), revision: "rev-missing-1", present: true },
            },
            lex_pgn: {
                result: [
                    {
                        type: "Header",
                        value: { tag: "ScoresheetPhotos", value: `${idMissing},${idOk}` },
                    },
                    ...stubScoresheetPgnTokens,
                ],
            },
            scoresheet_read_photos: {
                result: [{ status: "missing" }, { status: "ok", dataUrl: PHOTO_DATA_URL }],
            },
        },
    });
    await page.goto("/");

    await page.getByRole("button", { name: "Application menu", exact: true }).click();
    await page.getByRole("menuitem", { name: "Open File" }).click();

    const photoTab = page.getByRole("tab", { name: "Photo", exact: true });
    await expect(photoTab).toBeVisible();
    await photoTab.click();

    const emptyBox = page.locator("[data-scoresheet-no-photo]");
    const pageOverlay = page.locator("[data-scoresheet-page-overlay]");
    await expect(emptyBox).toBeVisible();
    await expect(pageOverlay).toBeVisible();

    const geometry = await page.evaluate(() => {
        const box = document.querySelector<HTMLElement>("[data-scoresheet-no-photo]")!;
        const pager = document.querySelector<HTMLElement>("[data-scoresheet-page-overlay]")!;
        const boxRect = box.getBoundingClientRect();
        const pagerRect = pager.getBoundingClientRect();
        return {
            position: getComputedStyle(box).position,
            insideVertically: pagerRect.top >= boxRect.top && pagerRect.bottom <= boxRect.bottom,
            insideHorizontally: pagerRect.left >= boxRect.left && pagerRect.right <= boxRect.right,
        };
    });
    expect(geometry).toEqual({
        position: "relative",
        insideVertically: true,
        insideHorizontally: true,
    });
});

test("selecting a move turns to its photo page and marks its cell in fit and full-size mode", async ({
    page,
    mockScenario,
}) => {
    // Move 1 on the first photo, moves 2–21 on the second, lower right so full size has to scroll.
    const layout = [
        {
            page: 0,
            firstMove: 1,
            rows: 1,
            topLeft: [100, 100] as [number, number],
            topRight: [500, 100] as [number, number],
            bottomLeft: [100, 300] as [number, number],
            bottomRight: [500, 300] as [number, number],
        },
        {
            page: 1,
            firstMove: 2,
            rows: 20,
            topLeft: [500, 600] as [number, number],
            topRight: [900, 600] as [number, number],
            bottomLeft: [500, 980] as [number, number],
            bottomRight: [900, 980] as [number, number],
        },
    ];
    await mockScenario({
        commands: {
            ...scoresheetPhotoCommands(),
            scoresheet_read: { result: { ...stubScoresheetGame, layout } },
        },
    });
    await page.goto("/");

    // Two large portrait photos with the printed blocks drawn on them.
    await page.evaluate((blocks) => {
        const internals = (
            window as unknown as {
                __TAURI_INTERNALS__: {
                    invoke: (cmd: string, args?: unknown) => Promise<unknown>;
                };
            }
        ).__TAURI_INTERNALS__;
        const origInvoke = internals.invoke.bind(internals);
        const makeSheet = (pageIndex: number) => {
            const canvas = document.createElement("canvas");
            // Different sizes per page, so a size read before the next photo loads would misplace it.
            canvas.width = pageIndex === 0 ? 1200 : 1500;
            canvas.height = pageIndex === 0 ? 1600 : 1900;
            const ctx = canvas.getContext("2d")!;
            ctx.fillStyle = "#f5f0e6";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.strokeStyle = "#555555";
            ctx.lineWidth = 3;
            for (const block of blocks.filter((b) => b.page === pageIndex)) {
                const x = (block.topLeft[0] / 1000) * canvas.width;
                const y = (block.topLeft[1] / 1000) * canvas.height;
                const w = ((block.topRight[0] - block.topLeft[0]) / 1000) * canvas.width;
                const h = ((block.bottomLeft[1] - block.topLeft[1]) / 1000) * canvas.height;
                ctx.strokeRect(x, y, w, h);
                ctx.beginPath();
                ctx.moveTo(x + w / 2, y);
                ctx.lineTo(x + w / 2, y + h);
                for (let row = 1; row < block.rows; row += 1) {
                    ctx.moveTo(x, y + (h * row) / block.rows);
                    ctx.lineTo(x + w, y + (h * row) / block.rows);
                }
                ctx.stroke();
            }
            return canvas.toDataURL("image/jpeg", 0.6);
        };
        const sheets = [makeSheet(0), makeSheet(1)];
        internals.invoke = async (cmd: string, args?: unknown) => {
            if (cmd === "scoresheet_pick_photos") {
                return {
                    photos: sheets.map((dataUrl) => ({ dataUrl })),
                    skipped: 0,
                    failed: 0,
                };
            }
            return origInvoke(cmd, args);
        };
    }, layout);

    await importFromPhoto(page, { expectedPhotoCount: 2 });

    const notation = page.locator("[data-notation-rows]").first();
    const viewport = page.locator("[data-scoresheet-photo-size]");
    const pageLabel = page.locator("[data-scoresheet-page]");
    const marker = page.locator("[data-scoresheet-cell-marker] polygon");

    /** Marker bounds as fractions of the drawn image, and whether it lies inside the viewport. */
    const markerGeometry = () =>
        page.evaluate(() => {
            const image = document.querySelector<HTMLImageElement>(
                "[data-scoresheet-photo-size] img",
            )!;
            const polygon = document.querySelector("[data-scoresheet-cell-marker] polygon")!;
            const vp = document.querySelector<HTMLElement>("[data-scoresheet-photo-size]")!;
            const img = image.getBoundingClientRect();
            const box = polygon.getBoundingClientRect();
            const view = vp.getBoundingClientRect();
            const round = (value: number) => Math.round(value * 1000) / 1000;
            return {
                left: round((box.left - img.left) / img.width),
                right: round((box.right - img.left) / img.width),
                top: round((box.top - img.top) / img.height),
                bottom: round((box.bottom - img.top) / img.height),
                inView:
                    box.left >= view.left &&
                    box.right <= view.left + vp.clientWidth &&
                    box.top >= view.top &&
                    box.bottom <= view.top + vp.clientHeight,
            };
        });
    const expectNear = (actual: number, expected: number) =>
        expect(Math.abs(actual - expected)).toBeLessThan(0.012);

    // Fit mode, move 1 White: first photo, the left half of the only row, widened by the margin.
    await notation.getByRole("button", { name: "e4", exact: true }).click();
    await expect(pageLabel).toHaveText("Page 1 of 2");
    await expect(marker).toBeVisible();
    let geometry = await markerGeometry();
    expectNear(geometry.left, 0.088);
    expectNear(geometry.right, 0.312);
    expectNear(geometry.top, 0.06);
    expectNear(geometry.bottom, 0.34);
    expect(geometry.inView).toBe(true);
    await waitForTransitionsSettled(page);
    await expect(page.locator("[data-scoresheet-photo-size]")).toHaveScreenshot(
        "import-photo-cell-marker-fit.png",
    );

    // Move 2 White lives on the second photo: the page turns with the selection.
    await notation.getByRole("button", { name: /f3$/ }).click();
    await expect(pageLabel).toHaveText("Page 2 of 2");
    geometry = await markerGeometry();
    expectNear(geometry.left, 0.488);
    expectNear(geometry.right, 0.712);
    expectNear(geometry.top, 0.5962);
    expectNear(geometry.bottom, 0.6228);

    // Full size: the marker stays on the same image region and is scrolled into view.
    await page.getByRole("button", { name: "Full size", exact: true }).click();
    await expect(viewport).toHaveAttribute("data-scoresheet-photo-size", "full");
    await expect
        .poll(async () =>
            viewport.evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollTop > 0),
        )
        .toBe(true);
    geometry = await markerGeometry();
    expectNear(geometry.left, 0.488);
    expectNear(geometry.top, 0.5962);
    expect(geometry.inView).toBe(true);

    // Scrolled away, the next selection brings its cell back into view.
    await viewport.evaluate((el) => {
        el.scrollTop = 0;
        el.scrollLeft = 0;
    });
    await notation.getByRole("button", { name: /c6$/ }).click();
    await expect.poll(async () => (await markerGeometry()).inView).toBe(true);
    geometry = await markerGeometry();
    expectNear(geometry.left, 0.688);
    expectNear(geometry.right, 0.912);

    // Turning to the other page and back, scrolled away, brings the same cell into view again once
    // its photo has loaded.
    await page.getByRole("button", { name: "Previous page", exact: true }).click();
    await expect(pageLabel).toHaveText("Page 1 of 2");
    await expect(marker).toHaveCount(0);
    await viewport.evaluate((el) => {
        el.scrollTop = 0;
        el.scrollLeft = 0;
    });
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(pageLabel).toHaveText("Page 2 of 2");
    await expect.poll(async () => (await markerGeometry()).inView).toBe(true);
});

test("a misread move is fixed in the stop notice and reading continues with the sheet", async ({
    page,
    mockScenario,
}) => {
    // Reading stopped at 2... "Nc5"; the sheet goes on with 3. Bb5 a6 4. Ba4.
    const readMoves = stubScoresheetGame.moves.slice(0, 3);
    const tokens = stubScoresheetPgnTokens
        .filter((token) => !(token.type === "San" && token.value === "Nc6"))
        .map((token) =>
            token.type === "Outcome" ? { type: "Outcome" as const, value: "*" } : token,
        );
    await mockScenario({
        commands: {
            ...scoresheetPhotoCommands(),
            scoresheet_read: {
                result: {
                    ...stubScoresheetGame,
                    moves: readMoves,
                    stopped: { ply: 3, tokens: ["Nc5", "Bb5", "a6", "Ba4"] },
                },
            },
            lex_pgn: { result: tokens },
        },
    });
    await page.goto("/");
    await importFromPhoto(page);

    const notice = page.locator("[data-scoresheet-stop-notice]");
    await expect(notice).toContainText("Reading stopped at move 2 (Black)");
    await expect(notice.locator("[data-scoresheet-correction]")).toHaveCount(6);
    await expect(notice.locator('[data-scoresheet-correction="Nc6"]')).toBeVisible();
    await notice.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await expect(notice).toHaveScreenshot("import-photo-stop-fix.png");

    // Typing narrows the moves; the one left is played with the rest of the sheet.
    const input = notice.getByRole("textbox", { name: "Type the move", exact: true });
    await input.fill("Nc");
    await expect(notice.locator("[data-scoresheet-correction]")).toHaveCount(1);
    await input.press("Enter");
    // The notice disappears only once every sheet move is on the board (2... Nc6 to 4. Ba4).
    await expect(page.locator("[data-scoresheet-stop-notice]")).toHaveCount(0);
    await expect(page.locator("[data-scoresheet-continue]")).toHaveCount(0);
});

test("the Photo panel completes a misread player from the FIDE list", async ({
    page,
    mockScenario,
}) => {
    // The sheet's White name is misread and long, and no White Elo was written.
    const misread = "Carlsn, Magnus Oeyvind (Toensberg Sjakklubb)";
    const tokens = stubScoresheetPgnTokens
        .filter((token) => !(token.type === "Header" && token.value.tag === "WhiteElo"))
        .map((token) =>
            token.type === "Header" && token.value.tag === "White"
                ? { type: "Header" as const, value: { tag: "White", value: misread } }
                : token,
        );
    const { whiteElo: _whiteElo, ...readHeaders } = stubScoresheetGame.headers;
    const candidate = {
        id: 1503014,
        name: "Carlsen, Magnus",
        federation: "NOR",
        year: 1990,
        title: "GM",
        standard: 2840,
        rapid: 2820,
        blitz: 2880,
    };
    await mockScenario({
        commands: {
            ...scoresheetPhotoCommands(),
            scoresheet_read: {
                result: { ...stubScoresheetGame, headers: { ...readHeaders, white: misread } },
            },
            lex_pgn: { result: tokens },
            // In request order: the search for the misread name, the corrected search, the chosen
            // player's rating history (Lichess packs YYYYMM followed by the 4-digit rating).
            get_public_lichess_json: {
                results: [
                    JSON.stringify([]),
                    JSON.stringify([candidate]),
                    JSON.stringify({
                        standard: [2026052833, 2026092847, 2026122851],
                        rapid: [],
                        blitz: [],
                    }),
                ],
            },
        },
    });
    await page.goto("/");
    await importFromPhoto(page);

    const players = page.locator("[data-scoresheet-players]");
    const whiteRow = players.locator('[data-scoresheet-player="white"]');
    await expect(whiteRow).toContainText(misread);
    // The long name wraps inside the panel instead of widening it.
    const fits = await players.evaluate((block) => {
        const panel = block.parentElement!;
        return [block, panel, ...block.querySelectorAll("[data-scoresheet-player]")].every(
            (el) => el.scrollWidth <= el.clientWidth,
        );
    });
    expect(fits).toBe(true);
    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await expect(players).toHaveScreenshot("import-photo-players.png");

    await page.getByRole("button", { name: "Find in FIDE list: White", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Player not found");
    const search = dialog.getByRole("textbox", { name: "Name to search", exact: true });
    await expect(search).toHaveValue(misread);
    await search.fill("Carlsen");
    await search.press("Enter");
    await expect(dialog.locator("[data-rating-candidate]")).toHaveCount(1);
    await waitForTransitionsSettled(page);
    await expect(dialog).toHaveScreenshot("import-photo-fide-choice.png");

    await dialog.getByRole("button", { name: "Use for this game", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    // The FIDE spelling and the rating of the game's month (November 2026: the September list).
    await expect(whiteRow).toContainText("Carlsen, Magnus 2847");
    // Black's rating read from the sheet stays.
    await expect(players.locator('[data-scoresheet-player="black"]')).toContainText("Bob 1790");
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "White", exact: true })).toHaveValue(
        "Carlsen, Magnus",
    );
    await expect(page.getByRole("textbox", { name: "White Elo", exact: true })).toHaveValue("2847");
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});
