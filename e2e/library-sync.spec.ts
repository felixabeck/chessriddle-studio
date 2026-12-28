import type {
    LibrarySyncFile,
    LibrarySyncRemoteFile,
    LibrarySyncSnapshot,
    LibrarySyncState,
} from "../src/bindings/generated";
import {
    assertButtonGlyphsUnclipped,
    assertNothingClipped,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    librarySyncCommands,
    scrollbarFreeScreenshot,
    test,
    waitForFontsSettled,
    waitForTransitionsSettled,
} from "./fixtures";

const ws = filesWorkspaceFixture.workspace;

const syncOffFiles: LibrarySyncFile[] = [
    {
        handle: { id: { id: "sync-file-1" }, kind: "fileWorkspace" },
        name: "Najdorf Repertoire",
        folderLabel: "Openings",
        selected: true,
        status: { kind: "pending" },
    },
    {
        handle: { id: { id: "sync-file-2" }, kind: "fileWorkspace" },
        name: "Mega Archive",
        folderLabel: "",
        selected: true,
        status: { kind: "tooLarge" },
    },
    {
        handle: { id: { id: "sync-db-1" }, kind: "database" },
        name: "Club Games",
        folderLabel: "",
        selected: false,
        status: { kind: "tooManyGames" },
    },
];

const syncOnFiles: LibrarySyncFile[] = [
    {
        handle: { id: { id: "sync-file-1" }, kind: "fileWorkspace" },
        name: "Najdorf Repertoire",
        folderLabel: "Openings",
        selected: true,
        status: { kind: "synced" },
    },
    {
        handle: { id: { id: "sync-file-2" }, kind: "fileWorkspace" },
        name: "Annotated Blitz",
        folderLabel: "",
        selected: true,
        status: {
            kind: "invalidPgn",
            gameNumber: 3,
            problem: "illegalMove",
            header: {
                white: "Müller",
                black: "Beck",
                event: "Club championship",
                date: "2026.10.12",
                round: "3",
            },
        },
    },
    {
        handle: { id: { id: "sync-file-3" }, kind: "fileWorkspace" },
        name: "Scratch Notes",
        folderLabel: "",
        selected: false,
        status: { kind: "notSelected" },
    },
];

function snapshot(
    revision: number,
    state: LibrarySyncState,
    files: LibrarySyncFile[] = [],
    available = true,
    active = state.status !== "off",
    remoteFiles: LibrarySyncRemoteFile[] = [],
): LibrarySyncSnapshot {
    return {
        workspace: ws,
        revision,
        available,
        active,
        state,
        files,
        remoteFiles,
    };
}

test("library-sync: action button states, sync-off and sync-on dialog modes, and snapshots", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    const baseFilesCommands = filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]]);
    await mockScenario({
        commands: {
            ...baseFilesCommands,
            ...librarySyncCommands({
                snapshot: {
                    result: snapshot(1, { status: "off" }, syncOffFiles, true, false),
                },
                turnOn: {
                    result: snapshot(
                        2,
                        { status: "syncing", done: 1, total: 2 },
                        [
                            { ...syncOnFiles[0] },
                            {
                                handle: syncOffFiles[1].handle,
                                name: "Mega Archive",
                                folderLabel: "",
                                selected: false,
                                status: { kind: "notSelected" },
                            },
                        ],
                        true,
                        true,
                    ),
                },
                setFileSelected: {
                    result: snapshot(4, { status: "synced" }, [syncOnFiles[0]], true, true),
                },
                syncNow: {
                    result: snapshot(5, { status: "synced" }, [syncOnFiles[0]], true, true),
                },
                turnOff: {
                    result: snapshot(6, { status: "off" }, syncOffFiles, true, false),
                },
            }),
        },
    });

    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();

    const actionRow = page.getByRole("group", { name: "Add New" });
    const syncButton = actionRow.getByRole("button", { name: /Sync with ChessRiddle/ });
    await expect(syncButton).toBeVisible();
    await expect(syncButton).toContainText("Off");
    await waitForFontsSettled(page);
    await waitForTransitionsSettled(page);
    await assertButtonGlyphsUnclipped(syncButton);
    await expect(actionRow).toHaveScreenshot("library-sync-row-off.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Open sync-off dialog and capture snapshot.
    await syncButton.click();
    const dialog = page.getByRole("dialog", { name: "Sync with ChessRiddle" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Selected PGN files and game databases")).toBeVisible();
    await expect(
        dialog.getByText("100 files, 5 MB, 40,000 moves and 5,000 games per file"),
    ).toBeVisible();
    await expect(dialog.getByText("Too large", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /Club Games/ })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /Club Games/ })).not.toBeChecked();
    await expect(dialog.getByText("Too many games", { exact: true })).toBeVisible();
    await assertAccessible();
    await assertNoHorizontalOverflow();
    await waitForTransitionsSettled(page);
    await expect(dialog).toHaveScreenshot("library-sync-dialog-off.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Deselect Mega Archive and turn on sync -> transitions to syncing.
    await dialog.getByRole("checkbox", { name: /Mega Archive/ }).click();
    await dialog.getByRole("button", { name: "Turn on sync", exact: true }).click();
    await expect(dialog.getByText("Syncing 1 of 2…")).toBeVisible();
    await dialog.getByRole("button", { name: "Close dialog" }).click();
    await expect(dialog).toHaveCount(0);

    await expect(syncButton).toContainText("1 of 2");
    await waitForTransitionsSettled(page);
    await expect(actionRow).toHaveScreenshot("library-sync-row-syncing.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Push event for attention state with per-file errors.
    const attentionSnap = snapshot(3, { status: "attention", count: 1 }, syncOnFiles, true, true);
    const toggledSnap = snapshot(
        4,
        { status: "attention", count: 1 },
        [
            syncOnFiles[0],
            syncOnFiles[1],
            { ...syncOnFiles[2], selected: true, status: { kind: "pending" } },
        ],
        true,
        true,
    );
    const syncedSnap = snapshot(
        5,
        { status: "synced" },
        [
            syncOnFiles[0],
            syncOnFiles[1],
            { ...syncOnFiles[2], selected: true, status: { kind: "synced" } },
        ],
        true,
        true,
    );
    await page.evaluate(
        ({ nextSnap, toggled, synced, base }) => {
            window.__E2E_TAURI__.configure({
                commands: {
                    ...base,
                    library_sync_snapshot: { result: nextSnap },
                    library_sync_set_file_selected: { result: toggled },
                    library_sync_now: { result: synced },
                    library_sync_turn_off: {
                        result: {
                            workspace: nextSnap.workspace,
                            revision: 6,
                            available: true,
                            active: true,
                            state: { status: "removing", done: 1, total: 3 },
                            files: [],
                        },
                    },
                },
            });
        },
        {
            nextSnap: attentionSnap,
            toggled: toggledSnap,
            synced: syncedSnap,
            base: baseFilesCommands,
        },
    );
    await emitTauriEvent({
        event: "library-sync-changed",
        payload: { revision: 3, writtenDatabases: [], writtenWorkspace: null, writtenFiles: [] },
    });
    await expect(syncButton).toContainText("1 file not synced");
    await waitForTransitionsSettled(page);
    await expect(actionRow).toHaveScreenshot("library-sync-row-attention.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await syncButton.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Game 3 could not be read", { exact: true })).toBeVisible();
    await expect(
        dialog.getByText("Müller – Beck, Club championship, 2026.10.12, Round 3 · Illegal move", {
            exact: true,
        }),
    ).toBeVisible();
    await assertAccessible();
    await waitForTransitionsSettled(page);
    await expect(dialog).toHaveScreenshot("library-sync-dialog-on.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Toggle a file checkbox and click "Sync now", asserting both native command invocations.
    await dialog.getByRole("checkbox", { name: /Scratch Notes/ }).click();
    await expect(dialog.getByText("Waiting", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Sync now", exact: true }).click();
    await expect(dialog.getByText("All selected files are synced.")).toBeVisible();

    const syncInvocations = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(
                ({ command }) =>
                    command === "library_sync_set_file_selected" || command === "library_sync_now",
            ),
    );
    expect(syncInvocations.map(({ command }) => command)).toEqual([
        "library_sync_set_file_selected",
        "library_sync_now",
    ]);

    // Turn off with remove -> enters removing mode.
    await dialog.getByRole("button", { name: "Turn off sync", exact: true }).click();
    const keepRadio = dialog.getByRole("radio", { name: /Keep files on ChessRiddle/ });
    await expect(keepRadio).toBeChecked();
    await dialog.getByRole("radio", { name: /Remove synced files/ }).click();
    await dialog.getByRole("button", { name: "Turn off sync", exact: true }).click();
    await expect(
        dialog.getByText("Removing synced files from ChessRiddle (1 of 3)…"),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Sync now" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close dialog" }).click();

    // Check failure button states: signInNeeded, then unavailable (hides button).
    await page.evaluate(
        ({ nextSnap, base }) => {
            window.__E2E_TAURI__.configure({
                commands: {
                    ...base,
                    library_sync_snapshot: { result: nextSnap },
                },
            });
        },
        {
            nextSnap: snapshot(7, { status: "signInNeeded" }, [], true, true),
            base: baseFilesCommands,
        },
    );
    await emitTauriEvent({
        event: "library-sync-changed",
        payload: { revision: 7, writtenDatabases: [], writtenWorkspace: null, writtenFiles: [] },
    });
    await expect(syncButton).toContainText("Sign in again");
    await waitForTransitionsSettled(page);
    await expect(actionRow).toHaveScreenshot("library-sync-row-signin.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await page.evaluate(
        ({ nextSnap, base }) => {
            window.__E2E_TAURI__.configure({
                commands: {
                    ...base,
                    library_sync_snapshot: { result: nextSnap },
                },
            });
        },
        { nextSnap: snapshot(8, { status: "off" }, [], false, false), base: baseFilesCommands },
    );
    await emitTauriEvent({
        event: "library-sync-changed",
        payload: { revision: 8, writtenDatabases: [], writtenWorkspace: null, writtenFiles: [] },
    });
    await expect(syncButton).toHaveCount(0);
});

test("library-sync: dialog fits narrow 200% dark viewport without clipping or overflow", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    const longFiles: LibrarySyncFile[] = [
        {
            handle: { id: { id: "narrow-file-1" }, kind: "fileWorkspace" },
            name: "Sicilian_Najdorf_Poisoned_Pawn_Deep_Repertoire_2026",
            folderLabel: "TournamentPreparation/ClassicalOpenings",
            selected: true,
            status: { kind: "synced" },
        },
        {
            handle: { id: { id: "narrow-file-2" }, kind: "fileWorkspace" },
            name: "AnnotatedClubChampionshipEndgamesAndTactics",
            folderLabel: "",
            selected: true,
            status: {
                kind: "invalidPgn",
                gameNumber: 12,
                problem: "invalidPosition",
                header: {
                    white: "Vachier-Lagrave_Maxime_Extremely_Long_Name",
                    black: "Nepomniachtchi_Ian_Alexandrovich_Long",
                    event: "Interregional_Club_Championship_Final_Stage",
                    date: "2026.10.12",
                    round: "12.3",
                },
            },
        },
    ];

    await mockScenario({
        commands: filesWorkspaceCommands(
            [[filesWorkspaceFixture.pgnFile]],
            librarySyncCommands({
                snapshot: {
                    result: snapshot(1, { status: "attention", count: 1 }, longFiles, true, true),
                },
            }),
        ),
    });

    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();

    const syncButton = page.getByRole("button", { name: /Sync with ChessRiddle/ });
    await expect(syncButton).toContainText("1 file not synced");
    await waitForFontsSettled(page);
    await assertButtonGlyphsUnclipped(syncButton);
    await assertNoHorizontalOverflow();

    await syncButton.click();
    const dialog = page.getByRole("dialog", { name: "Sync with ChessRiddle" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/Sicilian_Najdorf_Poisoned_Pawn/)).toBeVisible();
    await expect(dialog.getByText("Game 12 could not be read", { exact: true })).toBeVisible();
    await expect(dialog.getByText(/Invalid starting position$/)).toBeVisible();
    await assertAccessible();
    await assertNoHorizontalOverflow();
    await assertNothingClipped(dialog, { mode: "reachable" });

    // Open the turn-off keep/remove choice at 320px / 200% dark and verify layout & glyphs.
    await dialog.getByRole("button", { name: "Turn off sync", exact: true }).click();
    await expect(dialog.getByRole("radio", { name: /Keep files on ChessRiddle/ })).toBeChecked();
    await expect(dialog.getByRole("radio", { name: /Remove synced files/ })).toBeVisible();
    await assertButtonGlyphsUnclipped(
        dialog.getByRole("button", { name: "Turn off sync", exact: true }),
    );
    await assertAccessible();
    await assertNoHorizontalOverflow();
    await assertNothingClipped(dialog, { mode: "reachable" });
});

test("library-sync: the choice for a website file that only has the same name", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    const sameName: LibrarySyncFile = {
        handle: { id: { id: "sync-file-5" }, kind: "fileWorkspace" },
        name: "Openings",
        folderLabel: "",
        selected: true,
        status: {
            kind: "conflict",
            serverVersion: 2,
            localSha: "b".repeat(64),
            lastAttempt: null,
            sameName: true,
        },
    };
    await mockScenario({
        commands: filesWorkspaceCommands(
            [[filesWorkspaceFixture.pgnFile]],
            librarySyncCommands({
                snapshot: { result: snapshot(1, { status: "attention", count: 1 }, [sameName]) },
            }),
        ),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await page.getByRole("button", { name: /Sync with ChessRiddle/ }).click();
    const dialog = page.getByRole("dialog", { name: "Sync with ChessRiddle" });
    await expect(dialog.getByText("Same name, different content", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Choose version", exact: true }).click();
    const choice = page.getByRole("dialog", { name: "Same name, different content" });
    await expect(choice.getByText(/If they are different files, choose "Keep both"/)).toBeVisible();
    await assertAccessible();
    await assertNoHorizontalOverflow();
    await waitForFontsSettled(page);
    await waitForTransitionsSettled(page);
    await expect(choice).toHaveScreenshot("library-sync-same-name-choice.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("library-sync: a file removed on another computer is uploaded again or moved to the trash", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    const removed: LibrarySyncFile = {
        handle: filesWorkspaceFixture.pgnFile.handle,
        name: "Openings",
        folderLabel: "",
        selected: true,
        status: { kind: "removedElsewhere" },
    };
    const removedDatabase: LibrarySyncFile = {
        handle: { id: { id: "sync-db-1" }, kind: "database" },
        name: "Club Games",
        folderLabel: "",
        selected: true,
        status: { kind: "removedElsewhere" },
    };
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            trash_workspace_entry: { result: "11111111-1111-4111-8111-111111111111" },
            ...librarySyncCommands({
                snapshot: {
                    result: snapshot(1, { status: "attention", count: 2 }, [
                        removed,
                        removedDatabase,
                    ]),
                },
                setFileSelected: {
                    result: snapshot(2, { status: "attention", count: 1 }, [
                        removed,
                        { ...removedDatabase, status: { kind: "pending" } },
                    ]),
                },
                syncNow: {
                    result: snapshot(3, { status: "synced" }, [
                        { ...removedDatabase, status: { kind: "synced" } },
                    ]),
                },
            }),
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await page.getByRole("button", { name: /Sync with ChessRiddle/ }).click();
    const dialog = page.getByRole("dialog", { name: "Sync with ChessRiddle" });
    await expect(dialog.getByText("Removed on another computer", { exact: true })).toHaveCount(2);
    // Databases have no trash.
    const toTrash = dialog.getByRole("button", { name: "Move to trash", exact: true });
    await expect(toTrash).toHaveCount(1);
    await assertAccessible();
    await assertNoHorizontalOverflow();
    await waitForFontsSettled(page);
    await waitForTransitionsSettled(page);
    await expect(dialog).toHaveScreenshot("library-sync-removed-elsewhere.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await dialog.getByRole("button", { name: "Upload again", exact: true }).last().click();
    await expect(dialog.getByText("Waiting", { exact: true })).toBeVisible();

    await toTrash.click();
    const confirm = page.getByRole("dialog", { name: "Move to trash" });
    await expect(confirm.getByText("Move Openings to trash?", { exact: true })).toBeVisible();
    await assertAccessible();
    await waitForTransitionsSettled(page);
    await page.screenshot({ path: testInfo.outputPath("move-to-trash.png") });
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(dialog.getByText("All selected files are synced.")).toBeVisible();

    const invocations = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) =>
                [
                    "library_sync_set_file_selected",
                    "trash_workspace_entry",
                    "library_sync_now",
                ].includes(command),
            ),
    );
    expect(invocations).toMatchObject([
        {
            command: "library_sync_set_file_selected",
            args: { file: removedDatabase.handle, selected: true },
        },
        { command: "trash_workspace_entry", args: { workspace: ws, entry: removed.handle } },
        { command: "library_sync_now" },
    ]);
});

test("library-sync: files from other devices and the choice for a file changed on two devices", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const conflicted: LibrarySyncFile = {
        handle: { id: { id: "sync-file-4" }, kind: "fileWorkspace" },
        name: "Club Championship",
        folderLabel: "",
        selected: true,
        status: {
            kind: "conflict",
            serverVersion: 4,
            localSha: "a".repeat(64),
            lastAttempt: null,
            sameName: false,
        },
    };
    const remoteFiles: LibrarySyncRemoteFile[] = [
        {
            id: "11111111-1111-4111-8111-111111111111",
            name: "Tournament 2026",
            source: "database",
            status: { kind: "available" },
        },
        {
            id: "22222222-2222-4222-8222-222222222222",
            name: "Endgame Studies",
            source: "file",
            status: { kind: "failed", problem: "corrupt" },
        },
    ];
    const current = snapshot(
        1,
        { status: "attention", count: 1 },
        [conflicted, syncOnFiles[0]],
        true,
        true,
        remoteFiles,
    );
    await mockScenario({
        commands: filesWorkspaceCommands(
            [[filesWorkspaceFixture.pgnFile]],
            librarySyncCommands({
                snapshot: { result: current },
                getRemote: { result: current },
                resolveConflict: { result: current },
            }),
        ),
    });

    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    const syncButton = page.getByRole("button", { name: /Sync with ChessRiddle/ });
    await expect(syncButton).toContainText("1 file not synced");
    await syncButton.click();
    const dialog = page.getByRole("dialog", { name: "Sync with ChessRiddle" });
    await expect(dialog.getByText("On ChessRiddle, not on this device (2)")).toBeVisible();
    await expect(dialog.getByText("Game database", { exact: true })).toBeVisible();
    await assertAccessible();
    await waitForFontsSettled(page);
    await waitForTransitionsSettled(page);
    await expect(dialog).toHaveScreenshot("library-sync-dialog-devices.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Only the checked website files are requested.
    await dialog.getByRole("checkbox", { name: /Endgame Studies/ }).click();
    await dialog.getByRole("button", { name: "Get from ChessRiddle", exact: true }).click();

    await dialog.getByRole("button", { name: "Choose version", exact: true }).click();
    const choice = page.getByRole("dialog", { name: "Changed on two devices" });
    await expect(choice).toBeVisible();
    await assertAccessible();
    await waitForTransitionsSettled(page);
    await expect(choice).toHaveScreenshot("library-sync-conflict-choice.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await choice.getByRole("button", { name: "Keep both", exact: true }).click();
    await expect(choice).toHaveCount(0);

    const invocations = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(
                ({ command }) =>
                    command === "library_sync_get_remote" ||
                    command === "library_sync_resolve_conflict",
            ),
    );
    expect(invocations).toMatchObject([
        {
            command: "library_sync_get_remote",
            args: { workspace: ws, ids: ["11111111-1111-4111-8111-111111111111"] },
        },
        {
            command: "library_sync_resolve_conflict",
            args: {
                workspace: ws,
                file: conflicted.handle,
                choice: "keepBoth",
                serverVersion: 4,
                localSha: "a".repeat(64),
            },
        },
    ]);
});

for (const { state, badge, message } of [
    {
        state: { status: "databaseFolderUnavailable" },
        badge: "Database folder unavailable",
        message: "The database folder is currently unavailable",
    },
    {
        state: { status: "databaseFolderChanged", count: 2 },
        badge: "Database folder changed",
        message: "Synced databases that are not in the new database folder: 2.",
    },
    {
        state: { status: "keyringError" },
        badge: "Keyring error",
        message: "This computer's keyring could not be read or written",
    },
] satisfies { state: LibrarySyncState; badge: string; message: string }[]) {
    test(`library-sync: ${state.status} is named on the button and explained in the dialog`, async ({
        page,
        mockScenario,
        assertAccessible,
        assertNoHorizontalOverflow,
    }, testInfo) => {
        await mockScenario({
            commands: {
                ...filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]]),
                ...librarySyncCommands({
                    snapshot: { result: snapshot(1, state, [syncOnFiles[0]]) },
                    answerDatabaseFolder: {
                        result: snapshot(2, { status: "synced" }, [syncOnFiles[0]]),
                    },
                }),
            },
        });
        await page.goto("/library");
        await page.getByRole("button", { name: "Choose folder", exact: true }).click();
        const syncButton = page
            .getByRole("group", { name: "Add New" })
            .getByRole("button", { name: /Sync with ChessRiddle/ });
        await expect(syncButton).toContainText(badge);
        await assertButtonGlyphsUnclipped(syncButton);
        await assertNoHorizontalOverflow();
        await syncButton.click();
        const dialog = page.getByRole("dialog", { name: "Sync with ChessRiddle" });
        await expect(dialog.getByText(message)).toBeVisible();
        await assertAccessible();
        await assertNoHorizontalOverflow();
        await waitForTransitionsSettled(page);
        await page.screenshot({ path: testInfo.outputPath(`${state.status}-dialog.png`) });

        const keep = dialog.getByRole("button", { name: "Keep copies", exact: true });
        const remove = dialog.getByRole("button", { name: "Remove copies", exact: true });
        if (state.status === "databaseFolderChanged") {
            await expect(remove).toBeVisible();
            await keep.click();
            await expect(dialog.getByText("All selected files are synced.")).toBeVisible();
        }
        await expect(keep).toHaveCount(0);
        await expect(remove).toHaveCount(0);
    });
}
