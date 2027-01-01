import {
    activeWorkspaceTab,
    dragBoard,
    assertNothingClipped,
    chooseColorScheme,
    contrastRatio,
    drawMark,
    playBoardMove,
    preserveStorageForReload,
    puzzleDatabaseCommands,
    expect,
    expectColorScheme,
    expectNotificationSettled,
    gameOpeningFixture,
    test,
    type MockScenario,
    goToBoards,
    goToSettings,
    goToAccounts,
    goToEngines,
    goToLibrary,
    closeSelectedWorkspaceTab,
    openWorkspaceTabActions,
    paintedText,
    splitTextWords,
    waitForTransitionsSettled,
} from "./fixtures";
import {
    decodeCompressedOrJson,
    deserializeStorageValue,
    serializeStorageValue,
} from "../src/state/store/debouncedStorage";
import type { AccountImportRequest } from "../src/bindings/generated";
import type { TreeState } from "../src/utils/treeReducer";
import type { Locator, Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import bundledEngineCatalog from "../src/catalogs/engines.json" with { type: "json" };
import english from "../src/translation/en-US.json" with { type: "json" };
import polish from "../src/translation/pl-PL.json" with { type: "json" };
import french from "../src/translation/fr-FR.json" with { type: "json" };
import german from "../src/translation/de-DE.json" with { type: "json" };

test("settings directories hydrate and retain selected workspace names", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
    capture,
}) => {
    const workspaces = [
        { noun: "database", kind: "databaseRoot", current: "MyChessDBs", selected: "NewDBs" },
        { noun: "engine", kind: "engineRoot", current: "MyChessEngines", selected: "NewEngines" },
        { noun: "puzzle", kind: "puzzleRoot", current: "MyChessPuzzles", selected: "NewPuzzles" },
    ];
    const commands: NonNullable<MockScenario["commands"]> = {};
    for (const { noun, kind, current, selected } of workspaces) {
        const root = { id: { id: `${noun}-root` }, kind };
        commands[`get_${noun}_folder_status`] = {
            outcomes: [{ result: { displayName: current, isDefault: false } }],
            result: { displayName: selected, isDefault: false },
        };
        commands[`issue_${noun}_workspace`] = {
            result: { status: "activated", descriptor: { root, displayName: selected } },
        };
    }
    await mockScenario({ commands });
    await page.goto("/settings");
    await page.getByRole("tab", { name: "Files & folders", exact: true }).click();
    const picker = (directory: string) =>
        page.getByRole("button", { name: `Select directory ${directory}`, exact: true });
    for (const { current, selected } of workspaces) {
        await expect(picker(current)).toBeVisible();
        await picker(current).click();
        await expect(picker(selected)).toBeVisible();
    }
    await page.getByRole("tab", { name: "Board", exact: true }).click();
    await page.getByRole("tab", { name: "Files & folders", exact: true }).click();
    for (const { selected } of workspaces) {
        await expect(picker(selected)).toBeVisible();
    }
    await assertAccessible();
    await assertNoHorizontalOverflow();
    await capture("settings-workspace-directories");
});

test("settings directories show in folder opens each native workspace", async ({
    page,
    mockScenario,
}) => {
    const handle = { id: { id: "pgn-workspace" }, kind: "fileWorkspace" };
    await page.addInitScript((workspace) => {
        localStorage.setItem("file-workspace", JSON.stringify(workspace));
    }, handle);
    await mockScenario({
        commands: {
            get_file_folder_status: { result: { displayName: "MyPGN", isDefault: false } },
            get_database_folder_status: { result: { displayName: "MyChessDBs", isDefault: false } },
            get_engine_folder_status: {
                result: { displayName: "MyChessEngines", isDefault: false },
            },
            get_puzzle_folder_status: {
                result: { displayName: "MyChessPuzzles", isDefault: false },
            },
        },
    });
    await page.goto("/settings");
    await page.getByRole("tab", { name: "Files & folders", exact: true }).click();
    const show = page.getByRole("button", { name: "Show in folder", exact: true });
    await expect(show).toHaveCount(4);
    for (let index = 0; index < 4; index += 1) {
        await show.nth(index).click();
    }
    const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(invocations.filter(({ command }) => command === "open_file_workspace")).toEqual([
        { command: "open_file_workspace", args: { workspace: handle } },
    ]);
    expect(invocations.some(({ command }) => command === "open_database_workspace")).toBe(true);
    expect(invocations.some(({ command }) => command === "open_engine_workspace")).toBe(true);
    expect(invocations.some(({ command }) => command === "open_puzzle_workspace")).toBe(true);
});

async function assertCatalogActionReachable(action: Locator, cancel: Locator) {
    await action.scrollIntoViewIfNeeded();
    await expect(action).toBeDisabled();
    await expect(cancel).toBeVisible();
    await expect(cancel).toBeEnabled();
    await expect(action.locator(".mantine-Button-label")).not.toHaveCSS(
        "text-overflow",
        "ellipsis",
    );
    await expect(action.locator(".mantine-Button-label > span")).not.toHaveCSS(
        "text-overflow",
        "ellipsis",
    );
    // The label's ancestors include the button. Its decorative absolute progress fill
    // deliberately extends past the label, so it is not part of the text reachability check.
    await assertNothingClipped(action.locator(".mantine-Button-label > span"), {
        mode: "reachable",
    });
    await assertNothingClipped(cancel, { mode: "reachable" });
    const actionBox = await action.boundingBox();
    const cancelBox = await cancel.boundingBox();
    expect(actionBox).not.toBeNull();
    expect(cancelBox).not.toBeNull();
    expect(cancelBox!.x).toBeGreaterThanOrEqual(actionBox!.x + actionBox!.width);
    expect(cancelBox!.y).toBeGreaterThanOrEqual(actionBox!.y - 1);
    expect(cancelBox!.y + cancelBox!.height).toBeLessThanOrEqual(
        actionBox!.y + actionBox!.height + 1,
    );
    const cancelSize = await cancel.evaluate(
        () => parseFloat(getComputedStyle(document.documentElement).fontSize) * 2.125,
    );
    expect(Math.abs(cancelBox!.width - cancelSize)).toBeLessThanOrEqual(1);
    expect(Math.abs(cancelBox!.height - cancelSize)).toBeLessThanOrEqual(1);
}

for (const kind of ["add", "upgrade"] as const) {
    for (const corner of [
        { locale: "en-US", width: 1440, scale: 100, copy: english.translation },
        { locale: "pl-PL", width: 320, scale: 200, copy: polish.translation },
        { locale: "fr-FR", width: 320, scale: 200, copy: french.translation },
    ]) {
        for (const phase of ["Downloading", "Extracting"] as const) {
            test(`catalog active label: ${kind} ${corner.locale} ${phase}`, async ({
                page,
                mockScenario,
                capture,
                assertNoHorizontalOverflow,
            }) => {
                await page.setViewportSize({ width: corner.width, height: 900 });
                await page.addInitScript(
                    ({ locale, scale, engines }) => {
                        localStorage.setItem("i18nextLng", locale);
                        localStorage.setItem("font-size", String(scale));
                        localStorage.setItem("engines", engines);
                    },
                    {
                        locale: corner.locale,
                        scale: corner.scale,
                        engines: serializeStorageValue(
                            kind === "upgrade"
                                ? [
                                      {
                                          type: "local",
                                          id: "catalog-label-target",
                                          legacyAssessment: null,
                                          name: "Original Engine",
                                          version: "1",
                                          handle: { id: { id: "original-binary" }, kind: "engine" },
                                          filename: "old",
                                          settings: [],
                                      },
                                  ]
                                : [],
                        ),
                    },
                );
                await mockScenario({
                    commands: {
                        is_bmi2_compatible: { result: false },
                        verify_signed_bytes: { result: null },
                        get_progress: { result: null },
                        file_exists: { result: true },
                    },
                });
                await page.goto(kind === "upgrade" ? "/engines?selected=0" : "/engines");
                const title =
                    corner.copy[kind === "add" ? "Engines.Add.Title" : "Engines.Upgrade.Title"];
                await page
                    .getByRole("button", {
                        name: kind === "add" ? corner.copy["Common.AddNew"] : title,
                        exact: true,
                    })
                    .click();
                const dialog = page.getByRole("dialog", { name: title, exact: true });
                await expect(
                    dialog
                        .getByRole("button", { name: corner.copy["Common.Install"], exact: true })
                        .first(),
                ).toBeVisible();
                await expect
                    .poll(() =>
                        page.evaluate(() =>
                            window.__E2E_TAURI__
                                .invocations()
                                .some(({ command }) => command === "get_progress"),
                        ),
                    )
                    .toBe(true);
                await page.evaluate(
                    (progress) => {
                        const call = window.__E2E_TAURI__
                            .invocations()
                            .find(({ command }) => command === "get_progress")!;
                        const { id } = call.args as { id: string };
                        window.__E2E_TAURI__.emit("progress-event", {
                            id,
                            generation: "7",
                            state: "running",
                            progress,
                            finished: false,
                            cleared: false,
                        });
                    },
                    phase === "Downloading" ? 37 : 100,
                );
                const label = corner.copy[`Common.${phase}`];
                const name = `${label} ${phase === "Downloading" ? 37 : 100}%`;
                const action = dialog.getByRole("button", { name, exact: true });
                await expect(action).toHaveAccessibleName(name);
                const card = dialog.locator(".mantine-Paper-root").filter({
                    has: page.getByRole("button", { name, exact: true }),
                });
                const portrait = card.locator("img");
                await expect(portrait).toBeVisible();
                const geometry = await portrait.evaluate(
                    (image, expectedRem) => {
                        const box = image.parentElement!;
                        const text = box.nextElementSibling!;
                        return {
                            width: box.getBoundingClientRect().width,
                            expectedWidth:
                                expectedRem *
                                parseFloat(getComputedStyle(document.documentElement).fontSize),
                            portraitRight: box.getBoundingClientRect().right,
                            portraitBottom: box.getBoundingClientRect().bottom,
                            textLeft: text.getBoundingClientRect().left,
                            textTop: text.getBoundingClientRect().top,
                        };
                    },
                    kind === "add" ? 3.25 : 4,
                );
                expect
                    .soft(
                        Math.abs(geometry.width - geometry.expectedWidth),
                        `portrait border box ${geometry.width}px, expected ${geometry.expectedWidth}px`,
                    )
                    .toBeLessThanOrEqual(1);
                if (corner.width === 1440)
                    expect(geometry.textLeft).toBeGreaterThanOrEqual(geometry.portraitRight - 1);
                if (corner.width === 320 && kind === "upgrade")
                    expect
                        .soft(geometry.textTop, "narrow upgrade text stacks below the portrait")
                        .toBeGreaterThanOrEqual(geometry.portraitBottom - 1);
                await assertCatalogActionReachable(
                    action,
                    card.getByRole("button", { name: corner.copy["Common.Cancel"], exact: true }),
                );
                await assertNoHorizontalOverflow();
                await capture(`catalog-active-${kind}-${corner.locale}-${phase}`);
            });
        }
    }
}

for (const layout of ["desktop", "narrow"] as const) {
    test(`accounts-puzzles-engines: saved catalog portraits survive reload ${layout}`, async ({
        page,
        mockScenario,
        capture,
        assertNoHorizontalOverflow,
    }) => {
        // Resolve the actual bundled URL, even for a build unlike the mocked host's platform.
        const catalogEngine = bundledEngineCatalog.find(
            (entry) => entry.os === "windows" && entry.bmi2 && entry.image,
        )!;
        const savedEngine = {
            type: "local",
            id: "saved-catalog-engine",
            legacyAssessment: null,
            name: "Saved catalog engine",
            version: catalogEngine.version,
            filename: "saved-engine",
            handle: { id: { id: "saved-catalog-binary" }, kind: "engine" },
            downloadLink: catalogEngine.downloadLink,
            settings: [],
        };
        if (layout === "narrow") await page.setViewportSize({ width: 320, height: 900 });
        await page.addInitScript(
            (engines) => {
                if (localStorage.getItem("engines") === null)
                    localStorage.setItem("engines", engines);
                localStorage.setItem("font-size", "100");
                localStorage.setItem("i18nextLng", "en-US");
            },
            serializeStorageValue([savedEngine]),
        );
        await mockScenario({
            commands: {
                file_exists: { result: true },
                verify_signed_bytes: { result: null },
            },
        });
        await page.goto("/engines?selected=0");
        const card = page
            .getByRole("button", { pressed: true })
            .filter({ hasText: savedEngine.name });
        const editor = page.getByRole("button", { name: "Select image", exact: true });
        const assertPortraits = async (surfaces = [card, editor]) => {
            for (const surface of surfaces) {
                const image = surface.getByRole("img", { name: savedEngine.name, exact: true });
                await expect(image).toHaveAttribute("src", catalogEngine.image);
                await expect(image).toBeVisible();
                await expect
                    .poll(() =>
                        image.evaluate(
                            (node: HTMLImageElement) => node.complete && node.naturalWidth > 0,
                        ),
                    )
                    .toBe(true);
            }
        };
        await assertPortraits();
        await assertNoHorizontalOverflow();
        await capture(`saved-catalog-portraits-${layout}`);
        const saved = await page.evaluate(() => localStorage.getItem("engines"));
        await preserveStorageForReload(page);
        await assertPortraits();
        expect(await page.evaluate(() => localStorage.getItem("engines"))).toBe(saved);
        await assertNoHorizontalOverflow();
        if (layout === "narrow") await editor.scrollIntoViewIfNeeded();
        await capture(`saved-catalog-portraits-reloaded-${layout}`);
        await goToBoards(page);
        await page.getByRole("button", { name: /^Analysis Board$/ }).click();
        await page.getByRole("tab", { name: "Analysis", exact: true }).click();
        const selectEngines = page.getByRole("button", { name: "Select engines", exact: true });
        await selectEngines.click();
        const picker = page.locator(".mantine-Popover-dropdown");
        await expect(picker).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(picker).toBeHidden();
        // The popover returns focus to its trigger; after a pointer open the board takes it.
        await expect(page.getByRole("group", { name: /^Chessboard, / })).toBeFocused();
        await selectEngines.click();
        await expect(picker).toBeVisible();
        await expect
            .poll(() => picker.evaluate((panel) => panel.contains(document.activeElement)))
            .toBe(true);
        await assertPortraits([picker]);
        await expect(picker.getByRole("checkbox")).not.toBeChecked();
        expect(await page.evaluate(() => localStorage.getItem("engines"))).toBe(saved);
        await capture(`saved-catalog-portraits-analysis-picker-${layout}`);
    });
}

const rootPermissionError = {
    tag: "backend-error" as const,
    category: "permission" as const,
    message: "I/O failure",
    rootFailure: "permission" as const,
};
const rootPermissionCommands = {
    verify_signed_bytes: { result: null },
    is_bmi2_compatible: { result: false },
    get_progress: { result: null },
    prepare_download: { result: "permission-ticket" },
    get_engine_workspace: {
        result: {
            root: { id: { id: "selected-engine-root" }, kind: "engineRoot" },
            displayName: "Engines",
        },
    },
    get_engine_config: { result: { name: "Stockfish 18", options: [] } },
};

for (const layout of ["desktop", "320-200"] as const) {
    for (const surface of ["puzzle", "add", "upgrade"] as const) {
        test(`root permission guidance: ${surface} ${layout}`, async ({
            page,
            mockScenario,
            assertNoHorizontalOverflow,
        }) => {
            if (layout === "320-200") await page.setViewportSize({ width: 320, height: 900 });
            await page.addInitScript(
                ({ layout, engines }) => {
                    localStorage.setItem("font-size", layout === "desktop" ? "100" : "200");
                    localStorage.setItem("i18nextLng", "en-US");
                    localStorage.setItem("engines", engines);
                },
                {
                    layout,
                    engines: serializeStorageValue(
                        surface === "upgrade"
                            ? [
                                  {
                                      type: "local",
                                      id: "prior-engine",
                                      legacyAssessment: null,
                                      name: "Stockfish 18",
                                      version: "18",
                                      filename: "old-stockfish",
                                      handle: { id: { id: "prior-binary" }, kind: "engine" },
                                      settings: [],
                                  },
                              ]
                            : [],
                    ),
                },
            );
            const boundary =
                surface === "puzzle" ? "list_puzzle_databases" : "install_engine_workflow";
            await mockScenario({
                commands: {
                    ...rootPermissionCommands,
                    [boundary]: { error: rootPermissionError },
                },
            });
            await page.goto(
                surface === "puzzle"
                    ? "/"
                    : surface === "upgrade"
                      ? "/engines?selected=0"
                      : "/engines",
            );
            const saved = await page.evaluate(() => localStorage.getItem("engines"));
            if (surface === "puzzle")
                await page.getByRole("button", { name: "Puzzles", exact: true }).click();
            else {
                await page
                    .getByRole("button", {
                        name: surface === "add" ? "Add New" : "Change engine program",
                        exact: true,
                    })
                    .click();
                const dialog = page.getByRole("dialog", {
                    name: surface === "add" ? "Add Engine" : "Change engine program",
                    exact: true,
                });
                await dialog.getByRole("button", { name: "Install", exact: true }).first().click();
            }
            // Escape dismisses the dialog over the toast, only once the action reached native code.
            await expect
                .poll(async () =>
                    (await page.evaluate(() => window.__E2E_TAURI__.invocations())).some(
                        ({ command }) => command === boundary,
                    ),
                )
                .toBe(true);
            await page.mouse.move(0, 0);
            await page.keyboard.press("Escape");
            const notification = page.locator(".mantine-Notification-root");
            const guidance = notification.locator(".mantine-Notification-description");
            await expect(guidance).toHaveText(
                `ChessRiddle Studio is not allowed to read this ${surface === "puzzle" ? "puzzle" : "engine"} folder. Choose another in Settings.`,
            );
            await expectNotificationSettled(notification);
            expect(await page.evaluate(() => localStorage.getItem("engines"))).toBe(saved);
            await assertNoHorizontalOverflow();
            await assertNothingClipped(notification, { mode: "reachable" });
            await expect(guidance).toBeInViewport({ ratio: 1 });
            await expectNotificationTextReachable(
                notification,
                "all",
                surface === "puzzle" ? "puzzle" : "engine",
            );
            await expect(notification).toHaveScreenshot(
                `root-permission-${surface}-${layout}.png`,
                {
                    stylePath: fileURLToPath(
                        new URL("./notification-screenshot.css", import.meta.url),
                    ),
                },
            );
        });
    }
}

async function showPermissionNotifications(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    count: number,
) {
    const clockStart = new Date("2026-10-22T12:00:00Z");
    await page.clock.install({ time: clockStart });
    await page.addInitScript((engines) => {
        localStorage.setItem("font-size", "200");
        localStorage.setItem("i18nextLng", "en-US");
        localStorage.setItem("engines", engines);
    }, serializeStorageValue([]));
    await mockScenario({
        commands: {
            ...rootPermissionCommands,
            install_engine_workflow: { error: rootPermissionError },
        },
    });
    await page.goto("/engines");
    await page.getByRole("button", { name: "Add New", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add Engine", exact: true });
    await expect(
        dialog.getByRole("button", { name: "Install", exact: true }).first(),
    ).toBeVisible();
    // Let startup and the catalog finish before pausing notification expiry timers. The target is a
    // fixed minute after install: a target read from the running clock can already have passed by
    // the time pauseAt arrives on a stalled runner ("Cannot fast-forward to the past").
    await page.clock.pauseAt(clockStart.getTime() + 60_000);
    for (let index = 0; index < count; index++) {
        await dialog.getByRole("button", { name: "Install", exact: true }).first().click();
        // Advance the paused application clock through transition timers, retaining production
        // expiry settings. Geometry still waits on the actual final CSS transform below.
        await page.clock.runFor(400);
        await expect(page.locator(".mantine-Notification-root")).toHaveCount(index + 1);
        await expectNotificationSettled(page.locator(".mantine-Notification-root").nth(index));
    }
    await page.keyboard.press("Escape");
    await page.clock.runFor(400);
    await expect(dialog).toBeHidden();
}

async function expectResizedNotificationSettled(notification: Locator) {
    await expectNotificationSettled(notification);
    const height = await notification.evaluate(
        (node) => getComputedStyle(node.closest(".mantine-Notifications-root")!).maxHeight,
    );
    // Resizing also animates max-height. Wait for the actual CSS viewport bound before measuring.
    await expect(notification).toHaveCSS("max-height", height);
}

async function expectNotificationTextReachable(
    notification: Locator,
    edge: "start" | "end" | "all",
    folder: "engine" | "puzzle" = "engine",
) {
    const geometry = await notification.evaluate((node, edge) => {
        const description = node.querySelector(".mantine-Notification-description")!;
        const range = document.createRange();
        range.selectNodeContents(description);
        const lines = [...range.getClientRects()].map((line) => ({
            x: line.x,
            y: line.y,
            right: line.right,
            bottom: line.bottom,
            width: line.width,
            height: line.height,
        }));
        const line = edge === "start" ? lines[0] : lines.at(-1)!;
        const descriptionBox = description.getBoundingClientRect();
        const style = getComputedStyle(description);
        const contentBox = {
            left:
                descriptionBox.left +
                parseFloat(style.borderLeftWidth) +
                parseFloat(style.paddingLeft),
            top:
                descriptionBox.top +
                parseFloat(style.borderTopWidth) +
                parseFloat(style.paddingTop),
            right:
                descriptionBox.right -
                parseFloat(style.borderRightWidth) -
                parseFloat(style.paddingRight),
            bottom:
                descriptionBox.bottom -
                parseFloat(style.borderBottomWidth) -
                parseFloat(style.paddingBottom),
        };
        const box = node.getBoundingClientRect();
        const container = node.closest(".mantine-Notifications-root")!.getBoundingClientRect();
        const x = line.x + line.width / 2;
        const y = line.y + line.height / 2;
        return {
            edge,
            text: description.textContent,
            lines,
            contentBox,
            line: { x: line.x, y: line.y, right: line.right, bottom: line.bottom },
            clip: {
                left: Math.max(0, box.left, container.left, contentBox.left),
                top: Math.max(0, box.top, container.top, contentBox.top),
                right: Math.min(innerWidth, box.right, container.right, contentBox.right),
                bottom: Math.min(innerHeight, box.bottom, container.bottom, contentBox.bottom),
            },
            x,
            y,
            pointerReaches: node.contains(document.elementFromPoint(x, y)),
            scrollTop: node.scrollTop,
            clientHeight: node.clientHeight,
            scrollHeight: node.scrollHeight,
        };
    }, edge);
    expect(geometry.text).toBe(
        `ChessRiddle Studio is not allowed to read this ${folder} folder. Choose another in Settings.`,
    );
    expect(geometry.lines.length).toBeGreaterThan(0);
    // Range rects measure the complete painted sentence even when Mantine permits ellipsis.
    for (const line of geometry.lines) {
        expect(line.x).toBeGreaterThanOrEqual(geometry.contentBox.left);
        expect(line.right).toBeLessThanOrEqual(geometry.contentBox.right);
    }
    for (const line of edge === "all" ? geometry.lines : [geometry.line]) {
        expect(line.x).toBeGreaterThanOrEqual(geometry.clip.left);
        expect(line.y).toBeGreaterThanOrEqual(geometry.clip.top);
        expect(line.right).toBeLessThanOrEqual(geometry.clip.right);
        expect(line.bottom).toBeLessThanOrEqual(geometry.clip.bottom);
    }
    expect(geometry.pointerReaches).toBe(true);
    console.log("ROOT_PERMISSION_REACHABILITY", JSON.stringify(geometry));
    return geometry;
}

async function dismissPermissionNotification(page: Page, notification: Locator, remaining: number) {
    const close = notification.locator(".mantine-Notification-closeButton");
    await expect(close).toBeInViewport({ ratio: 1 });
    const geometry = await close.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return {
            x: box.x,
            y: box.y,
            right: box.right,
            bottom: box.bottom,
            viewport: { width: innerWidth, height: innerHeight },
            pointerReaches: node.contains(
                document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
            ),
        };
    });
    expect(geometry.pointerReaches).toBe(true);
    console.log("ROOT_PERMISSION_DISMISS", JSON.stringify({ ...geometry, remaining }));
    await close.click();
    await page.clock.runFor(400);
    await expect(page.locator(".mantine-Notification-root")).toHaveCount(remaining);
}

test("root permission guidance: oversized notification remains reachable", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await showPermissionNotifications(page, mockScenario, 1);
    await page.setViewportSize({ width: 320, height: 260 });
    const notification = page.locator(".mantine-Notification-root");
    await expectResizedNotificationSettled(notification);
    const box = await notification.evaluate((node) => ({
        scrollHeight: node.scrollHeight,
        height: node.clientHeight,
        viewport: innerHeight,
    }));
    expect(box.scrollHeight).toBeGreaterThan(box.viewport);
    expect(box.height).toBeLessThan(box.viewport);
    await assertNothingClipped(notification, { mode: "reachable" });
    await assertNoHorizontalOverflow();
    const start = await expectNotificationTextReachable(notification, "start");
    await page.mouse.move(start.x, start.y);
    await page.mouse.click(start.x, start.y);
    await page.mouse.wheel(0, 10000);
    await expect.poll(() => notification.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await expect
        .poll(async () =>
            notification.evaluate(
                (node) => node.scrollTop + node.clientHeight >= node.scrollHeight - 1,
            ),
        )
        .toBe(true);
    const end = await expectNotificationTextReachable(notification, "end");
    await page.mouse.move(end.x, end.y);
    await page.mouse.click(end.x, end.y);
    await page.mouse.wheel(0, -10000);
    await expect.poll(() => notification.evaluate((node) => node.scrollTop)).toBe(0);
    await expectNotificationTextReachable(notification, "start");
    await dismissPermissionNotification(page, notification, 0);
});

test("root permission guidance: oversized stack remains reachable", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await showPermissionNotifications(page, mockScenario, 3);
    await page.setViewportSize({ width: 320, height: 600 });
    const notifications = page.locator(".mantine-Notification-root");
    for (const notification of await notifications.all())
        await expectResizedNotificationSettled(notification);
    const container = page.locator('.mantine-Notifications-root[data-position="bottom-right"]');
    const geometry = await container.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return {
            top: box.top,
            bottom: box.bottom,
            height: node.clientHeight,
            scrollHeight: node.scrollHeight,
            viewport: innerHeight,
        };
    });
    console.log("ROOT_PERMISSION_STACK", JSON.stringify(geometry));
    expect(geometry.scrollHeight).toBeGreaterThan(geometry.viewport);
    expect(geometry.top).toBeGreaterThanOrEqual(0);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewport);
    await assertNothingClipped(container, { mode: "reachable" });
    await assertNoHorizontalOverflow();
    await expectNotificationTextReachable(notifications.first(), "start");
    await container.hover();
    await page.mouse.wheel(0, 10000);
    await expect
        .poll(() =>
            container.evaluate(
                (node) => node.scrollTop + node.clientHeight >= node.scrollHeight - 1,
            ),
        )
        .toBe(true);
    const end = await expectNotificationTextReachable(notifications.last(), "end");
    console.log(
        "ROOT_PERMISSION_STACK_SCROLL_END",
        await container.evaluate((node) => node.scrollTop),
    );
    await page.mouse.move(end.x, end.y);
    await page.mouse.click(end.x, end.y);
    await page.mouse.wheel(0, -10000);
    await expect.poll(() => container.evaluate((node) => node.scrollTop)).toBe(0);
    for (const remaining of [2, 1, 0]) {
        await expectNotificationTextReachable(notifications.first(), "start");
        await expectNotificationTextReachable(notifications.first(), "end");
        await dismissPermissionNotification(page, notifications.first(), remaining);
    }
});

async function refusePuzzleStorage(page: Page, target: string) {
    await page.evaluate((target) => {
        const original = Storage.prototype.setItem;
        Object.assign(window, {
            __restorePuzzleStorage: () => {
                Storage.prototype.setItem = original;
            },
        });
        Storage.prototype.setItem = function (key, value) {
            if (key === target)
                throw new DOMException("Puzzle storage refused", "QuotaExceededError");
            original.call(this, key, value);
        };
    }, target);
}

async function restorePuzzleStorage(page: Page) {
    await page.evaluate(() =>
        (window as typeof window & { __restorePuzzleStorage: () => void }).__restorePuzzleStorage(),
    );
}

test("accounts-puzzles-engines: default-true check stays disabled after save and reload and refusal restores true", async ({
    page,
    mockScenario,
    capture,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem("font-size", "100");
        if (localStorage.getItem("engines") === null)
            localStorage.setItem(
                "engines",
                JSON.stringify([
                    {
                        type: "local",
                        id: "check-entry",
                        name: "Check engine",
                        version: "18",
                        filename: "stockfish",
                        handle: { id: { id: "check-binary" }, kind: "engine" },
                        settings: [],
                    },
                ]),
            );
    });
    await mockScenario({
        commands: {
            file_exists: { result: true },
            get_engine_config: {
                result: {
                    name: "Check engine",
                    options: [{ type: "check", value: { name: "Ponder", default: true } }],
                },
            },
            reconcile_engine_attachments: { result: null, delay: 700 },
        },
    });
    await page.goto("/engines?selected=0");
    const expert = page.getByRole("button", { name: /^Expert settings/ });
    if ((await expert.getAttribute("aria-expanded")) === "false") await expert.click();
    const ponder = page.getByRole("checkbox", { name: "Think on your time", exact: true });
    await expect(ponder).toBeChecked();
    const bytes = await page.evaluate(() => localStorage.getItem("engines"));
    await ponder.uncheck();
    await expect(ponder).not.toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("engines"))).toBe(bytes);
    await expect(ponder.locator("..").locator("svg")).toHaveCSS("opacity", "0");
    await expect(ponder).not.toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("engines"))).toBe(bytes);
    await capture("engine-check-false-pending");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("engines"))).not.toBe(bytes);
    await expect(ponder).not.toBeChecked();
    await preserveStorageForReload(page);
    if ((await expert.getAttribute("aria-expanded")) === "false") await expert.click();
    await expect(ponder).not.toBeChecked();
    await capture("engine-check-false-rehydrated");
    const falseBytes = await page.evaluate(() => localStorage.getItem("engines"));
    await ponder.check();
    await expect
        .poll(() => page.evaluate(() => localStorage.getItem("engines")))
        .not.toBe(falseBytes);
    await page.evaluate(() => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (key === "engines")
                throw new DOMException("Engine storage refused", "QuotaExceededError");
            original.call(this, key, value);
        };
    });
    const trueBytes = await page.evaluate(() => localStorage.getItem("engines"));
    await ponder.uncheck();
    await expect(ponder).not.toBeChecked();
    await expect(page.getByText(/The engine list could not be saved/).first()).toBeVisible();
    await expect(ponder).toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("engines"))).toBe(trueBytes);
    await capture("engine-check-refused-restores-true");
});

test("accounts-puzzles-engines: current engine configuration failure keeps saved metadata usable", async ({
    page,
    mockScenario,
    capture,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem("font-size", "100");
        localStorage.setItem(
            "engines",
            JSON.stringify([
                {
                    type: "local",
                    id: "config-failure-desktop",
                    name: "Saved engine",
                    version: "18",
                    filename: "stockfish",
                    handle: { id: { id: "config-failure-binary" }, kind: "engine" },
                    settings: [],
                },
            ]),
        );
    });
    await mockScenario({
        commands: {
            file_exists: { result: true },
            get_engine_config: {
                error: {
                    tag: "backend-error",
                    category: "engine-timeout",
                    message: "Engine configuration timed out.",
                },
            },
        },
    });
    await page.goto("/engines?selected=0");
    const failure = page.getByRole("alert");
    await expect(failure).toContainText("Error");
    await expect(failure).toContainText("Engine configuration timed out.");
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
        "Saved engine",
    );
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toBeEditable();
    await failure.scrollIntoViewIfNeeded();
    await capture("engine-config-error-desktop");
    await expect(page).toHaveScreenshot("engine-config-error-desktop.png", { fullPage: true });
});

const summaryLichessDatabase = {
    handle: { id: { id: "summary-lichess" }, kind: "database" },
    filename: "alex_lichess.db3",
    availability: "available",
};
const summaryChessComDatabase = {
    handle: { id: { id: "summary-chesscom" }, kind: "database" },
    filename: "alex_chesscom.db3",
    availability: "available",
};
const summaryDatabaseInfo = {
    status: "ready",
    description: "",
    player_count: 1,
    event_count: 1,
    game_count: 8,
    storage_size: "1024",
    indexed: true,
};
const summaryLichessInfo = {
    ...summaryDatabaseInfo,
    title: "Alex Lichess",
    filename: summaryLichessDatabase.filename,
};
const summaryChessComInfo = {
    ...summaryDatabaseInfo,
    title: "Alex Chess.com",
    filename: summaryChessComDatabase.filename,
};
const summaryStatistics = {
    fide_id: null,
    site_stats_data: [
        {
            site: "Lichess",
            player: "alex",
            daily: [
                {
                    date: "2026.10.04",
                    time_control: "600+0",
                    won: 5,
                    drawn: 2,
                    lost: 1,
                    max_player_elo: 1500,
                    event_classes: [],
                    online: false,
                },
            ],
            colors: [
                {
                    time_control: "600+0",
                    is_player_white: true,
                    won: 5,
                    drawn: 2,
                    lost: 1,
                    rated_won: 5,
                    rated_drawn: 2,
                    rated_lost: 1,
                    opponent_elo_sum: 11_200,
                    event_classes: [],
                    online: false,
                },
            ],
            latest: [
                {
                    time_control: "600+0",
                    date: "2026.10.04",
                    time: null,
                    game_id: 1,
                    player_elo: 1500,
                    event_classes: [],
                    online: false,
                },
            ],
            openings: [],
        },
    ],
};

const homeSummaryPlayerStatisticsFixture = (player: string, won: number) => ({
    fide_id: null,
    site_stats_data: [
        {
            ...summaryStatistics.site_stats_data[0],
            player,
            daily: [{ ...summaryStatistics.site_stats_data[0].daily[0], won, drawn: 0, lost: 0 }],
            colors: [
                {
                    ...summaryStatistics.site_stats_data[0].colors[0],
                    won,
                    drawn: 0,
                    lost: 0,
                    rated_won: won,
                    rated_drawn: 0,
                    rated_lost: 0,
                    opponent_elo_sum: won * 1400,
                    event_classes: [],
                    online: false,
                },
            ],
        },
    ],
});

async function expectHomeSummaryDropdown(
    page: Page,
    assertNoHorizontalOverflow: () => Promise<void>,
) {
    const dropdown = page.locator(
        ".mantine-Select-dropdown:visible, .mantine-Combobox-dropdown:visible",
    );
    await expect(dropdown).toHaveCount(1);
    await expect
        .poll(
            () =>
                dropdown.evaluate((node) => {
                    const box = node.getBoundingClientRect();
                    return (
                        box.left >= 0 &&
                        box.right <= innerWidth &&
                        box.top >= 0 &&
                        box.bottom <= innerHeight
                    );
                }),
            { message: "home summary open dropdown must fit within the viewport" },
        )
        .toBe(true);
    await assertNoHorizontalOverflow();
    console.log("HOME_SUMMARY_DROPDOWN", JSON.stringify(await dropdown.boundingBox()));
}

async function expectHomeSummarySelectedText(input: Locator, value: string) {
    await expect(input).toHaveValue(value);
    await input.blur();
    await expect(input).not.toBeFocused();
    await expect(input).not.toHaveAttribute("aria-expanded", "true");
    await input.scrollIntoViewIfNeeded();
    const geometry = await input.evaluate(async (node: HTMLInputElement) => {
        await document.fonts.ready;
        const style = getComputedStyle(node);
        const measure = document.createElement("span");
        Object.assign(measure.style, {
            position: "fixed",
            visibility: "hidden",
            whiteSpace: "pre",
            font: style.font,
            letterSpacing: style.letterSpacing,
            textTransform: style.textTransform,
        });
        measure.textContent = node.value;
        document.body.append(measure);
        const textWidth = measure.getBoundingClientRect().width;
        measure.remove();
        const content = () => {
            const box = node.getBoundingClientRect();
            let left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
            let right =
                box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
            // Padding normally reserves Mantine's sections. Use their actual bounds too,
            // so a changed adornment cannot silently consume the measured text area.
            for (const section of node.parentElement!.querySelectorAll(".mantine-Input-section")) {
                const bounds = section.getBoundingClientRect();
                if (section.getAttribute("data-position") === "left")
                    left = Math.max(left, bounds.right);
                if (section.getAttribute("data-position") === "right")
                    right = Math.min(right, bounds.left);
            }
            return { left, right, top: box.top, bottom: box.bottom };
        };
        const localScrolls: number[] = [];
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            const overflow = getComputedStyle(parent);
            const box = parent.getBoundingClientRect();
            const field = content();
            if (/(auto|scroll)/.test(overflow.overflowX)) {
                const left = box.left + parent.clientLeft;
                const right = left + parent.clientWidth;
                if (field.left < left) parent.scrollLeft += field.left - left;
                else if (field.left + textWidth > right)
                    parent.scrollLeft += field.left + textWidth - right;
                if (parent.scrollWidth > parent.clientWidth) localScrolls.push(parent.scrollLeft);
            }
        }
        const field = content();
        const clip = { left: 0, right: innerWidth, top: 0, bottom: innerHeight };
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            const overflow = getComputedStyle(parent);
            const box = parent.getBoundingClientRect();
            if (/(auto|scroll|hidden|clip)/.test(overflow.overflowX)) {
                clip.left = Math.max(clip.left, box.left + parent.clientLeft);
                clip.right = Math.min(
                    clip.right,
                    box.left + parent.clientLeft + parent.clientWidth,
                );
            }
            if (/(auto|scroll|hidden|clip)/.test(overflow.overflowY)) {
                clip.top = Math.max(clip.top, box.top + parent.clientTop);
                clip.bottom = Math.min(
                    clip.bottom,
                    box.top + parent.clientTop + parent.clientHeight,
                );
            }
        }
        return {
            textWidth,
            usableWidth: field.right - field.left,
            field,
            clip,
            localScrolls,
            scrollLeft: node.scrollLeft,
        };
    });
    expect(geometry.scrollLeft, `${value}: closed input must rest at its text start`).toBe(0);
    expect(
        geometry.textWidth,
        `${value}: selected text must fit the usable closed input content area`,
    ).toBeLessThanOrEqual(geometry.usableWidth);
    expect(
        geometry.field.left,
        `${value}: text start reachable inside the card`,
    ).toBeGreaterThanOrEqual(geometry.clip.left - 1);
    expect(
        geometry.field.left + geometry.textWidth,
        `${value}: complete text reachable inside the card`,
    ).toBeLessThanOrEqual(geometry.clip.right + 1);
    expect(geometry.field.top).toBeGreaterThanOrEqual(geometry.clip.top - 1);
    expect(geometry.field.bottom).toBeLessThanOrEqual(geometry.clip.bottom + 1);
    console.log("HOME_SUMMARY_SELECTED_TEXT", value, JSON.stringify(geometry));
}

test("accounts-puzzles-engines: home summary retains mixed-case owner games after account selection", async ({
    page,
    mockScenario,
    capture,
    assertNoHorizontalOverflow,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem(
            "sessions",
            JSON.stringify(
                ["alex", "other"].map((username) => ({
                    player: "Alex",
                    updatedAt: Date.UTC(2026, 9, 4),
                    lichess: { username, account: { id: username, username, perfs: {} } },
                })),
            ),
        );
    });
    await mockScenario({
        commands: {
            list_workspace_databases: { result: { entries: [summaryLichessDatabase], unread: [] } },
            get_db_info: { result: summaryLichessInfo },
            get_players: {
                result: {
                    data: [
                        { id: 7, name: "Alex", elo: 1500 },
                        { id: 8, name: "ALEX", elo: 1500 },
                    ],
                    count: 2,
                },
            },
            get_players_game_info: {
                outcomes: [
                    { result: homeSummaryPlayerStatisticsFixture("Alex", 3) },
                    { result: homeSummaryPlayerStatisticsFixture("ALEX", 5) },
                ],
                error: "Unexpected extra statistics read",
            },
        },
    });
    await page.goto("/accounts");
    const overview = page.getByRole("tabpanel", { name: "Overview", exact: true });
    const total = overview.getByText("8 Games", { exact: true });
    await expect(total).toBeVisible();
    await overview.getByRole("textbox", { name: "Website", exact: true }).click();
    await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
    await page.getByRole("option", { name: "Lichess", exact: true }).click();
    await overview.getByRole("textbox", { name: "Account", exact: true }).click();
    await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
    await page.getByRole("option", { name: "other", exact: true }).click();
    await expect(overview.getByText("0 Games", { exact: true })).toBeVisible();
    await overview.getByRole("textbox", { name: "Account", exact: true }).click();
    await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
    await page.getByRole("option", { name: "alex", exact: true }).click();
    await expect(total).toBeVisible();
    await expectHomeSummarySelectedText(
        overview.getByRole("textbox", { name: "Website", exact: true }),
        "Lichess",
    );
    await expectHomeSummarySelectedText(
        overview.getByRole("textbox", { name: "Account", exact: true }),
        "alex",
    );
    await assertNoHorizontalOverflow();
    const reads = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "get_players_game_info")
            .map(({ args }) => (args as { id: number }).id),
    );
    expect(reads).toEqual([7, 8]);
    await capture("home-summary-exact-player-account-selected");
});

/** The date slider's ends stand under the ends of the Ratings tab's curve. */
async function expectSliderUnderCurve(ratings: Locator) {
    const plot = (await ratings.locator(".recharts-cartesian-grid").boundingBox())!;
    const ends = await ratings.getByRole("slider").evaluateAll((thumbs) =>
        thumbs.map((thumb) => {
            const box = thumb.getBoundingClientRect();
            return box.x + box.width / 2;
        }),
    );
    expect(Math.abs(ends[0] - plot.x)).toBeLessThan(1.5);
    expect(Math.abs(ends[1] - (plot.x + plot.width))).toBeLessThan(1.5);
}

const yAxisLabels = (panel: Locator) =>
    panel.locator(".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value");

/** Alex's own card: three Lichess games, and a link to the FIDE record with its rating history. */
async function openHomeLinkedToFide(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
) {
    await page.addInitScript(() => {
        localStorage.setItem(
            "sessions",
            JSON.stringify([
                {
                    player: "Alex",
                    updatedAt: Date.UTC(2026, 9, 4),
                    lichess: {
                        username: "alex",
                        account: { id: "alex", username: "alex", perfs: {} },
                    },
                },
            ]),
        );
        localStorage.setItem(
            "player-rating-links",
            JSON.stringify([{ playerName: "Alex", ids: [{ system: "fide", id: "4611578" }] }]),
        );
    });
    await mockScenario({
        commands: {
            list_workspace_databases: { result: { entries: [summaryLichessDatabase], unread: [] } },
            get_db_info: { result: summaryLichessInfo },
            get_players: { result: { data: [{ id: 7, name: "alex", elo: 1500 }], count: 1 } },
            get_players_game_info: { result: homeSummaryPlayerStatisticsFixture("alex", 3) },
            get_public_lichess_json: {
                byRequestKind: {
                    fide: JSON.stringify({
                        id: 4611578,
                        name: "Alex, Sample",
                        federation: "AUT",
                        year: 2004,
                        standard: 1987,
                        rapid: 2011,
                    }),
                    // Lichess packs each monthly rating as YYYYMM followed by the 4-digit rating.
                    fide_ratings: JSON.stringify({
                        standard: [2023011902, 2023071948, 2024011941, 2024071987],
                        rapid: [2023061990, 2024012011],
                        blitz: [],
                    }),
                },
            },
        },
    });
    await page.goto("/accounts");
}

// The Personal card's games are online games, another scale than FIDE: a player linked to FIDE gets
// FIDE as one more Website choice, which shows the official history alone, without games.
test("accounts-puzzles-engines: home Ratings offers the linked FIDE history as a Website choice", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.clock.setFixedTime(new Date("2024-12-09T12:00:00Z"));
    await page.setViewportSize({ width: 1440, height: 1600 });
    await openHomeLinkedToFide(page, mockScenario);
    await page.getByRole("tab", { name: "Ratings", exact: true }).click();
    const ratings = page.getByRole("tabpanel", { name: "Ratings", exact: true });
    await expect(ratings.getByText("3 Games", { exact: true })).toBeVisible();

    await ratings.getByRole("textbox", { name: "Website", exact: true }).click();
    await page.getByRole("option", { name: "FIDE", exact: true }).click();
    await expect(
        ratings.getByText("The official FIDE rating. No games are counted.", { exact: true }),
    ).toBeVisible();
    await expect(ratings.getByText("Standard", { exact: true })).toBeVisible();
    await expect(ratings.getByText("Rapid", { exact: true })).toBeVisible();
    await expect(ratings.locator(".recharts-area")).toBeVisible();
    await expect(ratings.locator(".recharts-line-dot")).toHaveCount(0);
    await expect(ratings.getByRole("textbox", { name: "Time control", exact: true })).toHaveCount(
        0,
    );
    await assertNoHorizontalOverflow();
    await expect(ratings).toHaveScreenshot("home-ratings-fide-website.png");
    // The slider's ends lie under the curve's here too, where nothing pads the chart.
    await expectSliderUnderCurve(ratings);

    await ratings.getByRole("textbox", { name: "Website", exact: true }).click();
    await page.getByRole("option", { name: "Lichess", exact: true }).click();
    await expect(ratings.getByText("3 Games", { exact: true })).toBeVisible();
});

for (const colorScheme of ["light", "dark", "dim"] as const) {
    test(`accounts-puzzles-engines: chart axes read at full contrast over a quieter grid, ${colorScheme}`, async ({
        page,
        mockScenario,
    }) => {
        await page.clock.setFixedTime(new Date("2024-12-09T12:00:00Z"));
        await page.setViewportSize({ width: 1440, height: 1600 });
        await chooseColorScheme(page, colorScheme);
        await openHomeLinkedToFide(page, mockScenario);
        await expectColorScheme(page, colorScheme);

        const expectReadableAxes = async (panel: Locator, chart: string) => {
            const label = panel.locator(".recharts-cartesian-axis-tick-value").first();
            await expect(label).toBeVisible();
            const { layers } = await paintedText(label);
            const contrastsOf = (selector: string, paint: "fill" | "stroke") =>
                panel
                    .locator(selector)
                    .evaluateAll(
                        (marks, property) => [
                            ...new Set(marks.map((mark) => getComputedStyle(mark)[property])),
                        ],
                        paint,
                    )
                    .then((colors) => colors.map((color) => contrastRatio(color, layers)));
            const labelContrasts = await contrastsOf(".recharts-cartesian-axis-tick-value", "fill");
            const axisContrasts = await contrastsOf(
                ".recharts-cartesian-axis-line, .recharts-cartesian-axis-tick-line",
                "stroke",
            );
            const gridContrasts = await contrastsOf(".recharts-cartesian-grid line", "stroke");
            // One colour each: an axis or a grid of its own colour would add a second.
            expect(
                [labelContrasts.length, axisContrasts.length, gridContrasts.length],
                `${chart} colours`,
            ).toEqual([1, 1, 1]);
            expect(labelContrasts[0], `${chart} labels`).toBeGreaterThanOrEqual(4.5);
            expect(axisContrasts[0], `${chart} axis lines`).toBeLessThan(labelContrasts[0]);
            expect(gridContrasts[0], `${chart} gridlines`).toBeLessThan(axisContrasts[0]);
        };

        const overview = page.getByRole("tabpanel", { name: "Overview", exact: true });
        await expectReadableAxes(overview, "games chart");

        await page.getByRole("tab", { name: "Ratings", exact: true }).click();
        const ratings = page.getByRole("tabpanel", { name: "Ratings", exact: true });
        await expect(ratings.getByText("3 Games", { exact: true })).toBeVisible();
        await expectReadableAxes(ratings, "online rating chart");

        await ratings.getByRole("textbox", { name: "Website", exact: true }).click();
        await page.getByRole("option", { name: "FIDE", exact: true }).click();
        await expect(ratings.getByText("Standard", { exact: true })).toBeVisible();
        await expectReadableAxes(ratings, "official history");
    });
}

test("accounts-puzzles-engines: the own games and rating charts show their axis labels in full at the largest text size", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.clock.setFixedTime(new Date("2024-12-09T12:00:00Z"));
    await page.setViewportSize({ width: 1440, height: 1600 });
    await page.addInitScript(() => {
        localStorage.setItem("font-size", "200");
        localStorage.setItem(
            "sessions",
            JSON.stringify([
                {
                    player: "Alex",
                    updatedAt: Date.UTC(2026, 9, 4),
                    lichess: {
                        username: "alex",
                        account: { id: "alex", username: "alex", perfs: {} },
                    },
                },
            ]),
        );
    });
    // More than a thousand games in one month: four digits on both charts' axes.
    const statistics = homeSummaryPlayerStatisticsFixture("alex", 1200);
    const [site] = statistics.site_stats_data;
    const [day] = site.daily;
    const blitzOnly = {
        ...statistics,
        site_stats_data: [
            {
                ...site,
                daily: [
                    { ...day, time_control: "180+0" },
                    { ...day, date: "2024.11.01", time_control: "180+0", max_player_elo: 1610 },
                ],
            },
        ],
    };
    await mockScenario({
        commands: {
            list_workspace_databases: { result: { entries: [summaryLichessDatabase], unread: [] } },
            get_db_info: { result: summaryLichessInfo },
            get_players: { result: { data: [{ id: 7, name: "alex", elo: 1500 }], count: 1 } },
            get_players_game_info: { result: blitzOnly },
        },
    });
    await page.goto("/accounts");
    const expectUncutLabels = async (tab: "Overview" | "Ratings") => {
        const panel = page.getByRole("tabpanel", { name: tab, exact: true });
        const labels = yAxisLabels(panel);
        await expect(labels.filter({ hasText: /^\d{4}$/ }).first()).toBeVisible();
        const cut = () =>
            labels.evaluateAll((texts) =>
                texts
                    .filter(
                        (text) =>
                            text.getBoundingClientRect().left <
                            text.closest("svg")!.getBoundingClientRect().left,
                    )
                    .map((text) => text.textContent),
            );
        await expect.poll(cut).toEqual([]);
        await assertNoHorizontalOverflow();
    };
    await expectUncutLabels("Overview");
    await page.getByRole("tab", { name: "Ratings", exact: true }).click();
    // The tab starts on the time control with the most rated games.
    await expect(page.getByRole("textbox", { name: "Time control", exact: true })).toHaveValue(
        "Blitz",
    );
    await expectUncutLabels("Ratings");
    await expectSliderUnderCurve(page.getByRole("tabpanel", { name: "Ratings", exact: true }));
});

test("accounts-puzzles-engines: the own games chart counts a few games in whole numbers", async ({
    page,
    mockScenario,
}) => {
    await page.clock.setFixedTime(new Date("2024-12-09T12:00:00Z"));
    await page.setViewportSize({ width: 1440, height: 1600 });
    // Three games in the only bar: a quarter of the axis would be 0.75 games.
    await openHomeLinkedToFide(page, mockScenario);
    const labels = yAxisLabels(page.getByRole("tabpanel", { name: "Overview", exact: true }));
    await expect(labels.first()).toHaveText("0");
    const texts = await labels.allTextContents();
    expect(texts.length).toBeGreaterThan(2);
    expect(texts.filter((text) => !/^\d+$/.test(text))).toEqual([]);
});

for (const corner of [
    { width: 1440, scale: 100, locale: "en-US", copy: english.translation },
    { width: 800, scale: 100, locale: "en-US", copy: english.translation },
    { width: 800, scale: 200, locale: "en-US", copy: english.translation },
    { width: 320, scale: 100, locale: "en-US", copy: english.translation },
    { width: 320, scale: 200, locale: "de-DE", copy: german.translation },
]) {
    test(`accounts-puzzles-engines: home summary filters ${corner.width} ${corner.scale}% ${corner.locale}`, async ({
        page,
        mockScenario,
        capture,
        assertNoHorizontalOverflow,
    }) => {
        await page.setViewportSize({ width: corner.width, height: 900 });
        await page.addInitScript(
            ({ scale, locale }) => {
                localStorage.setItem("font-size", String(scale));
                localStorage.setItem("i18nextLng", locale);
                localStorage.setItem(
                    "sessions",
                    JSON.stringify(
                        ["alex", "other"].map((username) => ({
                            player: "Alex",
                            updatedAt: Date.UTC(2026, 9, 4),
                            lichess: { username, account: { id: username, username, perfs: {} } },
                        })),
                    ),
                );
            },
            { scale: corner.scale, locale: corner.locale },
        );
        const otherDatabase = {
            ...summaryLichessDatabase,
            handle: { id: { id: "summary-other" }, kind: "database" },
            filename: "other_lichess.db3",
        };
        const otherStatistics = homeSummaryPlayerStatisticsFixture("other", 3);
        await mockScenario({
            commands: {
                list_workspace_databases: {
                    result: { entries: [summaryLichessDatabase, otherDatabase], unread: [] },
                },
                // The download at start reads the listing and the statistics again during the test.
                get_db_info: {
                    byDatabase: {
                        "summary-lichess": summaryLichessInfo,
                        "summary-other": {
                            ...summaryLichessInfo,
                            filename: otherDatabase.filename,
                        },
                    },
                },
                get_players: { result: { data: [{ id: 7, name: "alex", elo: 1500 }], count: 1 } },
                get_players_game_info: {
                    byDatabase: {
                        "summary-lichess": summaryStatistics,
                        "summary-other": otherStatistics,
                    },
                },
            },
        });
        await page.goto("/accounts");
        const copy = corner.copy;
        const editName = page
            .getByRole("button", { name: copy["Accounts.EditName"], exact: true })
            .first();
        // The player header's 22px buttons clip an icon larger than themselves: unsized 24px icons
        // lost the pencil's tip and the trash can's sides. Chromium shrinks such an icon's width, so
        // only the reachable rule's y check sees it.
        await assertNothingClipped(editName, { mode: "reachable" });
        await assertNothingClipped(
            page.getByRole("button", { name: copy["Accounts.Remove"], exact: true }).first(),
            { mode: "reachable" },
        );
        await editName.click();
        const saveName = page.getByRole("button", { name: copy["Accounts.SaveName"], exact: true });
        await assertNothingClipped(saveName, { mode: "reachable" });
        // Saving the shown name unchanged leaves the player as it was.
        await saveName.click();
        await expect(editName).toBeVisible();
        for (const tab of ["Overview", "Ratings", "Openings"] as const) {
            const tabName = copy[`Home.Personal.${tab}`];
            await page.getByRole("tab", { name: tabName, exact: true }).click();
            const panel = page.getByRole("tabpanel", { name: tabName, exact: true });
            const website = panel.getByRole("textbox", {
                name: copy["Home.Accounts.Website"],
                exact: true,
            });
            const account = panel.getByRole("textbox", {
                name: copy["Home.Accounts.Account"],
                exact: true,
            });
            const time = panel.getByRole("textbox", {
                name: copy["Board.Database.TimeControl"],
                exact: true,
            });
            if (tab === "Openings") {
                // Overview's choice is kept here; Ratings, opened in between, has its own.
                await expect(website).toHaveValue("Lichess");
                await expect(account).toHaveValue(copy["Home.Accounts.AllAccounts"]);
                await website.click();
                await page
                    .getByRole("option", { name: copy["Home.Accounts.AllWebsites"], exact: true })
                    .click();
            }
            if (tab !== "Ratings") {
                await expect(account).toHaveCount(0);
                await expect(website).toHaveValue(copy["Home.Accounts.AllWebsites"]);
                await expectHomeSummarySelectedText(time, copy["Board.Database.Local.Result.Any"]);
                await capture(`home-summary-${corner.width}-${corner.scale}-${tab}-account-absent`);
                await website.click();
                await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
                await page.getByRole("option", { name: "Lichess", exact: true }).click();
            }
            if (tab !== "Openings")
                await expect(
                    panel.getByText(`11 ${copy["Common.Games"]}`, { exact: true }),
                ).toBeVisible();
            await account.click();
            await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
            await page.getByRole("option", { name: "other", exact: true }).click();
            if (tab !== "Openings")
                await expect(
                    panel.getByText(`3 ${copy["Common.Games"]}`, { exact: true }),
                ).toBeVisible();
            await account.click();
            await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
            await page
                .getByRole("option", { name: copy["Home.Accounts.AllAccounts"], exact: true })
                .click();
            await account.click();
            await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
            // Exercise normal keyboard selection from All accounts to alex.
            await account.press("ArrowDown");
            await account.press("Enter");
            if (tab !== "Openings")
                await expect(
                    panel.getByText(`8 ${copy["Common.Games"]}`, { exact: true }),
                ).toBeVisible();
            await expectHomeSummarySelectedText(website, "Lichess");
            await expectHomeSummarySelectedText(account, "alex");
            await capture(`home-summary-${corner.width}-${corner.scale}-${tab}-selected`);
            await website.focus();
            await page.keyboard.press("Tab");
            await expect(account).toBeFocused();
            await page.keyboard.press("Tab");
            await expect(time).toBeFocused();
            await time.press("ArrowDown");
            await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
            // Reach the final time control with normal keyboard navigation, including
            // the option list's own vertical scroll, then restore the original selection.
            const lastOption = page.getByRole("option", {
                name: copy["TimeControl.Correspondence"],
                exact: true,
            });
            const optionCount = await page.getByRole("option").count();
            for (let step = 0; step < optionCount; step++) {
                if ((await lastOption.getAttribute("data-combobox-selected")) === "true") break;
                await time.press("ArrowDown");
            }
            await expect(lastOption).toHaveAttribute("data-combobox-selected", "true");
            await expect(lastOption).toBeInViewport({ ratio: 1 });
            await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
            await capture(`home-summary-${corner.width}-${corner.scale}-${tab}-dropdown`);
            await time.press("Enter");
            await expect(time).toHaveValue(copy["TimeControl.Correspondence"]);
            // Ratings takes one time control; the other filters stay open to take more.
            if (tab === "Ratings") await time.click();
            await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
            await page
                .getByRole("option", {
                    name: copy[
                        tab === "Ratings" ? "TimeControl.Rapid" : "Board.Database.Local.Result.Any"
                    ],
                    exact: true,
                })
                .click();
            await time.blur();
            if (tab !== "Ratings") {
                await website.click();
                await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
                await page
                    .getByRole("option", { name: copy["Home.Accounts.AllWebsites"], exact: true })
                    .click();
                await expect(account).toHaveCount(0);
                await website.click();
                await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
                await page.getByRole("option", { name: "Lichess", exact: true }).click();
                await expect(account).toHaveValue(copy["Home.Accounts.AllAccounts"]);
            }
            await assertNoHorizontalOverflow();
        }
    });
}

const openingStatisticsFixture = (player: string) => ({
    fide_id: null,
    site_stats_data: [
        {
            ...summaryStatistics.site_stats_data[0],
            player,
            openings: [
                ["Sicilian Defense: Najdorf Variation", true, 6, 1, 3],
                ["Italian Game", true, 4, 1, 0],
                ["King's Gambit Accepted: Fischer Defense", true, 2, 0, 0],
                ["Caro-Kann Defense: Classical Variation", false, 1, 1, 4],
                ["Dutch Defense: Leningrad Variation, Warsaw Variation", false, 5, 0, 1],
            ].map(([opening, is_player_white, won, drawn, lost]) => ({
                time_control: "600+0",
                opening,
                is_player_white,
                won,
                drawn,
                lost,
            })),
        },
    ],
});

for (const corner of [
    { width: 1440, scale: 100, locale: "en-US", copy: english.translation },
    { width: 320, scale: 200, locale: "de-DE", copy: german.translation },
]) {
    test(`accounts-puzzles-engines: openings score order and merged board ${corner.width} ${corner.scale}% ${corner.locale}`, async ({
        page,
        mockScenario,
        capture,
        assertNoHorizontalOverflow,
    }) => {
        // The tree's recency strip counts back from the current year.
        await page.clock.setFixedTime(new Date("2026-11-08T12:00:00Z"));
        await page.setViewportSize({ width: corner.width, height: 900 });
        await page.addInitScript(
            ({ scale, locale }) => {
                localStorage.setItem("font-size", String(scale));
                localStorage.setItem("i18nextLng", locale);
                localStorage.setItem(
                    "sessions",
                    JSON.stringify(
                        ["alex", "other"].map((username) => ({
                            player: "Alex",
                            updatedAt: Date.UTC(2026, 9, 4),
                            lichess: { username, account: { id: username, username, perfs: {} } },
                        })),
                    ),
                );
            },
            { scale: corner.scale, locale: corner.locale },
        );
        const otherDatabase = {
            ...summaryLichessDatabase,
            handle: { id: { id: "summary-other" }, kind: "database" },
            filename: "other_lichess.db3",
        };
        await mockScenario({
            commands: {
                list_workspace_databases: {
                    result: { entries: [summaryLichessDatabase, otherDatabase], unread: [] },
                },
                get_db_info: {
                    results: [
                        summaryLichessInfo,
                        { ...summaryLichessInfo, filename: otherDatabase.filename },
                    ],
                    result: { ...summaryLichessInfo, filename: otherDatabase.filename },
                },
                get_players: { result: { data: [{ id: 7, name: "alex", elo: 1500 }], count: 1 } },
                get_players_game_info: {
                    outcomes: [
                        { result: openingStatisticsFixture("alex") },
                        { result: openingStatisticsFixture("other") },
                    ],
                    error: "Unexpected extra statistics read",
                },
                get_progress: { result: null },
                search_position: {
                    result: [
                        [
                            {
                                move: "e4",
                                white: 5,
                                draw: 2,
                                black: 1,
                                unknown: 1,
                                last_played: "2026.11.01",
                                rating_bands: [],
                                year_counts: [
                                    { year: 2023, count: 2 },
                                    { year: 2026, count: 7 },
                                ],
                                recent: [
                                    { date: "2026.11.01", game_id: 24 },
                                    { date: "2026.10.20", game_id: 23 },
                                    { date: "2026.09.15", game_id: 22 },
                                    { date: "2026.08.01", game_id: 21 },
                                ],
                            },
                            {
                                move: "d4",
                                white: 1,
                                draw: 0,
                                black: 2,
                                unknown: 0,
                                last_played: "2025.03.02",
                                rating_bands: [],
                                year_counts: [{ year: 2025, count: 3 }],
                                recent: [{ date: "2025.03.02", game_id: 10 }],
                            },
                        ],
                        [gameOpeningFixture.games[0]],
                    ],
                },
            },
        });
        await page.goto("/accounts");
        const copy = corner.copy;
        const tabName = copy["Home.Personal.Openings"];
        await page.getByRole("tab", { name: tabName, exact: true }).click();
        const panel = page.getByRole("tabpanel", { name: tabName, exact: true });
        const figures = panel.locator("[data-opening-figures]");
        // Both accounts add up: twenty Najdorf games lead the list by games played.
        await expect(figures.first()).toContainText(`20 ${copy["Common.Games"]}`);

        await panel
            .getByRole("textbox", { name: copy["Home.Personal.Openings.Sort"], exact: true })
            .click();
        await expectHomeSummaryDropdown(page, assertNoHorizontalOverflow);
        await page
            .getByRole("option", { name: copy["Home.Personal.Openings.SortBest"], exact: true })
            .click();
        const percent = new Intl.NumberFormat(corner.locale, {
            style: "percent",
            maximumFractionDigits: 1,
        });
        // The Italian Game scores 90% over ten games; the four-game gambit stays below.
        await expect(figures.first()).toContainText(`10 ${copy["Common.Games"]}`);
        await expect(figures.first()).toContainText(percent.format(0.9));
        // Ten of the thirty-four games with White.
        await expect(figures.first()).toContainText(percent.format(0.294));
        await assertNoHorizontalOverflow();
        await capture(`openings-${corner.width}-${corner.scale}-best-score`);
        await expect(panel).toHaveScreenshot(
            `openings-${corner.width}-${corner.scale}-best-score.png`,
        );

        await panel.getByText(copy["Home.Personal.Openings.Board"], { exact: true }).click();
        const tree = panel.locator("[data-player-opening-tree]");
        const firstMove = tree.locator("[data-opening-moves] tbody tr").first();
        await expect(firstMove).toContainText("e4");
        // One search per account database, merged into one row.
        await expect(firstMove).toContainText("18");
        await expect(firstMove.locator('[data-recent-leader="true"]')).toHaveCount(1);
        await expect(tree.locator("[data-opening-recent-summary]")).toContainText("e4");
        expect(await splitTextWords(tree.locator("th, [data-opening-column-label]"))).toEqual([]);
        await expect(panel.locator("[data-opening-figures]")).toHaveCount(0);
        await expect(
            tree.getByRole("button", { name: copy["Databases.OpeningTree.Analyse"], exact: true }),
        ).toBeVisible();
        const searched = await page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "search_position")
                .map(({ args }) => (args as { file: { id: { id: string } } }).file.id.id),
        );
        expect(searched.sort()).toEqual(["summary-lichess", "summary-other"]);
        await assertNoHorizontalOverflow();
        await capture(`openings-${corner.width}-${corner.scale}-board`);
        await expect(panel).toHaveScreenshot(`openings-${corner.width}-${corner.scale}-board.png`);

        // Back in the list, the rows return under the sort chosen before.
        await panel.getByText(copy["Home.Personal.Openings.List"], { exact: true }).click();
        await expect(figures.first()).toContainText(percent.format(0.9));
        await expect(tree).toHaveCount(0);
    });
}

for (const state of ["partial", "failed"] as const) {
    test(`accounts-puzzles-engines: home summary ${state} statistics`, async ({
        page,
        mockScenario,
        capture,
    }) => {
        await page.addInitScript(() => {
            localStorage.setItem(
                "sessions",
                JSON.stringify([
                    {
                        player: "Alex",
                        updatedAt: Date.UTC(2026, 9, 4),
                        lichess: {
                            username: "alex",
                            account: {
                                id: "alex",
                                username: "alex",
                                perfs: { rapid: { rating: 1500, games: 8, prog: 0 } },
                            },
                        },
                    },
                    {
                        player: "Alex",
                        updatedAt: Date.UTC(2026, 9, 4),
                        chessCom: {
                            username: "alex",
                            stats: {
                                chess_rapid: {
                                    last: { rating: 1500, date: 1791072000, rd: 50 },
                                    record: { win: 5, loss: 1, draw: 2 },
                                },
                            },
                        },
                    },
                ]),
            );
        });
        const statisticsRead: NonNullable<MockScenario["commands"]>[string] = {
            outcomes: [
                state === "partial"
                    ? { result: summaryStatistics }
                    : { error: "Lichess statistics unreadable" },
                { error: "Chess.com statistics unreadable" },
            ],
            error: "Statistics unreadable",
        };
        await mockScenario({
            commands: {
                list_workspace_databases: {
                    result: {
                        entries: [summaryLichessDatabase, summaryChessComDatabase],
                        unread: [],
                    },
                },
                get_db_info: {
                    // One shared listing reads each database once, in listing order.
                    results: [summaryLichessInfo, summaryChessComInfo],
                    result: summaryChessComInfo,
                },
                get_players: { result: { data: [{ id: 7, name: "alex", elo: 1500 }], count: 1 } },
                get_players_game_info: statisticsRead,
            },
        });
        await page.goto("/accounts");

        const title =
            state === "partial" ? "Statistics are incomplete" : "Could not load statistics";
        const failedDatabases =
            state === "partial" ? "Alex Chess.com" : "Alex Lichess, Alex Chess.com";
        await expect(page.getByText(title, { exact: true })).toBeVisible();
        await expect(
            page.getByText(`These databases could not be read: ${failedDatabases}`, {
                exact: true,
            }),
        ).toBeVisible();
        if (state === "partial") {
            await expect(page.getByRole("tab", { name: "Overview", exact: true })).toBeVisible();
            const total = page.getByText("8 Games", { exact: true });
            const overview = page.getByRole("tabpanel", { name: "Overview", exact: true });
            await overview.hover({ position: { x: 10, y: 10 } });
            await expect(async () => {
                await page.mouse.wheel(0, 100);
                await expect(total).toBeInViewport({ timeout: 250 });
            }).toPass({ timeout: 8000 });
            await page.mouse.move(0, 0);
            await overview.evaluate((panel) => panel.scrollTo(0, 0));
        } else {
            await expect(page.getByText("No games found", { exact: true })).toHaveCount(0);
        }
        const statisticsFiles = await page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "get_players_game_info")
                .map(({ args }) => (args as { file: unknown }).file),
        );
        expect(statisticsFiles).toEqual([
            summaryLichessDatabase.handle,
            summaryChessComDatabase.handle,
        ]);
        await capture(`home-summary-${state}-statistics`);
        await expect(page).toHaveScreenshot(`home-summary-${state}-statistics.png`, {
            fullPage: true,
        });
        if (state === "partial") {
            // A player merged from a Lichess and a Chess.com account shows both site logos,
            // in the closed player dropdown and in its options.
            const player = page.locator('input[aria-label="Player Name"]');
            await expect(
                player.locator("xpath=..").locator('[data-site-logos="lichess chesscom"]'),
            ).toBeVisible();
            await player.click();
            const option = page.getByRole("option", { name: "Alex" });
            await expect(option.locator('[data-site-logos="lichess chesscom"]')).toBeVisible();
            await capture("home-summary-player-sites");
            await expect(page).toHaveScreenshot("home-summary-player-sites.png");
        }
    });
}

test("accounts-puzzles-engines: home summary keeps one username on Lichess and Chess.com as two players", async ({
    page,
    mockScenario,
    capture,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem(
            "sessions",
            JSON.stringify([
                {
                    updatedAt: Date.UTC(2026, 9, 4),
                    lichess: {
                        username: "alex",
                        account: { id: "alex", username: "alex", perfs: {} },
                    },
                },
                {
                    updatedAt: Date.UTC(2026, 9, 4),
                    chessCom: { username: "alex", stats: {} },
                },
            ]),
        );
    });
    await mockScenario({
        commands: {
            list_workspace_databases: {
                result: { entries: [summaryLichessDatabase, summaryChessComDatabase], unread: [] },
            },
            get_db_info: {
                // One shared listing reads each database once, in listing order.
                results: [summaryLichessInfo, summaryChessComInfo],
                result: summaryChessComInfo,
            },
            get_players: { result: { data: [{ id: 7, name: "alex", elo: 1500 }], count: 1 } },
            get_players_game_info: { result: summaryStatistics },
        },
    });
    await page.goto("/accounts");

    const player = page.locator('input[aria-label="Player Name"]');
    await expect(player).toHaveValue("alex");
    const selectedSites = player.locator("xpath=..").locator("[data-site-logos]");
    await expect(selectedSites).toHaveAttribute("data-site-logos", "lichess");
    const statisticsFiles = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "get_players_game_info")
                .map(({ args }) => (args as { file: unknown }).file),
        );
    // The Lichess player's statistics read only the Lichess account's database.
    await expect.poll(statisticsFiles).toEqual([summaryLichessDatabase.handle]);

    await player.click();
    const options = page.getByRole("option");
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toContainText("alex");
    await expect(options.nth(0).locator("[data-site-logos]")).toHaveAttribute(
        "data-site-logos",
        "lichess",
    );
    await expect(options.nth(1)).toContainText("alex");
    await expect(options.nth(1).locator("[data-site-logos]")).toHaveAttribute(
        "data-site-logos",
        "chesscom",
    );
    await capture("home-summary-separate-sites");
    await expect(page).toHaveScreenshot("home-summary-separate-sites.png");

    await options.nth(1).click();
    await expect(player).toHaveValue("alex");
    await expect(selectedSites).toHaveAttribute("data-site-logos", "chesscom");
    // Switching to the Chess.com player adds a read of only the Chess.com account's database.
    await expect
        .poll(statisticsFiles)
        .toEqual([summaryLichessDatabase.handle, summaryChessComDatabase.handle]);
});

function seedDownloadPlayerSession(page: Page) {
    return page.addInitScript(() => {
        localStorage.setItem(
            "sessions",
            JSON.stringify([
                {
                    player: "download-player",
                    updatedAt: Date.UTC(2026, 9, 4),
                    chessCom: {
                        username: "download-player",
                        stats: {
                            chess_rapid: {
                                last: { rating: 1500, date: 1791072000, rd: 50 },
                                record: { win: 1, loss: 0, draw: 0 },
                            },
                        },
                    },
                },
            ]),
        );
    });
}

test("accounts-puzzles-engines: home summary reads an account's first downloaded database without a restart", async ({
    page,
    mockScenario,
}) => {
    const file = { id: { id: "first-account-source" }, kind: "fileWorkspace" };
    const database = { id: { id: "first-account-index" }, kind: "database" };
    const collection = {
        id: "33333333-3333-4333-8333-333333333333",
        name: "First history",
        file,
        database,
        status: "ready",
        generation: "first",
        omitted: 0,
        account: { provider: "chesscom", account: "download-player" },
        retiredDatabase: null,
        fetchSinceMs: null,
    };
    await page.addInitScript(() => {
        localStorage.setItem(
            "file-workspace",
            JSON.stringify({ id: { id: "account-library" }, kind: "fileWorkspace" }),
        );
    });
    await seedDownloadPlayerSession(page);
    const scenario = {
        commands: {
            linked_collections_supported: { result: true },
            list_linked_collections: { result: [] },
            list_workspace_databases: { result: { entries: [], unread: [] } },
            prepare_account_collection: {
                result: {
                    collection,
                    migrationRequired: false,
                    destination: { id: "private-account-staging" },
                    pendingBatch: null,
                },
            },
            import_account_games: {
                result: {
                    id: "first-account-import",
                    request: {
                        provider: "chesscom",
                        account: "download-player",
                        accountHandle: null,
                        destination: { id: "private-account-staging" },
                        pendingBatch: null,
                        sinceMs: null,
                        target: { kind: "linked", collection: collection.id },
                    },
                    progressId: "first-account-download",
                    attempt: 1,
                    importing: false,
                    outcome: { state: "succeeded", result: { collectionNotice: false } },
                    publication: { handle: file, durability: "Durable" },
                    committedDatabase: null,
                    deletionPending: false,
                },
            },
        },
    } satisfies MockScenario;
    await mockScenario(scenario);
    await page.goto("/accounts");
    // Before the first download the account has no database, so the summary is empty.
    await expect(page.getByText("No games found", { exact: true })).toBeVisible();
    await page.evaluate(
        ({ commands, created }) => {
            const invoke = window.__TAURI_INTERNALS__.invoke;
            window.__TAURI_INTERNALS__.invoke = async (command, args) => {
                const result = await invoke(command, args);
                if (command === "import_account_games") {
                    // The import creates the account's first database before the refresh reads.
                    window.__E2E_TAURI__.configure({ commands: { ...commands, ...created } });
                    window.__TAURI_INTERNALS__.invoke = invoke;
                }
                return result;
            };
        },
        {
            commands: scenario.commands,
            created: {
                list_linked_collections: { result: [collection] },
                collection_for_database: { result: collection },
                get_db_info: { result: { ...summaryDatabaseInfo, file: database, game_count: 8 } },
                get_players: {
                    result: { data: [{ id: 7, name: "download-player", elo: 1500 }], count: 1 },
                },
                get_players_game_info: { result: summaryStatistics },
            },
        },
    );
    await page.getByRole("button", { name: "Download games", exact: true }).click();
    await expect(page.getByText("8 / 8", { exact: true })).toBeVisible();
    // The summary follows the refreshed shared listing and reads the new database at once.
    await expect
        .poll(() =>
            page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter(({ command }) => command === "get_players_game_info")
                    .map(({ args }) => (args as { file: unknown }).file),
            ),
        )
        .toEqual([database]);
    await expect(page.getByText("No games found", { exact: true })).toBeHidden();
});

test("accounts-puzzles-engines: a first download shows the live game count against the account total", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
    assertAccessible,
}) => {
    const collection = {
        id: "44444444-4444-4444-8444-444444444444",
        name: "Live history",
        file: { id: { id: "live-account-source" }, kind: "fileWorkspace" },
        database: { id: { id: "live-account-index" }, kind: "database" },
        status: "ready",
        generation: "live",
        omitted: 0,
        account: { provider: "chesscom", account: "download-player" },
        retiredDatabase: null,
        fetchSinceMs: null,
    };
    const request: AccountImportRequest = {
        provider: "chesscom",
        account: "download-player",
        accountHandle: null,
        destination: { id: "private-account-staging" },
        pendingBatch: null,
        sinceMs: null,
        target: { kind: "linked", collection: collection.id },
    };
    await page.addInitScript(() => {
        localStorage.setItem(
            "file-workspace",
            JSON.stringify({ id: { id: "account-library" }, kind: "fileWorkspace" }),
        );
        // 3,000 + 2,000 + 678 rated games: the statistics total the card shows the count against.
        localStorage.setItem(
            "sessions",
            JSON.stringify([
                {
                    player: "download-player",
                    updatedAt: Date.UTC(2026, 9, 4),
                    chessCom: {
                        username: "download-player",
                        stats: {
                            chess_rapid: {
                                last: { rating: 1500, date: 1791072000, rd: 50 },
                                record: { win: 3000, loss: 2000, draw: 678 },
                            },
                        },
                    },
                },
            ]),
        );
    });
    await mockScenario({
        commands: {
            linked_collections_supported: { result: true },
            list_linked_collections: { result: [] },
            list_workspace_databases: { result: { entries: [], unread: [] } },
            prepare_account_collection: {
                result: {
                    collection,
                    migrationRequired: false,
                    destination: { id: "private-account-staging" },
                    pendingBatch: null,
                },
            },
            // The import stays running for the whole test; the card follows its native completion.
            import_account_games: { delay: 60000, result: null },
            get_progress: { result: null },
        },
    });
    await page.goto("/accounts");
    await page.getByRole("button", { name: "Download games", exact: true }).click();
    const status = page.getByRole("status").filter({ hasText: "games" });
    await expect(status).toHaveText("Loading games…");

    await page.evaluate((retainedRequest) => {
        window.__E2E_TAURI__.retainAccountCompletion({
            id: "live-account-import",
            request: retainedRequest,
            progressId: "live-account-ticket",
            attempt: 1,
            importing: false,
            outcome: { state: "running" },
            publication: null,
            stored: false,
            committedDatabase: null,
            deletionPending: false,
        });
        window.__E2E_TAURI__.emit("completion-changed", { id: "live-account-import" });
    }, request);
    await expect
        .poll(() =>
            page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .some(
                        ({ command, args }) =>
                            command === "get_progress" &&
                            (args as { id: string }).id === "live-account-ticket",
                    ),
            ),
        )
        .toBe(true);
    await page.evaluate(() =>
        window.__E2E_TAURI__.emit("progress-event", {
            id: "live-account-ticket",
            generation: "1",
            state: "running",
            progress: 0,
            finished: false,
            cleared: false,
            count: 1234,
        }),
    );
    await expect(status).toHaveText("1,234 of 5,678 games loaded");
    const card = page.locator(".mantine-Card-root").filter({ has: status });
    await expect(card.getByRole("progressbar")).toHaveAttribute(
        "aria-valuenow",
        String((1234 / 5678) * 100),
    );
    // No percentage text beside the line any more.
    await expect(card).not.toContainText("%");
    await assertNoHorizontalOverflow();
    await assertAccessible();
    // The Download button's hover tooltip must not overlap the captured card.
    await page.mouse.move(0, 0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await waitForTransitionsSettled(page);
    await expect(card).toHaveScreenshot("account-card-games-loaded.png", {
        animations: "disabled",
    });
});

test("accounts-puzzles-engines: a linked account downloads privately and appends once with refreshed accumulated counts", async ({
    page,
    mockScenario,
}) => {
    const file = { id: { id: "account-source" }, kind: "fileWorkspace" };
    const database = { id: { id: "account-index" }, kind: "database" };
    const publication = { id: { id: "provider-batch" }, kind: "fileWorkspace" };
    const collection = {
        id: "22222222-2222-4222-8222-222222222222",
        name: "Accumulated history",
        file,
        database,
        status: "ready",
        generation: "before",
        omitted: 0,
        account: { provider: "chesscom", account: "download-player" },
        retiredDatabase: null,
        fetchSinceMs: "1791072000000",
    };
    await page.addInitScript(() => {
        localStorage.setItem(
            "file-workspace",
            JSON.stringify({ id: { id: "account-library" }, kind: "fileWorkspace" }),
        );
    });
    await seedDownloadPlayerSession(page);
    const scenario = {
        commands: {
            linked_collections_supported: { result: true },
            list_linked_collections: { result: [collection] },
            collection_for_database: { result: collection },
            list_workspace_databases: { result: { entries: [], unread: [] } },
            get_db_info: {
                result: { ...summaryDatabaseInfo, file: database, game_count: 3 },
            },
            prepare_account_collection: {
                result: {
                    collection,
                    migrationRequired: false,
                    destination: { id: "private-account-staging" },
                    pendingBatch: null,
                },
            },
            import_account_games: {
                result: {
                    id: "linked-account-import",
                    request: {
                        provider: "chesscom",
                        account: "download-player",
                        accountHandle: null,
                        destination: { id: "private-account-staging" },
                        pendingBatch: null,
                        sinceMs: Number(collection.fetchSinceMs),
                        target: { kind: "linked", collection: collection.id },
                    },
                    progressId: "linked-account-download",
                    attempt: 1,
                    importing: false,
                    outcome: { state: "succeeded", result: { collectionNotice: false } },
                    publication: { handle: publication, durability: "Durable" },
                    committedDatabase: null,
                    deletionPending: false,
                },
            },
        },
    } satisfies MockScenario;
    await mockScenario(scenario);
    await page.goto("/accounts");
    await expect(page.getByText("3 / 3", { exact: true })).toBeVisible();
    await page.evaluate(
        ({ commands, updatedInfo }) => {
            const invoke = window.__TAURI_INTERNALS__.invoke;
            window.__TAURI_INTERNALS__.invoke = async (command, args) => {
                const result = await invoke(command, args);
                if (command === "import_account_games") {
                    // Publish the committed count before the caller starts its freshness rereads.
                    window.__E2E_TAURI__.configure({
                        commands: { ...commands, get_db_info: { result: updatedInfo } },
                    });
                    window.__TAURI_INTERNALS__.invoke = invoke;
                }
                return result;
            };
        },
        {
            commands: scenario.commands,
            updatedInfo: { ...summaryDatabaseInfo, file: database, game_count: 8 },
        },
    );
    const download = page.getByRole("button", { name: "Download games", exact: true });
    await download.click();
    await expect(page.getByText("8 / 8", { exact: true })).toBeVisible();
    await expect(download).toBeEnabled();
    const calls = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(calls.filter(({ command }) => command === "import_account_games")).toMatchObject([
        {
            args: {
                request: {
                    provider: "chesscom",
                    account: "download-player",
                    accountHandle: null,
                    destination: { id: "private-account-staging" },
                    pendingBatch: null,
                    sinceMs: Number(collection.fetchSinceMs),
                    target: { kind: "linked", collection: collection.id },
                },
            },
        },
    ]);
    expect(
        calls.filter(({ command }) =>
            [
                "append_collection_games",
                "convert_pgn",
                "create_workspace_database",
                "delete_empty_games",
            ].includes(command),
        ),
    ).toEqual([]);
});

test("accounts-puzzles-engines: warns when a downloaded game file's save is not confirmed", async ({
    page,
    mockScenario,
    capture,
}) => {
    const publicationHandle = { id: { id: "uncertain-chesscom-download" }, kind: "fileWorkspace" };
    const databaseHandle = { id: { id: "chesscom-import" }, kind: "database" };
    await seedDownloadPlayerSession(page);
    await mockScenario({
        commands: {
            issue_download_destination: { result: { id: "download-destination" } },
            create_workspace_database: { result: databaseHandle },
            import_account_games: {
                result: {
                    id: "uncertain-import",
                    request: {
                        provider: "chesscom",
                        account: "download-player",
                        accountHandle: null,
                        destination: { id: "download-destination" },
                        pendingBatch: null,
                        sinceMs: null,
                        target: {
                            kind: "unlinked",
                            database: databaseHandle,
                            title: "download-player Chess.com",
                        },
                    },
                    progressId: "uncertain-ticket",
                    attempt: 1,
                    importing: false,
                    outcome: { state: "succeeded", result: { collectionNotice: false } },
                    publication: {
                        handle: publicationHandle,
                        durability: { DurabilityUncertain: "DownloadTargetReplacement" },
                    },
                    committedDatabase: databaseHandle,
                    deletionPending: false,
                },
            },
        },
    });
    await page.goto("/accounts");
    const download = page.getByRole("button", { name: "Download games", exact: true });
    await download.click();
    // The pending import disables the button under the pointer, so whether its hover tooltip
    // survives to the capture is timing-dependent. Leave the button and capture without it.
    await page.mouse.move(0, 0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);

    const warning = page.getByText(
        "The games were downloaded, but the save could not be fully confirmed. Do not retry.",
        { exact: true },
    );
    await expect(warning).toBeVisible();
    await expect(download).toBeEnabled();
    const notification = page.locator(".mantine-Notification-root");
    await expect(notification).toHaveCount(1);
    await expectNotificationSettled(notification);

    const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(invocations.filter(({ command }) => command === "import_account_games")).toMatchObject([
        {
            args: {
                request: {
                    provider: "chesscom",
                    account: "download-player",
                    destination: { id: "download-destination" },
                    pendingBatch: null,
                    sinceMs: null,
                    target: {
                        kind: "unlinked",
                        database: databaseHandle,
                        title: "download-player Chess.com",
                    },
                },
            },
        },
    ]);
    expect(
        invocations.filter(({ command }) =>
            ["convert_pgn", "delete_empty_games"].includes(command),
        ),
    ).toEqual([]);
    await capture("account-download-durability-uncertain");
    await expect(page).toHaveScreenshot("account-download-durability-uncertain.png", {
        fullPage: true,
    });
});

const retainedAccountRequest = {
    provider: "chesscom",
    account: "download-player",
    accountHandle: null,
    destination: { id: "retained-destination" },
    pendingBatch: null,
    sinceMs: null,
    target: {
        kind: "unlinked" as const,
        database: { id: { id: "retained-database" }, kind: "database" as const },
        title: "download-player Chess.com",
    },
};

async function openDownloadPlayerAccount(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
) {
    await seedDownloadPlayerSession(page);
    await mockScenario({ commands: {} });
    await page.goto("/accounts");
}

test("accounts-puzzles-engines: a retained running completion keeps download unavailable after reload", async ({
    page,
    mockScenario,
}) => {
    await openDownloadPlayerAccount(page, mockScenario);
    const download = page.getByRole("button", { name: "Download games", exact: true });
    await expect(download).toBeEnabled();
    await page.evaluate((request) => {
        window.__E2E_TAURI__.retainAccountCompletion({
            id: "retained-running",
            request,
            progressId: "retained-ticket",
            attempt: 1,
            importing: false,
            outcome: { state: "running" },
            publication: null,
            stored: false,
            committedDatabase: null,
            deletionPending: false,
        });
    }, retainedAccountRequest);
    await preserveStorageForReload(page);
    await expect(download).toBeDisabled();
    const calls = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(calls.filter(({ command }) => command === "import_account_games")).toEqual([]);
});

test("accounts-puzzles-engines: a retained uncertain failure shows the do-not-retry notice after reload", async ({
    page,
    mockScenario,
}) => {
    await openDownloadPlayerAccount(page, mockScenario);
    const download = page.getByRole("button", { name: "Download games", exact: true });
    await expect(download).toBeEnabled();
    await page.evaluate((request) => {
        window.__E2E_TAURI__.retainAccountCompletion({
            id: "retained-uncertain",
            request,
            progressId: "retained-ticket",
            attempt: 1,
            importing: false,
            outcome: {
                state: "failed",
                result: {
                    tag: "backend-error",
                    category: "database",
                    message: "import failed",
                },
            },
            publication: {
                handle: { id: { id: "retained-publication" }, kind: "fileWorkspace" },
                durability: { DurabilityUncertain: "DownloadTargetReplacement" },
            },
            stored: true,
            committedDatabase: null,
            deletionPending: false,
        });
    }, retainedAccountRequest);
    await preserveStorageForReload(page);
    await expect(
        page.getByText(
            "The games were downloaded, but the save could not be fully confirmed. Do not retry.",
            { exact: true },
        ),
    ).toBeVisible();
    await expect(
        page.getByText("The action could not be completed. Please try again.", { exact: true }),
    ).toBeVisible();
    await expect(download).toBeEnabled();
    const calls = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(calls.filter(({ command }) => command === "import_account_games")).toEqual([]);
});

async function seedUnerasableLegacySessions(page: Page, tokens: string[]) {
    const storedSessions = JSON.stringify(
        tokens.map((accessToken, index) => ({
            updatedAt: 1,
            player: `legacy-player-${index}`,
            lichess: {
                username: `legacy-player-${index}`,
                account: { id: `legacy-player-${index}`, username: `legacy-player-${index}` },
                accessToken,
            },
        })),
    );
    await page.addInitScript((sessions) => {
        const originalSetItem = Storage.prototype.setItem;
        const originalRemoveItem = Storage.prototype.removeItem;
        originalSetItem.call(localStorage, "sessions", sessions);
        // Refuse both erase paths without blocking the fixture's keys or i18next caching.
        Storage.prototype.setItem = function (key, value) {
            if (key === "sessions") throw new DOMException("refused", "QuotaExceededError");
            return originalSetItem.call(this, key, value);
        };
        Storage.prototype.removeItem = function (key) {
            if (key === "sessions") throw new DOMException("refused", "QuotaExceededError");
            return originalRemoveItem.call(this, key);
        };
    }, storedSessions);
    return storedSessions;
}

test("accounts-puzzles-engines: retains unsaved public cards and retries only the latest list without reload", async ({
    page,
    mockScenario,
    capture,
}) => {
    const token = "lip_e2e-public-retention-sentinel";
    const diagnostics: string[] = [];
    page.on("console", (message) => diagnostics.push(message.text()));
    page.on("pageerror", (error) => diagnostics.push(error.message));
    await page.addInitScript((token) => {
        // On the recovery reload the real saved record remains. Do not reseed it or the fault.
        if (localStorage.getItem("sessions") !== null) return;
        localStorage.setItem(
            "sessions",
            JSON.stringify([
                {
                    player: "Saved player",
                    updatedAt: Date.UTC(2026, 9, 4),
                    lichess: {
                        username: "retained-player",
                        handle: "old-handle",
                        accessToken: token,
                        account: {
                            id: "retained-player",
                            username: "retained-player",
                            perfs: { rapid: { rating: 1500, games: 8, prog: 0 } },
                        },
                    },
                },
                {
                    player: "Remove me",
                    updatedAt: Date.UTC(2026, 9, 4),
                    chessCom: { username: "retained-chesscom", stats: {} },
                },
            ]),
        );
        const original = Storage.prototype.setItem;
        Object.assign(window, {
            __restoreSessionWrites: () => {
                Storage.prototype.setItem = original;
            },
        });
        // Removal remains available so startup can synchronously erase the legacy bearer.
        Storage.prototype.setItem = function (key, value) {
            if (key === "sessions") throw new DOMException("refused", "QuotaExceededError");
            return original.call(this, key, value);
        };
    }, token);
    await mockScenario({
        commands: {
            migrate_legacy_lichess_token: {
                result: {
                    account: { username: "retained-player", handle: "migrated-handle" },
                    durability_uncertain: false,
                },
            },
            list_lichess_accounts: {
                result: [{ username: "retained-player", handle: "current-handle" }],
            },
        },
    });
    await page.goto("/accounts");
    const notice = page.getByRole("alert").filter({ hasText: "Accounts could not be saved" });
    await expect(notice).toContainText(
        "Your accounts are available during this session. Unsaved account changes may be lost when you close or reload ChessRiddle Studio.",
    );
    await expect(page.getByText("Saved player", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Remove me", { exact: true }).first()).toBeVisible();
    await expect(
        page.locator(".mantine-Card-root").filter({ hasText: "retained-player" }),
    ).toBeVisible();
    await expect(
        page.locator(".mantine-Card-root").filter({ hasText: "retained-chesscom" }),
    ).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("sessions"))).toBeNull();
    await page.getByRole("button", { name: "Edit player name", exact: true }).first().click();
    await page.locator("input:visible").first().fill("Latest alias");
    await page.getByRole("button", { name: "Save player name", exact: true }).click();
    await page
        .getByText("Remove me", { exact: true })
        .locator("..")
        .getByRole("button", { name: "Remove account", exact: true })
        .click();
    await expect(page.getByText("Latest alias", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Remove me", { exact: true })).toHaveCount(0);
    const beforeRetry = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) =>
                [
                    "list_lichess_accounts",
                    "migrate_legacy_lichess_token",
                    "revoke_legacy_lichess_token",
                ].includes(command),
            ),
    );
    const retry = notice.getByRole("button", { name: "Try saving again", exact: true });
    const title = notice.getByText("Accounts could not be saved", { exact: true });
    const explanation = notice.getByText(
        "Your accounts are available during this session. Unsaved account changes may be lost when you close or reload ChessRiddle Studio.",
        { exact: true },
    );
    async function expectNoticeReachable(width: number, height: number) {
        expect(page.viewportSize()).toEqual({ width, height });
        await expect(page.locator("html")).toHaveCSS("font-size", "32px");
        await expect(page.locator("[data-fixed-notice-stack]").filter({ has: notice })).toHaveCSS(
            "position",
            "fixed",
        );
        await expect(notice).not.toHaveCSS("position", "fixed");
        const geometry = await notice.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return {
                viewport: { width: window.innerWidth, height: window.innerHeight },
                left: rect.left,
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
                clientHeight: element.clientHeight,
                scrollHeight: element.scrollHeight,
            };
        });
        expect(geometry.viewport).toEqual({ width, height });
        expect(geometry.left).toBeGreaterThan(0);
        expect(geometry.top).toBeGreaterThan(0);
        expect(geometry.right).toBeLessThan(width);
        expect(geometry.bottom).toBeLessThan(height);
        await expect(notice).toHaveCSS(
            "background-color",
            await page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor),
        );
        expect(geometry.scrollHeight).toBe(geometry.clientHeight);
        await expect(title).toBeInViewport({ ratio: 1 });
        await expect(retry).toBeInViewport({ ratio: 1 });
        await assertNothingClipped(notice, { mode: "reachable" });
        const titleBeforeScroll = await title.boundingBox();
        const retryBeforeScroll = await retry.boundingBox();
        const textGeometry = await explanation.evaluate((element) => ({
            clientHeight: element.clientHeight,
            scrollHeight: element.scrollHeight,
            horizontalOverflow: element.scrollWidth - element.clientWidth,
        }));
        expect(textGeometry.clientHeight).toBeGreaterThan(0);
        expect(textGeometry.horizontalOverflow).toBeLessThanOrEqual(1);
        await explanation.focus();
        await explanation.press("Control+End");
        await expect
            .poll(() => explanation.evaluate((element) => element.scrollTop))
            .toBe(textGeometry.scrollHeight - textGeometry.clientHeight);
        await expect(title).toBeInViewport({ ratio: 1 });
        await expect(retry).toBeInViewport({ ratio: 1 });
        expect(await title.boundingBox()).toEqual(titleBeforeScroll);
        expect(await retry.boundingBox()).toEqual(retryBeforeScroll);
        await assertNothingClipped(notice, { mode: "reachable" });
        await explanation.press("Control+Home");
        await expect.poll(() => explanation.evaluate((element) => element.scrollTop)).toBe(0);
        await retry.scrollIntoViewIfNeeded();
        await expect(title).toBeInViewport({ ratio: 1 });
        await expect(retry).toBeInViewport({ ratio: 1 });
        expect(
            await retry.evaluate((button) => {
                const rect = button.getBoundingClientRect();
                return button.contains(
                    document.elementFromPoint(
                        rect.left + rect.width / 2,
                        rect.top + rect.height / 2,
                    ),
                );
            }),
        ).toBe(true);
        console.log(
            `Session persistence notice ${width}x${height}: ${JSON.stringify({
                ...geometry,
                title: titleBeforeScroll,
                retry: retryBeforeScroll,
                explanation: textGeometry,
            })}`,
        );
    }
    await expectNoticeReachable(1440, 900);
    await retry.click();
    await expect(notice).toBeVisible();
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(retry).toBeInViewport({ ratio: 1 });
    await expect(page.getByText("Latest alias", { exact: true }).first()).toBeVisible();
    await expect(
        page.locator(".mantine-Card-root").filter({ hasText: "retained-chesscom" }),
    ).toHaveCount(0);
    await capture("session-persistence-unsaved-desktop");
    await expect(page).toHaveScreenshot("session-persistence-unsaved-desktop.png", {
        fullPage: true,
    });

    // Route changes keep the document owner and warning mounted without another bootstrap.
    await goToEngines(page);
    await expect(notice).toBeVisible();
    await page.setViewportSize({ width: 320, height: 720 });
    await expect(page.locator("html")).toHaveCSS("font-size", "32px");
    await assertNothingClipped(notice, { mode: "reachable" });
    await expectNoticeReachable(320, 720);
    await retry.click();
    await expect(notice).toBeVisible();
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(retry).toBeInViewport({ ratio: 1 });
    await capture("session-persistence-unsaved-320px-200pct");
    await expect(page).toHaveScreenshot("session-persistence-unsaved-320px-200pct.png", {
        fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await goToAccounts(page);
    await expect(page.getByText("Latest alias", { exact: true }).first()).toBeVisible();
    await page.evaluate(() =>
        (window as typeof window & { __restoreSessionWrites: () => void }).__restoreSessionWrites(),
    );
    await notice.getByRole("button", { name: "Try saving again", exact: true }).click();
    await expect(notice).toHaveCount(0);
    expect(
        await page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) =>
                    [
                        "list_lichess_accounts",
                        "migrate_legacy_lichess_token",
                        "revoke_legacy_lichess_token",
                    ].includes(command),
                ),
        ),
    ).toEqual(beforeRetry);
    const encoded = await page.evaluate(() => localStorage.getItem("sessions"));
    const saved = deserializeStorageValue(encoded!);
    expect(saved).toMatchObject([
        {
            alias: "Latest alias",
            lichess: { username: "retained-player", handle: "current-handle" },
        },
    ]);
    expect(saved).toHaveLength(1);
    expect(JSON.stringify(saved)).not.toMatch(/accessToken|lip_e2e-public-retention-sentinel/);
    expect(encoded).not.toContain(token);
    await expect(page.locator("body")).not.toContainText(token);
    expect(diagnostics.join("\n")).not.toContain(token);
    await preserveStorageForReload(page);
    await expect(page.getByText("Latest alias", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Saved player", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Remove me", { exact: true })).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    expect(
        deserializeStorageValue(
            (await page.evaluate(() => localStorage.getItem("sessions"))) ?? "",
        ),
    ).toEqual(saved);
    await expect(page.locator("body")).not.toContainText(token);
    expect(diagnostics.join("\n")).not.toContain(token);
});

test("accounts-puzzles-engines: workspace-read-refusal preserves saved bytes and offers startup retry", async ({
    page,
    mockScenario,
    capture,
}) => {
    const tabId = "a4d280db-5d3b-4806-807d-7d3637c318a4";
    const storedWorkspace = serializeStorageValue({
        version: 1,
        tabs: [
            { name: "Saved workspace", value: tabId, type: "new", gameOrigin: { kind: "none" } },
        ],
        activeTab: tabId,
    });
    await page.addInitScript((workspace) => {
        localStorage.setItem("i18nextLng", "en-US");
        sessionStorage.setItem("workspace", workspace);
        const originalGetItem = Storage.prototype.getItem;
        Storage.prototype.getItem = function (key) {
            if (this === sessionStorage && key === "workspace")
                throw new DOMException("workspace read refused", "SecurityError");
            return originalGetItem.call(this, key);
        };
    }, storedWorkspace);
    await mockScenario({ commands: {} });
    await page.goto("/");

    await expect(
        page.getByRole("heading", {
            name: "ChessRiddle Studio could not start",
            level: 1,
            exact: true,
        }),
    ).toBeVisible();
    await expect(
        page.getByText(
            "ChessRiddle Studio could not read its saved workspace and left it unchanged. Try again to read it once more.",
            { exact: true },
        ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await expect(page.getByRole("link")).toHaveCount(0);
    // Named storage access observes the bytes without calling the refused getItem method.
    expect(await page.evaluate(() => sessionStorage["workspace"])).toBe(storedWorkspace);
    const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(invocations.some(({ command }) => command === "close_splashscreen")).toBe(true);
    await capture("workspace-read-refusal");
    await expect(page).toHaveScreenshot("workspace-read-refusal.png", { fullPage: true });
});

test("accounts-puzzles-engines: refuses startup when legacy sign-in storage cannot be erased", async ({
    page,
    mockScenario,
    capture,
}) => {
    const token = "lip_e2e-legacy-token";
    const storedSessions = await seedUnerasableLegacySessions(page, [token]);
    await mockScenario({
        commands: { revoke_legacy_lichess_token: { result: "already_invalid" } },
    });
    await page.goto("/");

    await expect(
        page.getByRole("heading", {
            name: "ChessRiddle Studio could not start",
            level: 1,
            exact: true,
        }),
    ).toBeVisible();
    await expect(
        page.getByText(
            "A saved Lichess sign-in could not be removed from local storage. This sign-in no longer works at Lichess. You can sign in again once ChessRiddle Studio starts. Try again to retry removing the saved sign-in.",
            { exact: true },
        ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await expect(page.getByRole("link")).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("sessions"))).toBe(storedSessions);

    const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(invocations.some(({ command }) => command === "close_splashscreen")).toBe(true);
    expect(invocations.filter(({ command }) => command === "revoke_legacy_lichess_token")).toEqual([
        { command: "revoke_legacy_lichess_token", args: { token } },
    ]);
    expect(
        invocations.filter(({ command }) =>
            ["migrate_legacy_lichess_token", "list_lichess_accounts"].includes(command),
        ),
    ).toEqual([]);
    await capture("startup-storage-failure-revoked");
    await expect(page).toHaveScreenshot("startup-storage-failure-revoked.png", { fullPage: true });
});

test("accounts-puzzles-engines: startup names every unconfirmed revocation reason", async ({
    page,
    mockScenario,
    capture,
}) => {
    const tokens = ["lip_e2e-offline", "lip_e2e-limited", "lip_e2e-rejected", "lip_e2e-ipc"];
    const storedSessions = await seedUnerasableLegacySessions(page, tokens);
    await mockScenario({
        commands: {
            revoke_legacy_lichess_token: {
                outcomes: [
                    { result: "unreachable" },
                    { result: "rate_limited" },
                    { result: "rejected" },
                    { error: "lip_e2e-ipc" },
                ],
            },
        },
    });
    await page.goto("/");
    await expect(
        page.getByRole("heading", { name: "ChessRiddle Studio could not start", exact: true }),
    ).toBeVisible();
    for (const reason of [
        "Lichess could not be reached.",
        "Lichess is limiting requests.",
        "Lichess rejected the request or returned an unexpected response.",
        "The revocation result could not be confirmed.",
    ]) {
        await expect(page.getByText(reason, { exact: true })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    for (const sensitive of [...tokens, "legacy-player"])
        await expect(page.locator("body")).not.toContainText(sensitive);
    expect(await page.evaluate(() => localStorage.getItem("sessions"))).toBe(storedSessions);
    const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(invocations.filter(({ command }) => command === "revoke_legacy_lichess_token")).toEqual(
        tokens.map((token) => ({ command: "revoke_legacy_lichess_token", args: { token } })),
    );
    expect(
        invocations.filter(({ command }) =>
            ["migrate_legacy_lichess_token", "list_lichess_accounts"].includes(command),
        ),
    ).toEqual([]);
    await capture("startup-storage-failure-unconfirmed");
    await expect(page).toHaveScreenshot("startup-storage-failure-unconfirmed.png", {
        fullPage: true,
    });
});

for (const [outcome, reason] of [
    ["unreachable", "Lichess could not be reached."],
    ["rate_limited", "Lichess is limiting requests."],
    ["rejected", "Lichess rejected the request or returned an unexpected response."],
] as const) {
    test(`accounts-puzzles-engines: local logout warns about ${outcome}`, async ({
        page,
        mockScenario,
        capture,
    }) => {
        await page.addInitScript(() =>
            localStorage.setItem(
                "sessions",
                JSON.stringify([
                    {
                        updatedAt: 1,
                        lichess: {
                            username: "logout-player",
                            handle: "logout-handle",
                            account: { id: "logout-player", username: "logout-player" },
                        },
                    },
                ]),
            ),
        );
        await mockScenario({
            commands: {
                list_lichess_accounts: {
                    result: [{ username: "logout-player", handle: "logout-handle" }],
                },
                remove_lichess_account: {
                    result: {
                        state: "removed",
                        revocation_pending: true,
                        revocation_outcome: outcome,
                        durability_uncertain: true,
                    },
                },
            },
        });
        await page.goto("/accounts");
        await page
            .locator(".mantine-Card-root")
            .filter({ hasText: "logout-player" })
            .getByRole("button", { name: "Remove account", exact: true })
            .click();
        await expect(
            page.getByText(
                `Local logout completed. ${reason} Revocation at Lichess is unconfirmed.`,
                { exact: true },
            ),
        ).toBeVisible();
        await expect(
            page.getByText(
                "The account was removed, but the save could not be fully confirmed. Do not retry.",
                { exact: true },
            ),
        ).toBeVisible();
        expect(
            decodeCompressedOrJson(await page.evaluate(() => localStorage.getItem("sessions"))),
        ).toEqual([]);
        const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
        expect(invocations.filter(({ command }) => command === "remove_lichess_account")).toEqual([
            { command: "remove_lichess_account", args: { handle: "logout-handle" } },
        ]);
        const notifications = page.locator(".mantine-Notification-root");
        await expect(notifications).toHaveCount(2);
        for (const notification of await notifications.all())
            await expectNotificationSettled(notification);
        await capture(`account-logout-${outcome}`);
        await expect(page).toHaveScreenshot(`account-logout-${outcome}.png`, { fullPage: true });
    });
}

test("accounts-puzzles-engines: a cloud engine shows its logo and takes a color", async ({
    page,
    mockScenario,
    capture,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem("font-size", "100");
        if (localStorage.getItem("engines")) return;
        localStorage.setItem(
            "engines",
            JSON.stringify([
                { type: "chessdb", id: "cdb", name: "ChessDB", url: "https://chessdb.cn" },
                { type: "lichess", id: "cloud", name: "Lichess Cloud", url: "https://lichess.org" },
            ]),
        );
    });
    await mockScenario({});
    await page.goto("/engines?selected=1");
    await expect(page.getByRole("radio", { name: "Green", exact: true })).toBeChecked();
    const saved = () => page.evaluate(() => localStorage.getItem("engines"));
    const before = await saved();
    await page.getByRole("radio", { name: "Pink", exact: true }).click();
    await expect(page.getByRole("radio", { name: "Pink", exact: true })).toBeChecked();
    // The swatch changes at once; the reload must wait for the saved list.
    await expect.poll(saved).not.toBe(before);
    await preserveStorageForReload(page);
    await expect(page.getByRole("radio", { name: "Pink", exact: true })).toBeChecked();
    await expect(page.getByRole("button", { name: "Select image", exact: true })).toBeVisible();
    await page.mouse.move(0, 0);
    await capture("engine-settings-cloud");
    await expect(page).toHaveScreenshot("engine-settings-cloud.png", { fullPage: true });
    await page.setViewportSize({ width: 320, height: 1100 });
    expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await capture("engine-settings-cloud-320px");
    await expect(page).toHaveScreenshot("engine-settings-cloud-320px.png", { fullPage: true });
});

test("accounts-puzzles-engines: explains known settings and reveals experts and target Elo", async ({
    page,
    mockScenario,
    capture,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem("font-size", "100");
        localStorage.setItem(
            "engines",
            JSON.stringify([
                {
                    type: "local",
                    id: "stockfish-explained",
                    name: "Stockfish 18",
                    version: "18",
                    handle: { id: { id: "stockfish-explained" }, kind: "engine" },
                    filename: "Stockfish 18",
                    loaded: true,
                    go: { t: "Infinite" },
                    settings: [
                        { type: "string", name: "Threads", value: "4" },
                        { type: "string", name: "Hash", value: "256" },
                        { type: "string", name: "MultiPV", value: "3" },
                    ],
                },
            ]),
        );
    });
    await mockScenario({
        commands: {
            is_bmi2_compatible: { result: false },
            file_exists: { result: true },
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
            get_engine_config: {
                result: {
                    name: "Stockfish 18",
                    options: [
                        { type: "string", value: { name: "Debug Log File", default: null } },
                        { type: "string", value: { name: "NumaPolicy", default: "auto" } },
                        { type: "spin", value: { name: "Threads", default: 1, min: 1, max: 1024 } },
                        {
                            type: "spin",
                            value: { name: "Hash", default: 16, min: 1, max: 33554432 },
                        },
                        { type: "button", value: { name: "Clear Hash" } },
                        { type: "check", value: { name: "Ponder", default: false } },
                        { type: "spin", value: { name: "MultiPV", default: 1, min: 1, max: 256 } },
                        {
                            type: "spin",
                            value: { name: "Skill Level", default: 20, min: 0, max: 20 },
                        },
                        {
                            type: "spin",
                            value: { name: "Move Overhead", default: 10, min: 0, max: 5000 },
                        },
                        {
                            type: "spin",
                            value: { name: "nodestime", default: 0, min: 0, max: 10000 },
                        },
                        { type: "check", value: { name: "UCI_Chess960", default: false } },
                        { type: "check", value: { name: "UCI_LimitStrength", default: false } },
                        {
                            type: "spin",
                            value: { name: "UCI_Elo", default: 1320, min: 1320, max: 3190 },
                        },
                        { type: "check", value: { name: "UCI_ShowWDL", default: true } },
                        { type: "string", value: { name: "SyzygyPath", default: null } },
                        {
                            type: "spin",
                            value: { name: "SyzygyProbeDepth", default: 1, min: 1, max: 100 },
                        },
                        { type: "check", value: { name: "Syzygy50MoveRule", default: true } },
                        {
                            type: "spin",
                            value: { name: "SyzygyProbeLimit", default: 7, min: 0, max: 7 },
                        },
                        { type: "string", value: { name: "EvalFile", default: "nn-big.nnue" } },
                        {
                            type: "string",
                            value: { name: "EvalFileSmall", default: "nn-small.nnue" },
                        },
                    ],
                },
            },
        },
    });
    await page.goto("/engines?selected=0");
    await expect(page.getByRole("textbox", { name: "CPU threads", exact: true })).toBeVisible();
    const expert = page.getByRole("button", { name: /^Expert settings/ });
    await expect(expert).toHaveAttribute("aria-expanded", "false");
    await expect(
        page.getByRole("checkbox", { name: "Limit strength to an Elo rating", exact: true }),
    ).not.toBeVisible();
    await capture("engine-settings-explained-collapsed");
    await expect(page).toHaveScreenshot("engine-settings-explained-collapsed.png", {
        fullPage: true,
    });
    // Tall enough for every setting, and set before the click: in a panel that scrolls, the click
    // and the opening section leave the scroll position to timing.
    await page.setViewportSize({ width: 1440, height: 2000 });
    await expert.click();
    await page.mouse.move(0, 0);
    await expect(expert).toHaveAttribute("aria-expanded", "true");
    const limit = page.getByRole("checkbox", {
        name: "Limit strength to an Elo rating",
        exact: true,
    });
    await expect(limit).toBeVisible();
    await expect(limit).not.toBeChecked();
    await expect(page.getByRole("textbox", { name: "Target Elo", exact: true })).not.toBeVisible();
    // The section keeps an inline height until it has finished opening.
    const section = page.locator(`[id="${await expert.getAttribute("aria-controls")}"]`);
    await expect(section).not.toHaveAttribute("style", /height/);
    expect(
        await page
            .locator(".mantine-ScrollArea-viewport")
            .filter({ has: expert })
            .evaluate((panel) => panel.scrollHeight - panel.clientHeight),
    ).toBe(0);
    await capture("engine-settings-explained-expanded");
    await expect(page).toHaveScreenshot("engine-settings-explained-expanded.png", {
        fullPage: true,
    });
    await limit.check();
    await expect(page.getByRole("textbox", { name: "Target Elo", exact: true })).toBeVisible();
});

test("accounts-puzzles-engines: attached engine folders and files are listed and removable", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await page.addInitScript(() => {
        const attached = (id: string, kind: string, displayName: string) => ({
            id: { id },
            kind,
            displayName,
        });
        localStorage.setItem(
            "engines",
            JSON.stringify([
                {
                    type: "local",
                    id: "stockfish-attached",
                    name: "Stockfish 18",
                    version: "18",
                    handle: { id: { id: "stockfish-attached" }, kind: "engine" },
                    filename: "Stockfish 18",
                    loaded: true,
                    go: { t: "Infinite" },
                    settings: [
                        {
                            type: "resource",
                            name: "SyzygyPath",
                            resources: [
                                attached("old-tables", "directory", "syzygy"),
                                attached("new-tables", "directory", "syzygy"),
                            ],
                        },
                        {
                            type: "resource",
                            name: "EvalFile",
                            resources: [
                                attached("net", "file", "nn-a-network-with-a-long-file-name.nnue"),
                            ],
                        },
                    ],
                },
            ]),
        );
    });
    await mockScenario({
        commands: {
            is_bmi2_compatible: { result: false },
            file_exists: { result: true },
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
            // Asked in the order the entries are shown: the first folder is gone.
            engine_resource_available: { results: [false, true, true] },
            get_engine_config: {
                result: {
                    name: "Stockfish 18",
                    options: [
                        { type: "string", value: { name: "SyzygyPath", default: null } },
                        { type: "string", value: { name: "EvalFile", default: "nn-big.nnue" } },
                        { type: "string", value: { name: "EvalFileSmall", default: "nn-s.nnue" } },
                    ],
                },
            },
        },
    });
    await page.goto("/engines?selected=0");
    const expert = page.getByRole("button", { name: /^Expert settings/ });
    await expert.click();
    const section = page.locator(`[id="${await expert.getAttribute("aria-controls")}"]`);
    await expect(section).not.toHaveAttribute("style", /height/);
    const gone = page.getByRole("button", { name: "Remove: syzygy (Not found)", exact: true });
    await expect(gone).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(section).toHaveScreenshot("engine-attachments.png");
    await page.setViewportSize({ width: 600, height: 1700 });
    await expect(section).toHaveScreenshot("engine-attachments-compact.png");

    await gone.click();
    await expect(gone).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Remove: syzygy", exact: true })).toBeVisible();

    const elo = page.getByRole("textbox", { name: "ELO", exact: true });
    await elo.pressSequentially("3500");
    await expect(elo).toHaveValue("3500");
    await elo.press("ControlOrMeta+a");
    await elo.press("Backspace");
    await elo.blur();
    await expect(elo).toHaveValue("");
});

test("accounts-puzzles-engines: the compact search limit wraps its row above the help line", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 600, height: 900 });
    await page.addInitScript(() => {
        localStorage.setItem("font-size", "100");
        localStorage.setItem(
            "engines",
            JSON.stringify([
                {
                    type: "local",
                    id: "stockfish-compact",
                    name: "Stockfish 18",
                    version: "18",
                    handle: { id: { id: "stockfish-compact" }, kind: "engine" },
                    filename: "Stockfish 18",
                    loaded: true,
                    go: { t: "Depth", c: 20 },
                    settings: [],
                },
            ]),
        );
    });
    await mockScenario({
        commands: {
            is_bmi2_compatible: { result: false },
            file_exists: { result: true },
            get_progress: { result: null },
            get_engine_config: { result: { name: "Stockfish 18", options: [] } },
        },
    });
    await page.goto("/engines?selected=0");
    const help = page.getByText(
        "Used when this engine starts in the analysis panel. The engine stops once it has looked this many half-moves ahead.",
        { exact: true },
    );
    await expect(help).toBeVisible();
    // Compact: the limit kind and its value take one full-width row each, above the help line.
    const kind = (await page
        .getByRole("textbox", { name: "Search limit", exact: true })
        .boundingBox())!;
    const depth = (await page.getByRole("textbox", { name: "Depth", exact: true }).boundingBox())!;
    const line = (await help.boundingBox())!;
    expect(depth.y).toBeGreaterThanOrEqual(kind.y + kind.height);
    expect(line.y).toBeGreaterThanOrEqual(depth.y + depth.height);
});

test("accounts-puzzles-engines: an engine whose program was replaced takes another file", async ({
    page,
    mockScenario,
    capture,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem(
            "engines",
            JSON.stringify([
                {
                    type: "local",
                    id: "own-engine",
                    name: "My engine",
                    version: "18",
                    handle: { id: { id: "old-program" }, kind: "engine" },
                    filename: "Stockfish 18",
                    settings: [{ type: "string", name: "Threads", value: "20" }],
                },
            ]),
        );
    });
    const threads = { type: "spin", value: { name: "Threads", default: 1, min: 1, max: 1024 } };
    await mockScenario({
        commands: {
            // Without a catalog the dialog still takes a file.
            is_bmi2_compatible: { error: "unavailable" },
            file_exists: { result: false },
            get_progress: { result: null },
            get_engine_config: {
                error: {
                    tag: "backend-error",
                    category: "conflict",
                    message: "Engine program unavailable: Conflict: changed",
                    engineProgramUnavailable: true,
                },
            },
        },
    });
    await page.goto("/engines?selected=0");
    const gone =
        "The engine's program file was moved, deleted or replaced, or its drive is not connected.";
    await expect(page.getByText(gone, { exact: true })).toHaveCount(2);
    await capture("engine-program-gone");
    await page
        .getByRole("alert")
        .getByRole("button", { name: "Change engine program", exact: true })
        .click();
    const dialog = page.getByRole("dialog", { name: "Change engine program", exact: true });
    const choose = dialog.getByRole("button", {
        name: "Choose a file from this computer",
        exact: true,
    });
    await expect(choose).toBeEnabled();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await capture("engine-program-dialog-without-catalog");
    await page.evaluate(
        (option) =>
            window.__E2E_TAURI__.configure({
                commands: {
                    file_exists: { result: true },
                    issue_engine_binary: {
                        result: { id: { id: "new-program" }, kind: "engine" },
                    },
                    get_engine_config: { result: { name: "Stockfish 19", options: [option] } },
                    reconcile_engine_attachments: { result: null },
                    admit_engine_binary: { result: null },
                    retire_engine_binary: { result: null },
                },
            }),
        threads,
    );
    await choose.click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByText(gone, { exact: true })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("My engine");
    await expect(page.getByRole("textbox", { name: "CPU threads", exact: true })).toHaveValue("20");
    const calls = (await page.evaluate(() => window.__E2E_TAURI__.invocations())).filter(
        ({ command }) => command === "admit_engine_binary" || command === "retire_engine_binary",
    );
    const program = (id: string) => ({ id: { id }, kind: "engine" });
    expect(calls).toMatchObject([
        {
            command: "admit_engine_binary",
            args: { engine: "own-engine", program: program("new-program") },
        },
        {
            command: "retire_engine_binary",
            args: {
                engine: "own-engine",
                retired: program("old-program"),
                current: program("new-program"),
            },
        },
    ]);
    await capture("engine-program-changed");
});

test("accounts-puzzles-engines: local settings and catalog upgrade modal", async ({
    page,
    mockScenario,
    capture,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem(
            "engines",
            JSON.stringify([
                {
                    type: "local",
                    id: "stockfish-entry",
                    name: "Stockfish 18",
                    version: "18",
                    handle: { id: { id: "stockfish-18" }, kind: "engine" },
                    filename: "Stockfish 18",
                    elo: 3650,
                    loaded: true,
                    go: { t: "Infinite" },
                    settings: [
                        { type: "string", name: "Threads", value: "20" },
                        { type: "string", name: "Hash", value: "8192" },
                        { type: "string", name: "MultiPV", value: "4" },
                    ],
                },
            ]),
        );
        // This new settings proof uses the normal product font scale so all actions fit.
        localStorage.setItem("font-size", "100");
    });
    await mockScenario({
        commands: {
            is_bmi2_compatible: { result: false },
            file_exists: { result: true },
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
            get_engine_config: {
                result: {
                    name: "Stockfish 18",
                    options: [
                        { type: "spin", value: { name: "Threads", default: 1, min: 1, max: 1024 } },
                        {
                            type: "spin",
                            value: { name: "Hash", default: 16, min: 1, max: 33554432 },
                        },
                        { type: "spin", value: { name: "MultiPV", default: 1, min: 1, max: 256 } },
                    ],
                },
            },
        },
    });
    await page.goto("/engines?selected=0");
    const upgrade = page.getByRole("button", { name: "Change engine program", exact: true });
    await expect(upgrade).toBeVisible();
    await upgrade.scrollIntoViewIfNeeded();
    await capture("engine-settings-upgrade");
    await expect(page).toHaveScreenshot("engine-settings-upgrade.png", { fullPage: true });
    await upgrade.click();
    const dialog = page.getByRole("dialog", { name: "Change engine program", exact: true });
    await expect(
        dialog.getByRole("button", { name: "Install", exact: true }).first(),
    ).toBeVisible();
    await capture("engine-upgrade-modal");
    await expect(dialog).toHaveScreenshot("engine-upgrade-modal.png");
    await dialog.getByRole("button", { name: "Close dialog", exact: true }).click();
    await expect(dialog).not.toBeVisible();

    await page.evaluate(() =>
        window.__E2E_TAURI__.configure({
            commands: {
                file_exists: { result: true },
                get_progress: { result: null },
                reconcile_engine_attachments: { result: null, delay: 700 },
                retire_engine: { result: null },
            },
        }),
    );
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    const card = page.locator('button[aria-pressed="true"]').locator("p").first();
    const before = await page.evaluate(() => localStorage.getItem("engines"));
    await name.fill("Saved publication");
    await expect(name).toHaveValue("Saved publication");
    await expect(card).toBeVisible();
    await expect(card).toHaveText("Stockfish 18");
    expect(await page.evaluate(() => localStorage.getItem("engines"))).toBe(before);
    await expect(page.getByText(/Unexpected Tauri IPC command/)).toHaveCount(0);
    await capture("engine-publication-pending-draft");
    await expect(card).toHaveText("Saved publication");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("engines"))).not.toBe(before);

    await page.evaluate(() => {
        const original = Storage.prototype.setItem;
        Object.assign(window, {
            __engineStorageRefusals: 0,
            __restoreEngineStorage: () => {
                Storage.prototype.setItem = original;
            },
        });
        Storage.prototype.setItem = function (key, value) {
            if (key === "engines") {
                const state = window as typeof window & { __engineStorageRefusals: number };
                state.__engineStorageRefusals++;
                throw new DOMException("Engine storage refused", "QuotaExceededError");
            }
            original.call(this, key, value);
        };
    });
    const savedBytes = await page.evaluate(() => localStorage.getItem("engines"));
    await name.fill("Refused publication");
    await expect(name).toHaveValue("Refused publication");
    await expect(name).toHaveValue("Saved publication");
    await expect(card).toHaveText("Saved publication");
    await expect(page.getByText(/The engine list could not be saved/).first()).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("engines"))).toBe(savedBytes);
    await page.getByRole("button", { name: "Duplicate", exact: true }).click();
    await expect
        .poll(() =>
            page.evaluate(
                () =>
                    (window as typeof window & { __engineStorageRefusals: number })
                        .__engineStorageRefusals,
            ),
        )
        .toBe(2);
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
        "Saved publication",
    );
    await expect(page.getByText("Saved publication (Copy)", { exact: true })).toHaveCount(0);
    await expect(card).toHaveText("Saved publication");
    await capture("engine-publication-refused-edit-duplicate");
    const notifications = page.locator(".mantine-Notification-root");
    for (let remaining = await notifications.count(); remaining > 0; remaining--) {
        await notifications.first().locator(".mantine-Notification-closeButton").click();
        await expect(notifications).toHaveCount(remaining - 1);
    }
    await expect(notifications).toHaveCount(0);
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    const removal = page.getByRole("dialog");
    await removal.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByText("Saved publication", { exact: true })).toHaveCount(0);
    await expect
        .poll(() =>
            page.evaluate(
                () =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter((call) => call.command === "retire_engine").length,
            ),
        )
        .toBe(1);
    expect(await page.evaluate(() => localStorage.getItem("engines"))).toBe(savedBytes);
    await capture("engine-publication-refused-removal");
    await page.evaluate(() => {
        (window as typeof window & { __restoreEngineStorage: () => void }).__restoreEngineStorage();
    });
});

test("accounts-puzzles-engines: engine and catalogue cards keep the shared gap", async ({
    page,
    mockScenario,
}) => {
    // Reads the cards in one frame and polls, because the catalogue cards render asynchronously.
    const expectCardGap = (grid: Locator, columns: number, rows = 1) =>
        expect
            .poll(() =>
                grid.evaluate(
                    (element, { columns, rows }) => {
                        const cards = Array.from(element.children, (card) =>
                            card.getBoundingClientRect(),
                        );
                        const [left, right] = cards;
                        const below = rows > 1 ? cards[columns] : undefined;
                        return [
                            Math.round(right.left - left.right),
                            Math.round(right.top - left.top),
                            below ? Math.round(below.top - left.bottom) : 16,
                        ];
                    },
                    { columns, rows },
                ),
            )
            .toEqual([16, 0, 16]);
    const engine = (id: string, name: string) => ({
        type: "local",
        id,
        legacyAssessment: null,
        name,
        version: "1",
        filename: id,
        handle: { id: { id }, kind: "engine" },
        settings: [],
    });
    await page.addInitScript(
        (engines) => {
            localStorage.setItem("engines", engines);
            localStorage.setItem("font-size", "100");
        },
        serializeStorageValue([
            engine("gap-one", "Gap engine one"),
            engine("gap-two", "Gap engine two"),
            engine("gap-three", "Gap engine three"),
        ]),
    );
    await mockScenario({
        commands: {
            file_exists: { result: true },
            is_bmi2_compatible: { result: false },
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
        },
    });
    await page.goto("/engines");
    await expect(page.getByText("Gap engine two").first()).toBeVisible();
    await expectCardGap(
        page
            .locator(".mantine-SimpleGrid-root")
            .filter({ hasText: "Gap engine one" })
            .filter({ hasText: "Gap engine two" }),
        2,
        2,
    );

    await page.getByRole("button", { name: "Add New", exact: true }).click();
    const engineDialog = page.getByRole("dialog", { name: "Add Engine", exact: true });
    await expect(
        engineDialog.getByRole("button", { name: "Install", exact: true }).first(),
    ).toBeVisible();
    // One page: the download grid first, the cloud grid below it.
    const engineGrids = engineDialog.locator(".mantine-SimpleGrid-root:visible");
    await expect(engineGrids).toHaveCount(2);
    await expectCardGap(engineGrids.first(), 3);
    await expect(engineDialog.getByText("Lichess Cloud")).toBeVisible();
    await expectCardGap(engineGrids.nth(1), 3);
    await engineDialog.getByRole("button", { name: "Close" }).click();

    await page.goto("/library");
    await page.getByRole("button", { name: "Import or download database", exact: true }).click();
    const databaseDialog = page.getByRole("dialog", { name: "Add Database", exact: true });
    await expect(databaseDialog.getByRole("button", { name: "Install" }).first()).toBeVisible();
    // Five catalog databases since 2026-12-05. Cards keep their own height (the reference card is
    // much taller), so only the first row's horizontal gap is measured.
    await expect(databaseDialog.locator(".mantine-SimpleGrid-root:visible > *")).toHaveCount(5);
    await expectCardGap(databaseDialog.locator(".mantine-SimpleGrid-root:visible"), 3);
});

test("accounts-puzzles-engines: add engine download catalog", async ({
    page,
    mockScenario,
    capture,
    assertNoHorizontalOverflow,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem("font-size", "100");
    });
    // The engine catalog is bundled; mock its native signature check, the CPU-capability query and idle progress.
    await mockScenario({
        commands: {
            is_bmi2_compatible: { result: false },
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
        },
    });
    await page.goto("/engines");
    await page.getByRole("button", { name: "Add New", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add Engine", exact: true });
    for (const name of ["Download", "Cloud", "Your own engine"])
        await expect(dialog.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(
        dialog.getByRole("button", { name: "Install", exact: true }).first(),
    ).toBeVisible();
    await expect(dialog).toHaveScreenshot("engine-add-catalog.png");
    // The action of every card in a row sits at the same height, whatever the text above it:
    // the first card of each grid gets 60px more content, and the row's actions must still line up.
    for (const grid of [
        dialog.locator(".mantine-SimpleGrid-root").first(),
        dialog.locator(".mantine-SimpleGrid-root").nth(1),
    ]) {
        const row = await grid.evaluate((element) => {
            const filler = document.createElement("div");
            filler.style.height = "60px";
            element.children[0].querySelector("p")!.after(filler);
            const cards = Array.from(element.children, (card) => ({
                top: Math.round(card.getBoundingClientRect().top),
                action: Math.round(card.querySelector("button")!.getBoundingClientRect().top),
            }));
            filler.remove();
            return cards.filter((card) => card.top === cards[0].top).map((card) => card.action);
        });
        expect(row.length).toBeGreaterThan(1);
        expect(new Set(row).size).toBe(1);
    }

    const transferCommands = {
        is_bmi2_compatible: { result: false },
        verify_signed_bytes: { result: null },
        get_progress: { result: null },
        prepare_download: { result: "engine-download-ticket" },
        release_download: { result: null },
        get_engine_workspace: {
            result: {
                root: { id: { id: "engine-root" }, kind: "engineRoot" },
                displayName: "Engines",
            },
        },
        install_engine_workflow: {
            delay: 5000,
            error: {
                tag: "backend-error",
                category: "io",
                message: "Engine configuration failed after transfer",
            },
        },
        clear_progress: {
            error: {
                tag: "backend-error",
                category: "io",
                message: "Progress clear refused",
            },
        },
    } satisfies NonNullable<MockScenario["commands"]>;
    await page.evaluate(
        (commands) => window.__E2E_TAURI__.configure({ commands }),
        transferCommands,
    );
    await dialog.getByRole("button", { name: "Install", exact: true }).first().click();
    await expect
        .poll(() =>
            page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .some(({ command }) => command === "install_engine_workflow"),
            ),
        )
        .toBe(true);
    const progressId = await page.evaluate((commands) => {
        const call = window.__E2E_TAURI__
            .invocations()
            .find(({ command }) => command === "install_engine_workflow")!;
        const { progressId: id } = (call.args as { request: { progressId: string } }).request;
        const succeeded = {
            id,
            generation: "7",
            progress: 100,
            finished: true,
            state: "succeeded",
        };
        window.__E2E_TAURI__.configure({
            commands: { ...commands, get_progress: { result: succeeded } },
        });
        window.__E2E_TAURI__.emit("progress-event", { ...succeeded, cleared: false });
        return id;
    }, transferCommands);
    const finalizing = dialog.getByRole("button", { name: /Extracting/ });
    await expect(finalizing).toBeDisabled();
    await expect(finalizing.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
    await capture("engine-add-active-finalization");
    await assertCatalogActionReachable(
        finalizing,
        dialog.getByRole("button", { name: "Cancel", exact: true }),
    );
    await assertNoHorizontalOverflow();
    await expect(
        page.getByText("The action could not be completed. Please try again.", { exact: true }),
    ).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(
                () =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter(({ command }) => command === "clear_progress").length,
            ),
        )
        .toBe(1);
    const install = dialog.getByRole("button", { name: "Install", exact: true }).first();
    await expect(install).toBeEnabled();
    await expect(install.getByRole("progressbar")).toHaveCount(0);
    await expect(dialog.getByRole("progressbar")).toHaveCount(0);
    await capture("engine-add-failed-cleanup-idle");
    const readsBeforeReopen = await page.evaluate(
        (id) =>
            window.__E2E_TAURI__
                .invocations()
                .filter(
                    (call) =>
                        call.command === "get_progress" && (call.args as { id: string }).id === id,
                ).length,
        progressId,
    );
    await dialog.getByRole("button", { name: "Close dialog", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await page.getByRole("button", { name: "Add New", exact: true }).click();
    await expect
        .poll(() =>
            page.evaluate(
                (id) =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter(
                            (call) =>
                                call.command === "get_progress" &&
                                (call.args as { id: string }).id === id,
                        ).length,
                progressId,
            ),
        )
        .toBeGreaterThan(readsBeforeReopen);
    await expect(dialog).toHaveCSS("opacity", "1");
    await expect(install).toBeEnabled();
    await expect(install.getByRole("progressbar")).toHaveCount(0);
    await expect(dialog.getByRole("progressbar")).toHaveCount(0);
    await capture("engine-add-reopened-idle");
});

test("accounts-puzzles-engines: retained failed engine download has no partial fill", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            is_bmi2_compatible: { result: false },
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
        },
    });
    await page.goto("/engines");
    await page.getByRole("button", { name: "Add New", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add Engine", exact: true });
    const install = dialog.getByRole("button", { name: "Install", exact: true }).first();
    await expect(install).toBeEnabled();
    await expect
        .poll(() =>
            page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .some(({ command }) => command === "get_progress"),
            ),
        )
        .toBe(true);
    await page.evaluate(() => {
        const call = window.__E2E_TAURI__
            .invocations()
            .find(({ command }) => command === "get_progress")!;
        const { id } = call.args as { id: string };
        window.__E2E_TAURI__.emit("progress-event", {
            id,
            generation: "7",
            state: "running",
            progress: 37,
            finished: false,
            cleared: false,
        });
    });
    await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "37");
    await page.evaluate(() => {
        const call = window.__E2E_TAURI__
            .invocations()
            .find(({ command }) => command === "get_progress")!;
        const { id } = call.args as { id: string };
        window.__E2E_TAURI__.emit("progress-event", {
            id,
            generation: "7",
            state: "failed",
            progress: 37,
            finished: true,
            cleared: false,
        });
    });
    await expect(install).toBeEnabled();
    await expect(install.getByRole("progressbar")).toHaveCount(0);
    await expect(dialog.getByRole("progressbar")).toHaveCount(0);
});

for (const kind of ["add", "upgrade"] as const) {
    test(`accounts-puzzles-engines: ${kind} completion recovers after a real page reload without reseeding`, async ({
        page,
        mockScenario,
        capture,
    }) => {
        const old = {
            type: "local",
            id: "reload-target",
            legacyAssessment: null,
            name: "Original Engine",
            version: "1",
            handle: { id: { id: "original-binary" }, kind: "engine" },
            // The name its program reported, so the user never edited it and the upgrade renames it.
            filename: "Original Engine",
            settings: [],
        };
        const seed = {
            engines: serializeStorageValue(kind === "upgrade" ? [old] : []),
            player: serializeStorageValue({
                type: "engine",
                engine: old,
                go: { t: "Depth", c: 12 },
            }),
        };
        await page.addInitScript(
            ({ kind, seed }) => {
                if (sessionStorage.getItem("__E2E_RELOAD_ENGINE_SEEDED__")) return;
                sessionStorage.setItem("__E2E_RELOAD_ENGINE_SEEDED__", "1");
                localStorage.setItem("engines", seed.engines);
                localStorage.setItem("font-size", "100");
                if (kind === "upgrade")
                    for (const key of ["game-player1-settings", "game-player2-settings"])
                        localStorage.setItem(key, seed.player);
            },
            { kind, seed },
        );
        await mockScenario({
            commands: {
                is_bmi2_compatible: { result: false },
                verify_signed_bytes: { result: null },
                get_progress: { result: null },
                clear_progress: { result: "1" },
                file_exists: { result: true },
                prepare_download: { result: "reload-engine-ticket" },
                release_download: { result: null },
                get_engine_workspace: {
                    result: {
                        root: { id: { id: "engine-root" }, kind: "engineRoot" },
                        displayName: "Engines",
                    },
                },
                install_engine_workflow: {
                    engineInstall: true,
                    result: {
                        handle: { id: { id: "recovered-binary" }, kind: "engine" },
                        filename: "new",
                        config: { name: "Recovered Engine", options: [] },
                    },
                },
            },
        });
        await page.goto(kind === "upgrade" ? "/engines?selected=0" : "/engines");
        await page
            .getByRole("button", {
                name: kind === "upgrade" ? "Change engine program" : "Add New",
                exact: true,
            })
            .click();
        const dialog = page.getByRole("dialog", {
            name: kind === "upgrade" ? "Change engine program" : "Add Engine",
            exact: true,
        });
        await expect(
            dialog.getByRole("button", { name: "Install", exact: true }).first(),
        ).toBeVisible();
        await page.evaluate(
            (key) => {
                const original = Storage.prototype.setItem;
                Storage.prototype.setItem = function (name, value) {
                    if (name === key)
                        throw new DOMException("completion owner refused", "QuotaExceededError");
                    original.call(this, name, value);
                };
            },
            kind === "upgrade" ? "game-player2-settings" : "engines",
        );
        await dialog.getByRole("button", { name: "Install", exact: true }).first().click();
        await expect(page.locator(".mantine-Notification-root").first()).toBeVisible();
        await expect(
            dialog.getByRole("button", { name: "Install", exact: true }).first(),
        ).toBeEnabled();
        const retained = await page.evaluate(
            () =>
                JSON.parse(sessionStorage.getItem("__E2E_ENGINE_COMPLETIONS__") ?? "[]") as {
                    id: string;
                    request: { intent: { engine_id: string } };
                }[],
        );
        expect(retained).toHaveLength(1);
        await expectNotificationSettled(page.locator(".mantine-Notification-root").last());
        await capture(`engine-${kind}-reload-error-retry`);
        await preserveStorageForReload(page);
        await expect
            .poll(async () => {
                const raw = await page.evaluate(() => localStorage.getItem("engines"));
                return raw && (decodeCompressedOrJson(raw) as { value: unknown }).value;
            })
            .toMatchObject([
                {
                    id: retained[0].request.intent.engine_id,
                    handle: { id: { id: "recovered-binary" } },
                },
            ]);
        await expect
            .poll(() => page.evaluate(() => sessionStorage.getItem("__E2E_ENGINE_COMPLETIONS__")))
            .toBe("[]");
        const name = page.getByRole("textbox", { name: "Name", exact: true });
        if (kind === "add") await page.getByRole("button", { name: /new ELO/ }).click();
        await expect(name).toBeVisible();
        if (kind === "upgrade") {
            await expect(name).toHaveValue("Recovered Engine");
            for (const key of ["game-player1-settings", "game-player2-settings"]) {
                const raw = await page.evaluate((key) => localStorage.getItem(key), key);
                expect((decodeCompressedOrJson(raw!) as { value: unknown }).value).toMatchObject({
                    engine: {
                        id: old.id,
                        name: "Recovered Engine",
                        handle: { id: { id: "recovered-binary" } },
                    },
                });
            }
        }
        expect(
            await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter(({ command }) => command === "install_engine_workflow"),
            ),
        ).toEqual([]);
        await capture(`engine-${kind}-reload-recovered`);
    });
}

test("accounts-puzzles-engines: local engine validation is visible before any native issuance", async ({
    page,
    mockScenario,
    capture,
}) => {
    // The engine catalog is bundled; mock its native signature check and CPU-capability query.
    await mockScenario({
        commands: {
            is_bmi2_compatible: { result: false },
            verify_signed_bytes: { result: null },
        },
    });
    await page.goto("/engines");
    await page.getByRole("button", { name: "Add New", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add Engine", exact: true });
    await dialog.getByRole("button", { name: "Add engine from file…", exact: true }).click();
    await expect(
        dialog.getByRole("button", { name: "Image file Select", exact: true }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(dialog.getByText("Name is required", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Path is required", { exact: true })).toBeVisible();
    // The Add click scrolls the modal content to reveal the button, and where that scroll
    // settles varies between runs (f-20261011-07). Capture the validation state from the top.
    const content = page.locator(".mantine-Modal-content");
    await content.evaluate((element) => element.scrollTo({ top: 0 }));
    await expect.poll(() => content.evaluate((element) => element.scrollTop)).toBe(0);
    const issuance = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) =>
                ["issue_engine_binary", "issue_engine_image", "issue_engine_resource"].includes(
                    command,
                ),
            ),
    );
    expect(issuance).toEqual([]);
    await capture("engine-local-validation");
    await expect(dialog).toHaveScreenshot("engine-local-validation.png");
});

test("accounts-puzzles-engines: navigates empty account, puzzle, and engine states", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
    capture,
}) => {
    // The puzzle catalog is bundled; only its native signature check is mocked.
    await mockScenario({ commands: { verify_signed_bytes: { result: null } } });
    await page.goto("/accounts");
    await expect(page.getByRole("button", { name: /add account/i })).toBeVisible();
    await page.getByRole("button", { name: /add account/i }).click();
    const accountDialog = page.getByRole("dialog", { name: /add account/i });
    await expect(accountDialog.getByLabel(/username/i)).toBeVisible();
    await accountDialog.getByRole("button", { name: /close/i }).click();

    await goToEngines(page);
    await expect(page.getByRole("heading", { name: /engines/i })).toBeVisible();
    await expect(page.getByText(/no engines installed/i)).toBeVisible();

    await goToBoards(page);
    await page.getByRole("button", { name: /^puzzles$/i }).click();
    await expect(page.getByText(/puzzle training/i)).toBeVisible();
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await page.mouse.move(0, 0);
    await capture("accounts-puzzles-engines");
    await expect(page).toHaveScreenshot("accounts-puzzles-engines.png", { fullPage: true });
});

async function openTestPuzzle(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    options: {
        databaseId: string;
        databaseName: string;
        fontScale?: number;
        eraseDrawablesOnClick?: boolean;
    },
) {
    await page.addInitScript(({ databaseId, fontScale, eraseDrawablesOnClick }) => {
        if (fontScale !== undefined) localStorage.setItem("font-size", String(fontScale));
        localStorage.setItem("puzzle-db", JSON.stringify({ id: databaseId }));
        localStorage.setItem("track-puzzle-time", "false");
        if (eraseDrawablesOnClick === false)
            localStorage.setItem("erase-drawables-on-click", "false");
    }, options);
    await mockScenario({
        commands: {
            ...puzzleDatabaseCommands(options.databaseId, options.databaseName),
            get_puzzle: {
                result: {
                    id: 7,
                    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1",
                    moves: "e7e5 g1f3 b8c6 b1c3",
                    rating: 1200,
                    rating_deviation: 50,
                    popularity: 1,
                    nb_plays: 1,
                },
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    await page.getByRole("button", { name: "New Puzzle", exact: true }).click();
}

test.describe("stacked puzzle geometry", () => {
    test.use({ viewport: { width: 320, height: 720 } });

    test("accounts-puzzles-engines: puzzle board fills its narrow tile at 200%", async ({
        page,
        mockScenario,
    }) => {
        await openTestPuzzle(page, mockScenario, {
            databaseId: "geometry-puzzles",
            databaseName: "Geometry",
            fontScale: 200,
        });
        await expect(
            page.getByRole("button", { name: "Challenge 1: incomplete", exact: true }),
        ).toBeVisible();
        await expect(page.locator('[data-board-layout="stacked"]')).toHaveCount(1);
        await expect(page.locator("html")).toHaveCSS("font-size", "32px");
        // PuzzleBoard's ResizeObserver sizes the square from its tile height.
        await expect
            .poll(async () => {
                return page.locator("#left cg-board").evaluate((board) => {
                    const tile = document.getElementById("left")!;
                    return board.getBoundingClientRect().width / tile.clientWidth;
                });
            })
            .toBeGreaterThanOrEqual(0.9);
        const geometry = await page.locator("#left").evaluate((tile) => {
            const style = getComputedStyle(tile);
            const square = tile.querySelector("cg-board")!.getBoundingClientRect();
            const innerWidth =
                tile.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            const innerHeight =
                tile.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
            return {
                innerWidth,
                innerHeight,
                squareWidth: square.width,
                squareHeight: square.height,
                emptySpace: Math.max(0, innerHeight - square.height),
                rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
                scrollWidth: document.documentElement.scrollWidth,
                viewport: window.innerWidth,
                tileScrollWidth: tile.scrollWidth,
                tileClientWidth: tile.clientWidth,
            };
        });
        console.log(`320x720/200% puzzle geometry ${JSON.stringify(geometry)}`);
        expect(geometry.squareWidth).toBeGreaterThanOrEqual(geometry.innerWidth * 0.9);
        expect(Math.abs(geometry.squareWidth - geometry.squareHeight)).toBeLessThanOrEqual(1);
        expect(geometry.squareHeight).toBeLessThanOrEqual(geometry.innerHeight + 1);
        expect(geometry.emptySpace).toBeLessThanOrEqual(geometry.rootFont);
        expect(geometry.tileScrollWidth).toBeLessThanOrEqual(geometry.tileClientWidth);
        expect(geometry.scrollWidth).toBe(geometry.viewport);
    });
});

for (const erase of [true, false]) {
    test(`accounts-puzzles-engines: puzzle marks survive progressive hints, toggle and honor erase ${erase}`, async ({
        page,
        mockScenario,
        capture,
    }) => {
        await openTestPuzzle(page, mockScenario, {
            databaseId: "drawing-puzzles",
            databaseName: "Drawings",
            eraseDrawablesOnClick: erase,
        });
        const board = page.locator("cg-board").first();
        await expect(
            page.getByRole("button", { name: "Challenge 1: incomplete", exact: true }),
        ).toBeVisible();
        const svg = page.locator(".cg-wrap svg.cg-shapes").first();
        const squareMarks = svg.locator("g[cgHash] rect.cg-square-mark");
        const arrows = svg.locator("g[cgHash] line");
        await drawMark(page, board, "c4");
        await expect(squareMarks).toHaveCount(1);
        await drawMark(page, board, "d4");
        await expect(squareMarks).toHaveCount(2);
        const retainedMark = await squareMarks.last().getAttribute("x");
        await drawMark(page, board, "a3", "a5");
        await expect(arrows).toHaveCount(1);
        const retainedArrow = await arrows.getAttribute("x1");
        const hint = page.getByRole("button", { name: "Get a Hint", exact: true });
        await hint.click();
        await expect(squareMarks).toHaveCount(3);
        await expect(arrows).toHaveCount(1);
        await capture(`puzzle-user-marks-with-hint-erase-${erase}`);
        await hint.click();
        await expect(squareMarks).toHaveCount(2);
        await expect(arrows).toHaveCount(2);
        await hint.click();
        await expect(squareMarks).toHaveCount(2);
        await expect(arrows).toHaveCount(1);
        await expect(arrows).toHaveAttribute("x1", retainedArrow!);
        await drawMark(page, board, "c4");
        await expect(squareMarks).toHaveCount(1);
        await expect(squareMarks).toHaveAttribute("x", retainedMark!);
        await drawMark(page, board, "a3", "a5");
        await expect(arrows).toHaveCount(0);
        await drawMark(page, board, "b3", "b5");
        await expect(arrows).toHaveCount(1);
        await board.click();
        await expect(squareMarks).toHaveCount(erase ? 0 : 1);
        await expect(arrows).toHaveCount(erase ? 0 : 1);
        if (!erase) {
            await drawMark(page, board, "d4");
            await expect(squareMarks).toHaveCount(0);
            await expect(arrows).toHaveCount(1);
        }
    });
}

test("accounts-puzzles-engines: puzzle moves by click and by drag keep the drawings of the positions they leave", async ({
    page,
    mockScenario,
}) => {
    await page.addInitScript(() => localStorage.setItem("puzzle-jump-immediately", "false"));
    await openTestPuzzle(page, mockScenario, {
        databaseId: "drawing-puzzles",
        databaseName: "Drawings",
    });
    const board = page.locator("cg-board").first();
    await expect(
        page.getByRole("button", { name: "Challenge 1: incomplete", exact: true }),
    ).toBeVisible();
    const arrows = page.locator(".cg-wrap svg.cg-shapes g[cgHash] line");
    const tab = (await activeWorkspaceTab(page))!;
    const key = tab.treeKey ?? tab.value;
    // The puzzle's moves so far, as the number of drawings on each position.
    const drawingsPerPosition = async () => {
        const stored = await page.evaluate((key) => sessionStorage.getItem(key), key);
        const { state } = deserializeStorageValue<{ state: TreeState }>(stored!)!;
        const counts: number[] = [];
        for (let node = state.root; node; node = node.children[0]) counts.push(node.shapes.length);
        return counts;
    };

    await expect.poll(drawingsPerPosition).toEqual([0, 0]);
    await drawMark(page, board, "a3", "a5");
    await expect(arrows).toHaveCount(1);
    // The puzzle answers this move with 2...Nc6 by itself.
    await playBoardMove(page, board, "g1", "f3");
    await expect.poll(drawingsPerPosition).toEqual([0, 1, 0, 0]);
    await drawMark(page, board, "h3", "h5");
    await expect(arrows).toHaveCount(1);
    await dragBoard(page, board, "b1", "c3", "left");
    await expect.poll(drawingsPerPosition).toEqual([0, 1, 0, 1, 0]);
});

test("accounts-puzzles-engines: selected puzzle B survives reload, refused admission retries and close reclaims its keys", async ({
    page,
    mockScenario,
    capture,
}) => {
    const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";
    const row = { id: 7, fen, rating: 1200, rating_deviation: 50, popularity: 1, nb_plays: 1 };
    const a = { ...row, moves: "e7e6 d2d4" };
    const b = { ...row, moves: "e7e5 g1f3 b8c6 b1c3" };
    await page.addInitScript(() => {
        localStorage.setItem("font-size", "100");
        localStorage.setItem("puzzle-db", JSON.stringify({ id: "session-puzzles" }));
        localStorage.setItem("track-puzzle-time", "false");
        localStorage.setItem("puzzle-jump-immediately", "false");
    });
    await mockScenario({
        commands: {
            ...puzzleDatabaseCommands("session-puzzles", "Session", 2),
            get_puzzle: { results: [a, b], result: b },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const next = page.getByRole("button", { name: "New Puzzle", exact: true });
    await expect(next).toBeEnabled();
    await next.click();
    await expect(
        page.getByRole("button", { name: "Challenge 1: incomplete", exact: true }),
    ).toBeVisible();
    await next.click();
    await expect(
        page.getByRole("button", { name: "Challenge 2: incomplete", exact: true }),
    ).toBeVisible();
    const tab = (await activeWorkspaceTab(page))!;
    const key = tab.treeKey ?? tab.value;
    const read = async () =>
        deserializeStorageValue<{ state: TreeState }>(
            (await page.evaluate((key) => sessionStorage.getItem(key), key))!,
        )!.state;
    const savedSession = (await read()).puzzleSession;
    expect(savedSession).toMatchObject({
        version: 1,
        attempts: [
            { puzzle: { moves: a.moves.split(" ") } },
            { puzzle: { moves: b.moves.split(" ") } },
        ],
        selectedAttemptId: expect.any(String),
    });
    const selectedB = savedSession!.selectedAttemptId;
    await playBoardMove(page, page.locator("cg-board"), "g1", "f3");
    await expect.poll(async () => (await read()).position.length).toBe(3);
    const progress = await read();
    await capture("puzzle-session-b-progress");
    await preserveStorageForReload(page);
    await expect(next).toBeEnabled();
    await expect(
        page.getByRole("button", { name: "Challenge 2: incomplete", exact: true }),
    ).toBeVisible();
    expect((await read()).puzzleSession!.selectedAttemptId).toBe(selectedB);
    expect((await read()).position).toEqual(progress.position);
    expect((await read()).root).toEqual(progress.root);
    await capture("puzzle-session-b-reloaded");
    const sourceBytes = await page.evaluate((key) => sessionStorage.getItem(key), key);
    await openWorkspaceTabActions(page);
    await page.getByRole("menuitem", { name: "Duplicate tab", exact: true }).click();
    const copy = (await activeWorkspaceTab(page))!;
    expect(copy.value).not.toBe(tab.value);
    const copyKey = copy.treeKey ?? copy.value;
    const readCopy = async () =>
        deserializeStorageValue<{ state: TreeState }>(
            (await page.evaluate((key) => sessionStorage.getItem(key), copyKey))!,
        )!.state;
    const copiedSession = (await readCopy()).puzzleSession;
    expect(copiedSession).toMatchObject({ version: 1, selectedAttemptId: selectedB });
    expect(copiedSession).toEqual(progress.puzzleSession);
    expect((await readCopy()).puzzleSession!.selectedAttemptId).toBe(selectedB);
    expect((await readCopy()).root).toEqual(progress.root);
    expect((await readCopy()).position).toEqual(progress.position);
    await capture("puzzle-session-independent-copy");
    const copyBytes = await page.evaluate((key) => sessionStorage.getItem(key), copyKey);
    await refusePuzzleStorage(page, copyKey);
    await playBoardMove(page, page.locator("cg-board"), "b1", "c3");
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeVisible();
    expect(await page.evaluate((key) => sessionStorage.getItem(key), copyKey)).toBe(copyBytes);
    expect((await readCopy()).puzzleSession!.attempts[1].puzzle.completion).toBe("incomplete");
    expect(await page.evaluate((key) => sessionStorage.getItem(key), key)).toBe(sourceBytes);
    await capture("puzzle-session-completion-refused-retry");
    await restorePuzzleStorage(page);
    await retry.click();
    await expect(retry).not.toBeVisible();
    await expect
        .poll(async () => (await readCopy()).puzzleSession!.attempts[1].puzzle.completion)
        .toBe("correct");
    expect((await readCopy()).puzzleSession!.selectedAttemptId).toBe(selectedB);
    expect((await readCopy()).position.length).toBe(4);
    expect((await read()).puzzleSession!.attempts[1].puzzle.completion).toBe("incomplete");
    expect((await read()).position).toEqual(progress.position);
    expect(await page.evaluate((key) => sessionStorage.getItem(key), key)).toBe(sourceBytes);
    await capture("puzzle-session-completion-retried");
    await closeSelectedWorkspaceTab(page);
    await expect
        .poll(() => page.evaluate((key) => sessionStorage.getItem(key), copyKey))
        .toBeNull();
    expect((await activeWorkspaceTab(page))!.value).toBe(tab.value);
    expect((await read()).root).toEqual(progress.root);
    expect((await read()).puzzleSession!.selectedAttemptId).toBe(selectedB);
    const before = await page.evaluate((key) => sessionStorage.getItem(key), key);
    await refusePuzzleStorage(page, key);
    await next.click();
    await expect(page.getByText(/storage|quota/i).last()).toBeVisible();
    expect(await page.evaluate((key) => sessionStorage.getItem(key), key)).toBe(before);
    expect((await read()).puzzleSession!.selectedAttemptId).toBe(selectedB);
    await capture("puzzle-session-save-refused");
    await restorePuzzleStorage(page);
    await next.click();
    await expect(
        page.getByRole("button", { name: "Challenge 3: incomplete", exact: true }),
    ).toBeVisible();
    expect((await read()).puzzleSession!.selectedAttemptId).not.toBe(selectedB);
    await capture("puzzle-session-save-retried");
    await page.evaluate((logical) => sessionStorage.setItem(`${logical}-puzzles`, "[]"), tab.value);
    await closeSelectedWorkspaceTab(page);
    await expect.poll(() => page.evaluate((key) => sessionStorage.getItem(key), key)).toBeNull();
    expect(
        await page.evaluate((logical) => sessionStorage.getItem(`${logical}-puzzles`), tab.value),
    ).toBeNull();
    await capture("puzzle-session-closed-keys-reclaimed");
});

test("accounts-puzzles-engines: moves the current marker with navigation", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: {} });
    await page.goto("/");

    const library = page.getByRole("link", { name: "Library", exact: true });
    const current = () => page.locator("header [aria-current='page']");

    await goToAccounts(page);
    await expect(page).toHaveURL("/accounts");
    await expect(current()).toContainText("Accounts");

    await goToEngines(page);
    await expect(page).toHaveURL("/engines");
    await expect(current()).toContainText("Engines");

    await goToLibrary(page);
    await expect(page).toHaveURL("/library");
    await expect(library).toHaveAttribute("aria-current", "page");

    await goToSettings(page);
    await expect(page).toHaveURL("/settings");
    await expect(current()).toContainText("Settings");

    await goToBoards(page);
    await expect(page).toHaveURL("/");
    await expect(page.locator("header [role='tab'][aria-selected='true']")).toHaveCount(1);
    await expect(library).not.toHaveAttribute("aria-current", "page");
});
