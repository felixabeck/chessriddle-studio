import { expect, test, vi } from "vitest";
import i18n, { type SupportedLocale } from "@/i18n";
import { normalizeError } from "@/platform/errors";
import { catalogueI18n, shippedCatalogues } from "@/tests/catalogues";
import { TauriCommandError } from "@/platform/tauri";
import {
    createFileErrorMessage,
    filesMutationErrorMessage,
    pgnBatchRefusalMessage,
    runFilesMutationWithRefresh,
    workspaceErrorMessage,
} from "./workspaceError";
import type { ErrorCategory } from "@/bindings";

const cleanup = new TauriCommandError({
    tag: "backend-error",
    category: "operation-and-cleanup",
    message: "unrelated diagnostic",
});

test("name-taken copy uses the typed flag and the English catalogue", async () => {
    const translator = await catalogueI18n("en-US");
    const error = new TauriCommandError({
        tag: "backend-error",
        category: "conflict",
        message: "unrelated diagnostic",
        nameTaken: true,
    });
    expect(normalizeError(error).nameTaken).toBe(true);
    expect(workspaceErrorMessage(error, "fallback", translator.t)).toBe("Name already used");
    expect(workspaceErrorMessage(error, "fallback")).toBe(i18n.t("Common.NameAlreadyUsed"));
});

test.each([
    {},
    { nameTaken: undefined },
    { nameTaken: false },
    { nameTaken: null },
    { nameTaken: 1 as unknown as boolean },
    { nameTaken: "true" as unknown as boolean },
])("nameTaken %j is omitted and preserves the fallback", async (detail) => {
    const translator = await catalogueI18n("en-US");
    const error = new TauriCommandError({
        tag: "backend-error",
        category: "conflict",
        message: "unrelated diagnostic",
        ...detail,
    });
    expect(normalizeError(error)).not.toHaveProperty("nameTaken");
    expect(workspaceErrorMessage(error, "fallback", translator.t)).toBe("fallback");
});

test.each([
    "Conflict: workspace file already exists",
    "Conflict: source PGN changed",
    "Conflict: workspace destination changed",
])("conflict message %s without the flag preserves the fallback", async (message) => {
    const translator = await catalogueI18n("en-US");
    const error = new TauriCommandError({ tag: "backend-error", category: "conflict", message });
    expect(workspaceErrorMessage(error, "fallback", translator.t)).toBe("fallback");
});

test("cleanup copy takes priority over the name-taken flag", async () => {
    const translator = await catalogueI18n("en-US");
    const error = new TauriCommandError({
        tag: "backend-error",
        category: "operation-and-cleanup",
        message: "unrelated diagnostic",
        nameTaken: true,
    });
    expect(workspaceErrorMessage(error, "fallback", translator.t)).toBe(
        translator.t("Files.OperationAndCleanupFailed"),
    );
});

test("a full disk is named for Library changes and new files, after the cleanup copy", async () => {
    const { t } = await catalogueI18n("en-US");
    const full = (category: ErrorCategory) =>
        new TauriCommandError({
            tag: "backend-error",
            category,
            message: "unrelated diagnostic",
            databaseDiskFull: true,
        });
    const sentence = t("Common.DiskFull");
    expect(workspaceErrorMessage(full("io"), "fallback", t)).toBe(sentence);
    expect(filesMutationErrorMessage(full("io"), "fallback", t)).toBe(sentence);
    expect(createFileErrorMessage(full("io"), "create", t)).toBe(sentence);
    expect(filesMutationErrorMessage(full("operation-and-cleanup"), "fallback", t)).toBe(
        t("Files.OperationAndCleanupFailed"),
    );
});

test.each(shippedCatalogues())(
    "$locale renders cleanup copy without fallback",
    async ({ locale, translation }) => {
        const i18n = await catalogueI18n(locale as SupportedLocale);
        const value = translation["Files.OperationAndCleanupFailed"];
        expect(value).toBeTruthy();
        expect(value).toMatch(
            /cleanup|Bereinigung|nettoyage|limpieza|pulizia|limpeza|oppryddingen|sprzątanie|очистка|очищення|ачыстка|temizleme|opruimen|सफ़ाई|後処理|pembersihan|정리|清理/,
        );
        expect(workspaceErrorMessage(cleanup, "fallback", i18n.t)).toBe(value);
    },
);

test.each(shippedCatalogues().filter(({ locale }) => !locale.startsWith("en-")))(
    "$locale translates cleanup copy",
    async ({ translation }) => {
        expect(translation["Files.OperationAndCleanupFailed"]).not.toBe(
            (await catalogueI18n("en-US")).t("Files.OperationAndCleanupFailed"),
        );
    },
);

test("classification uses the typed category and preserves unrelated fallbacks", async () => {
    const i18n = await catalogueI18n("en-US");
    expect(workspaceErrorMessage(cleanup, "fallback", i18n.t)).toBe(
        "The file operation failed, and cleanup also failed. Files or folders may remain. Check the collection before trying again.",
    );
    for (const error of [
        new Error("operation-and-cleanup"),
        new Error("cleanup failed"),
        { tag: "backend-error", category: "io", message: cleanup.message },
    ]) {
        expect(workspaceErrorMessage(error, "fallback", i18n.t)).toBe("fallback");
    }
});

const refusals = [
    ["invalid-input", "Files.Refusal.Invalid"],
    ["parsing", "Files.Refusal.Invalid"],
    ["resource-limit", "Files.Refusal.Limit"],
    ["permission", "Files.Refusal.Permission"],
    ["conflict", "Files.Refusal.Changed"],
    ["missing-resource", "Files.Refusal.Unavailable"],
] as const;

test.each(shippedCatalogues())(
    "$locale has translated Files refusal guidance without fallback",
    async ({ locale, translation }) => {
        const translator = await catalogueI18n(locale as SupportedLocale);
        const english = await catalogueI18n("en-US");
        for (const [category, key] of refusals) {
            const cause = new TauriCommandError({
                tag: "backend-error",
                category,
                message: "private diagnostic",
            });
            const value = translation[key];
            expect(value).toBeTruthy();
            expect(filesMutationErrorMessage(cause, "fallback", translator.t)).toBe(value);
            expect(workspaceErrorMessage(cause, "fallback", translator.t)).toBe("fallback");
            expect(value).not.toContain("private diagnostic");
            expect(value === english.t(key)).toBe(locale.startsWith("en-"));
        }
    },
);

const homeFailure = new TauriCommandError({
    tag: "backend-error",
    category: "io",
    message: "I/O failure",
});

test.each(shippedCatalogues())(
    "$locale translates the file-creation refusals without fallback",
    async ({ locale, translation }) => {
        const translator = await catalogueI18n(locale as SupportedLocale);
        const english = await catalogueI18n("en-US");
        const collection = createFileErrorMessage(homeFailure, "collection", translator.t);
        expect(translation["Files.Refusal.CollectionUnavailable"]).toContain("{{location}}");
        expect(collection).toBe(
            translator.t("Files.Refusal.CollectionUnavailable", {
                location: `${translation["SideBar.Settings"]} → ${translation["Settings.Directories"]} → ${translation["Settings.Directories.Files"]}`,
            }),
        );
        expect(collection).toContain(translation["Settings.Directories.Files"]);
        const invalid = new TauriCommandError({
            tag: "backend-error",
            category: "invalid-input",
            message:
                'Windows path components may not contain < > : " / \\ | ? * or a control character',
        });
        const name = translation["Files.Refusal.InvalidName"];
        expect(name).toBeTruthy();
        expect(name).toContain('< > : " / \\ | ? *');
        expect(createFileErrorMessage(invalid, "create", translator.t)).toBe(name);
        for (const key of ["Files.Refusal.CollectionUnavailable", "Files.Refusal.InvalidName"]) {
            expect(translation[key] === english.t(key)).toBe(locale.startsWith("en-"));
        }
    },
);

test("file creation never shows the backend's I/O label", async () => {
    const translator = await catalogueI18n("en-US");
    expect(createFileErrorMessage(homeFailure, "collection", translator.t)).toBe(
        "ChessRiddle Studio could not open the PGN collection folder. Choose a folder under Settings → Files & folders → PGN Collection and try again.",
    );
    expect(createFileErrorMessage(homeFailure, "create", translator.t)).toBe(
        "The file operation could not be completed. Please try again.",
    );
    expect(createFileErrorMessage(new Error("I/O failure"), "create", translator.t)).toBe(
        "The file operation could not be completed. Please try again.",
    );
});

test("file creation keeps the shared Files guidance for every other refusal", async () => {
    const translator = await catalogueI18n("en-US");
    const taken = new TauriCommandError({
        tag: "backend-error",
        category: "conflict",
        message: "private diagnostic",
        nameTaken: true,
    });
    expect(createFileErrorMessage(taken, "create", translator.t)).toBe("Name already used");
    expect(createFileErrorMessage(cleanup, "create", translator.t)).toBe(
        translator.t("Files.OperationAndCleanupFailed"),
    );
    for (const [category, key] of refusals.filter(([category]) => category !== "invalid-input")) {
        const cause = { tag: "backend-error", category, message: "private diagnostic" };
        expect(createFileErrorMessage(cause, "create", translator.t)).toBe(translator.t(key));
    }
    for (const stage of ["collection", "create"] as const)
        expect(
            createFileErrorMessage(
                { tag: "backend-error", category: "cancellation", message: "Cancellation" },
                stage,
                translator.t,
            ),
        ).toBe("");
});

test.each(["metadata exceeds size bound", "native operation capacity reached"])(
    "resource-limit guidance covers %s without diagnosing the producer",
    async (message) => {
        const translator = await catalogueI18n("en-US");
        expect(
            filesMutationErrorMessage(
                { tag: "backend-error", category: "resource-limit", message },
                "fallback",
                translator.t,
            ),
        ).toBe(
            "The operation reached a limit. Check the file details or try again after other operations finish.",
        );
    },
);

test.each(["io", "network", "cancellation", "operation-and-cleanup", "conflict"] as const)(
    "Files guidance preserves special %s behavior",
    async (category) => {
        const translator = await catalogueI18n("en-US");
        const cause = {
            tag: "backend-error",
            category,
            message: "private diagnostic",
            ...(category === "conflict" ? { nameTaken: true } : {}),
        };
        expect(filesMutationErrorMessage(cause, "fallback", translator.t)).toBe(
            category === "cancellation"
                ? ""
                : category === "operation-and-cleanup"
                  ? translator.t("Files.OperationAndCleanupFailed")
                  : category === "conflict"
                    ? "Name already used"
                    : "fallback",
        );
    },
);

test.each([false, true])(
    "Files refusal reconciliation preserves original identity, secondary failure=%s",
    async (fails) => {
        for (const category of ["conflict", "missing-resource"] as const) {
            const cause = new TauriCommandError({
                tag: "backend-error",
                category,
                message: "private diagnostic",
            });
            const run = vi.fn().mockRejectedValue(cause);
            const refresh = vi.fn();
            const reconcile = vi.fn(async () => {
                if (fails) throw new Error("secondary list error");
            });
            await expect(runFilesMutationWithRefresh(run, refresh, reconcile)).rejects.toBe(cause);
            expect(run).toHaveBeenCalledOnce();
            expect(reconcile).toHaveBeenCalledOnce();
            expect(refresh).not.toHaveBeenCalled();
        }
    },
);

test.each([
    "invalid-input",
    "resource-limit",
    "permission",
    "io",
    "network",
    "cancellation",
    "conflict",
] as const)("Files %s refusal does not relist or retry", async (category: ErrorCategory) => {
    const cause = {
        tag: "backend-error",
        category,
        message: "private diagnostic",
        ...(category === "conflict" ? { nameTaken: true } : {}),
    };
    const run = vi.fn().mockRejectedValue(cause);
    const refresh = vi.fn();
    const reconcile = vi.fn();
    await expect(runFilesMutationWithRefresh(run, refresh, reconcile)).rejects.toBe(cause);
    expect(run).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
});

test("Files durable commit preserves the command value after refresh", async () => {
    const value = { id: "created file" };
    const refresh = vi.fn();
    const reconcile = vi.fn();
    await expect(
        runFilesMutationWithRefresh(async () => value, refresh, reconcile),
    ).resolves.toEqual({ kind: "committed", value });
    expect(refresh).toHaveBeenCalledOnce();
    expect(reconcile).not.toHaveBeenCalled();
});

test.each([false, true])(
    "Files durability outcome awaits refresh and retains the original cause on failure=%s",
    async (fails) => {
        const cause = new TauriCommandError({
            tag: "backend-error",
            category: "durability",
            message: "private diagnostic",
        });
        let finish!: () => void;
        const refresh = vi.fn(
            () =>
                new Promise<void>((resolve, reject) => {
                    finish = () => (fails ? reject(new Error("list failed")) : resolve());
                }),
        );
        const reconcile = vi.fn();
        let settled = false;
        let settledResult:
            | { status: "fulfilled"; value: unknown }
            | { status: "rejected"; reason: unknown }
            | undefined;
        const outcome = runFilesMutationWithRefresh(
            async () => {
                throw cause;
            },
            refresh,
            reconcile,
        );
        void outcome.then(
            (value) => {
                settled = true;
                settledResult = { status: "fulfilled", value };
            },
            (reason) => {
                settled = true;
                settledResult = { status: "rejected", reason };
            },
        );
        await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
        expect(settled).toBe(false);
        finish();
        await vi.waitFor(() => expect(settled).toBe(true));
        expect(settledResult).toEqual(
            fails
                ? { status: "rejected", reason: cause }
                : { status: "fulfilled", value: { kind: "durability-uncertain" } },
        );
        expect(reconcile).not.toHaveBeenCalled();
    },
);

test.each([
    { category: "applied-despite-error", message: "private diagnostic" },
    { tag: "backend-error", category: "partial-removal", message: "private diagnostic" },
    new Error("Committed but durability uncertain: fallback diagnostic"),
])("a swallowed applied error without typed durability remains a commit", async (cause) => {
    const refresh = vi.fn();
    await expect(
        runFilesMutationWithRefresh(
            async () => {
                throw cause;
            },
            refresh,
            vi.fn(),
        ),
    ).resolves.toEqual({ kind: "committed", value: undefined });
    expect(refresh).toHaveBeenCalledOnce();
});

test.each([
    ["stale", "Game 3 changed on disk. Nothing was written."],
    ["tooLarge", "Game 3 is larger than a game may be. Nothing was written."],
    ["lineTooLong", "Game 3 has a line that is too long. Nothing was written."],
    ["unclosedComment", "Game 3 has a comment that is never closed. Nothing was written."],
    ["severalGames", "Game 3 would not be read back as one game. Nothing was written."],
    ["notOneGame", "Game 3 would not be read back as one game. Nothing was written."],
    ["boundary", "Game 3 would not be read back as one game. Nothing was written."],
] as const)("a batch refused for %s names the game, counted from 1", async (reason, message) => {
    const translator = await catalogueI18n("en-US");
    expect(pgnBatchRefusalMessage({ game: 2, reason }, translator.t)).toBe(message);
    // A creation refused by the scan names the game before the invalid-name branch it shares.
    const refused = new TauriCommandError({
        tag: "backend-error",
        category: "invalid-input",
        message: "scan",
        pgnBatch: { game: 2, reason },
    });
    expect(createFileErrorMessage(refused, "create", translator.t)).toBe(message);
    // In a repertoire the same refusal names a chapter.
    const inRepertoire = { repertoire: true };
    expect(createFileErrorMessage(refused, "create", translator.t, inRepertoire)).toBe(
        pgnBatchRefusalMessage({ game: 2, reason }, translator.t, inRepertoire),
    );
    expect(pgnBatchRefusalMessage({ game: 2, reason }, translator.t, inRepertoire)).toContain(
        "Chapter 3",
    );
    // Coloring a repertoire's chapters is the one Library mutation refused this way.
    expect(filesMutationErrorMessage(refused, "fallback", translator.t)).toBe(
        pgnBatchRefusalMessage({ game: 2, reason }, translator.t, inRepertoire),
    );
});
