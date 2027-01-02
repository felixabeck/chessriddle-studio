import { notifications } from "@mantine/notifications";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "@/i18n";
import { catalogueI18n } from "@/tests/catalogues";
import { markErrorReported, normalizeError } from "@/platform/errors";
import { bookFailureMessage } from "@/components/panels/book/bookFailure";
import {
    failureSentence,
    inlineFailureMessage,
    notifyListenerError,
    notifyUnlessCancelled,
    runUnlessCancelled,
    withLead,
} from "./notifyError";

const fallbackTranslation = vi.mocked(i18n.t).getMockImplementation()!;

for (const locale of ["en-US", "de-DE"] as const) {
    describe(`download failure notifications in ${locale}`, () => {
        let catalogue: Awaited<ReturnType<typeof catalogueI18n>>;
        beforeEach(async () => {
            catalogue = await catalogueI18n(locale);
            vi.mocked(i18n.t).mockImplementation(catalogue.t);
        });
        afterEach(() => {
            vi.mocked(i18n.t).mockImplementation(fallbackTranslation);
        });

        const backend = (category: string, message: string, detail: object = {}) => ({
            tag: "backend-error",
            category,
            message,
            ...detail,
        });

        test.each([
            [backend("io", "I/O failure"), "Common.ConfirmationError.unexpected"],
            [backend("database", "database failure"), "Common.ConfirmationError.unexpected"],
            [backend("platform", "platform failure"), "Common.ConfirmationError.unexpected"],
            [backend("permission", "I/O failure"), "Files.Refusal.Permission"],
            [
                backend("missing-resource", "I/O failure", { missingEntry: true }),
                "Files.Refusal.Unavailable",
            ],
            [
                backend("durability", "Committed but durability uncertain: x"),
                "Common.DurabilityUncertain",
            ],
        ])("a label is replaced by a sentence and goes to the log: %j", (payload, key) => {
            notifyUnlessCancelled("Error", payload);
            expect(catalogue.t(key)).not.toBe(key);
            expect(notifications.show).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ message: catalogue.t(key) }),
            );
            expect(failureSentence(payload)).toBe(catalogue.t(key));
            expect(logWarn).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining(`${payload.category}: ${payload.message}`),
            );
        });

        test.each([
            backend("invalid-input", "Invalid input: the name is too long"),
            backend("missing-resource", "The file was moved to the trash"),
            { category: "validation", message: "Ein Satz des Renderers" },
        ])("a specific text passes unchanged and is not logged: %j", (error) => {
            notifyUnlessCancelled("Error", error);
            expect(notifications.show).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ message: error.message }),
            );
            expect(logWarn).not.toHaveBeenCalled();
        });

        test("the refused merge of players who met has its own sentence", () => {
            const key = "Databases.Settings.MergePlayers.FacedEachOther";
            notifyUnlessCancelled(
                "Error",
                backend("conflict", "These players cannot be merged", {
                    playersFacedEachOther: true,
                }),
            );
            expect(catalogue.t(key)).not.toBe(key);
            expect(notifications.show).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ message: catalogue.t(key) }),
            );
        });

        test("a folder that keeps a catalog engine out is named, in place of any fallback", () => {
            const folder = "stockfish.zip-digest";
            const payload = backend("conflict", "Engine folder holds other files: x", {
                foreignEngineFolder: folder,
            });
            const expected = catalogue.t("Engines.Install.ForeignFolder", { folder });
            expect(expected).toContain(folder);
            for (const domain of [undefined, "engine"] as const) {
                expect(inlineFailureMessage(payload, domain, "Fallback")).toBe(expected);
                expect(failureSentence(payload, catalogue.t, domain)).toBe(expected);
            }
        });

        test("a lead stays before the sentence wherever the failure is shown later", () => {
            const lead = catalogue.t("FileFreshness.AppendMayHaveBeenAdded");
            for (const [payload, cause] of [
                // "Please try again" would contradict the lead, so a label adds nothing.
                [backend("io", "I/O failure"), ""],
                [backend("database", "x", { databaseDiskFull: true }), "Common.DiskFull"],
                [backend("durability", "Committed but x"), "Common.DurabilityUncertain"],
                [backend("permission", "I/O failure"), "Files.Refusal.Permission"],
                [
                    backend("missing-resource", "I/O failure", { missingEntry: true }),
                    "Files.Refusal.Unavailable",
                ],
                [backend("invalid-input", "Invalid input: header"), "Invalid input: header"],
            ] as const) {
                vi.mocked(notifications.show).mockClear();
                const expected = cause ? `${lead} ${catalogue.t(cause)}` : lead;
                const error = withLead(normalizeError(payload), lead);
                expect(failureSentence(error)).toBe(expected);
                notifyUnlessCancelled("Error", error, "files", "fallback");
                expect(notifications.show).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ message: expected }),
                );
            }
        });

        test("a book that cannot be read is named in the player's language", () => {
            expect(
                bookFailureMessage(backend("parsing", "the book could not be read"), catalogue.t),
            ).toBe(catalogue.t("Book.Unreadable"));
            expect(catalogue.t("Book.Unreadable")).not.toBe("Book.Unreadable");
        });

        test("inline failures map known errors without exposing diagnostics or notifying", () => {
            const fallback = catalogue.t("Databases.LoadError.Title");
            const rawMessage = "C:\\secret\\path diag";
            expect(
                inlineFailureMessage(
                    {
                        tag: "backend-error",
                        category: "database",
                        message: rawMessage,
                    },
                    "database",
                    fallback,
                ),
            ).toBe(fallback);
            expect(
                inlineFailureMessage(
                    {
                        tag: "backend-error",
                        category: "io",
                        message: rawMessage,
                        rootFailure: "missing",
                        remoteHttpRejection: { status: 404, authorizationSent: false },
                    },
                    "database",
                    fallback,
                ),
            ).toBe(catalogue.t("Databases.LoadError.RootMissing"));
            expect(
                inlineFailureMessage(
                    {
                        tag: "backend-error",
                        category: "network",
                        message: rawMessage,
                        remoteHttpRejection: { status: 429, authorizationSent: false },
                    },
                    undefined,
                    fallback,
                ),
            ).toBe(catalogue.t("Common.RemoteRequest.RateLimited"));
            expect(
                inlineFailureMessage(
                    { tag: "backend-error", category: "network", message: "network failure" },
                    undefined,
                    fallback,
                ),
            ).toBe(catalogue.t("Common.RemoteRequest.NoAnswer"));
            expect(
                inlineFailureMessage(
                    {
                        tag: "backend-error",
                        category: "conflict",
                        message: rawMessage,
                        nameTaken: true,
                    },
                    "database",
                    fallback,
                ),
            ).toBe(catalogue.t("Common.NameAlreadyUsed"));
            expect(
                inlineFailureMessage(
                    {
                        tag: "backend-error",
                        category: "database",
                        message: "database failure",
                        databaseDiskFull: true,
                    },
                    "database",
                    fallback,
                ),
            ).toBe(catalogue.t("Common.DiskFull"));
            expect(catalogue.t("Common.DiskFull")).not.toBe("Common.DiskFull");
            expect(
                inlineFailureMessage(
                    {
                        tag: "backend-error",
                        category: "operation-and-cleanup",
                        message: rawMessage,
                        remoteHttpRejection: { status: 404, authorizationSent: false },
                    },
                    "files",
                    fallback,
                ),
            ).toBe(catalogue.t("Files.OperationAndCleanupFailed"));
            expect(notifications.show).not.toHaveBeenCalled();
        });

        test.each(["database", "puzzle", "engine", "files", undefined] as const)(
            "shows translated name-taken guidance in %s",
            (domain) => {
                notifyUnlessCancelled(
                    "Error",
                    {
                        tag: "backend-error",
                        category: "conflict",
                        message: "Conflict: workspace file already exists",
                        nameTaken: true,
                    },
                    domain,
                );
                expect(notifications.show).toHaveBeenCalledExactlyOnceWith({
                    color: "danger",
                    title: "Error",
                    message: catalogue.t("Common.NameAlreadyUsed"),
                });
                expect(catalogue.t("Common.NameAlreadyUsed")).not.toBe("Common.NameAlreadyUsed");
            },
        );

        test("a request without an answer gets its sentence in the tall toast of the guidance", () => {
            notifyUnlessCancelled("Error", {
                tag: "backend-error",
                category: "network",
                message: "network failure",
            });
            expect(notifications.show).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    message: catalogue.t("Common.RemoteRequest.NoAnswer"),
                    style: expect.objectContaining({
                        maxHeight: expect.stringContaining("100dvh"),
                    }),
                }),
            );
        });

        test.each([
            {
                status: 401,
                authorizationSent: true,
                key: "Common.RemoteRequest.AuthorizationRejected",
            },
            { status: 401, authorizationSent: false, key: "Common.RemoteRequest.Unauthorized" },
            { status: 403, authorizationSent: true, key: "Common.RemoteRequest.AccessDenied" },
            { status: 404, authorizationSent: false, key: "Common.RemoteRequest.NotFound" },
            { status: 429, authorizationSent: false, key: "Common.RemoteRequest.RateLimited" },
            { status: 500, authorizationSent: false, key: "Common.RemoteRequest.ServerFailed" },
            { status: 599, authorizationSent: true, key: "Common.RemoteRequest.ServerFailed" },
            { status: 400, authorizationSent: false, key: "Common.RemoteRequest.Rejected" },
            { status: 499, authorizationSent: true, key: "Common.RemoteRequest.Rejected" },
            { status: 600, authorizationSent: true, key: "Common.RemoteRequest.Rejected" },
        ])(
            "shows shared guidance for $status with authorizationSent=$authorizationSent",
            ({ status, authorizationSent, key }) => {
                for (const domain of [
                    undefined,
                    "database",
                    "puzzle",
                    "engine",
                    "files",
                ] as const) {
                    vi.mocked(notifications.show).mockClear();
                    notifyUnlessCancelled(
                        "Error",
                        {
                            tag: "backend-error",
                            category: status === 401 ? "authentication" : "network",
                            message: `Remote HTTP request rejected: status ${status}`,
                            remoteHttpRejection: { status, authorizationSent },
                        },
                        domain,
                    );
                    expect(notifications.show).toHaveBeenCalledExactlyOnceWith(
                        expect.objectContaining({
                            color: "danger",
                            title: "Error",
                            message: catalogue.t(key),
                        }),
                    );
                    expect(catalogue.t(key)).not.toBe(key);
                }
            },
        );

        test.each(["files", "database", "puzzle", "engine", undefined] as const)(
            "preserves cleanup guidance in %s",
            (domain) => {
                notifyUnlessCancelled(
                    "Error",
                    {
                        tag: "backend-error",
                        category: "operation-and-cleanup",
                        message: "Combined operation failure",
                        remoteHttpRejection: { status: 404, authorizationSent: false },
                    },
                    domain,
                );
                expect(notifications.show).toHaveBeenCalledExactlyOnceWith({
                    color: "danger",
                    title: "Error",
                    message:
                        domain === "files"
                            ? catalogue.t("Files.OperationAndCleanupFailed")
                            : "Combined operation failure",
                });
            },
        );

        test.each([
            ["database", "Databases.LoadError.RootMissing"],
            ["puzzle", "Puzzle.LoadError.RootMissing"],
            ["engine", "Engines.LoadError.RootMissing"],
            ["files", "Files.LoadFailed.Missing"],
        ] as const)("preserves the %s root label", (domain, key) => {
            notifyUnlessCancelled(
                "Error",
                {
                    tag: "backend-error",
                    category: "io",
                    message: "Root unavailable",
                    rootFailure: "missing",
                    remoteHttpRejection: { status: 404, authorizationSent: false },
                },
                domain,
            );
            expect(notifications.show).toHaveBeenCalledExactlyOnceWith({
                color: "danger",
                title: "Error",
                message: catalogue.t(key),
            });
        });

        test("keeps cancellation silent with remote detail", () => {
            notifyUnlessCancelled(
                "Error",
                {
                    tag: "backend-error",
                    category: "cancellation",
                    message: "Cancellation",
                    remoteHttpRejection: { status: 401, authorizationSent: true },
                },
                "database",
            );
            expect(notifications.show).not.toHaveBeenCalled();
        });
    });
}

const logWarn = vi.hoisted(() => vi.fn(async (_message: string) => undefined));
vi.mock("@/platform/native", async (original) => ({
    ...(await original<typeof import("@/platform/native")>()),
    warn: logWarn,
}));
vi.mock("@mantine/notifications", () => ({
    notifications: { show: vi.fn() },
}));
vi.mock("@/i18n", async (original) => ({
    ...(await original<typeof import("@/i18n")>()),
    default: {
        t: vi.fn(
            (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
        ),
    },
}));

afterEach(() => {
    vi.mocked(notifications.show).mockClear();
    logWarn.mockClear();
});

test.each([undefined, null, new Error("Cancellation")])(
    "inline failures suppress absent or cancelled errors: %s",
    (error) => {
        expect(inlineFailureMessage(error, "database", "Translated fallback")).toBeUndefined();
        expect(notifications.show).not.toHaveBeenCalled();
    },
);

test("inline failures keep the fallback for ordinary errors and unmapped root labels", () => {
    const fallback = "Translated fallback";
    expect(
        inlineFailureMessage(new Error("distinctive backend diagnostic"), undefined, fallback),
    ).toBe(fallback);
    expect(
        inlineFailureMessage(
            {
                tag: "backend-error",
                category: "resource-limit",
                message: "distinctive native diagnostic",
                rootFailure: "too-large",
            },
            "engine",
            fallback,
        ),
    ).toBe(fallback);
    expect(notifications.show).not.toHaveBeenCalled();
});

test("a ChessBase import failure shows its own sentence, each kind a different one", () => {
    const kinds = [
        ["unreadable", "DatabaseImport.Unreadable"],
        ["missingFile", "DatabaseImport.MissingFile"],
        ["passwordRequired", "DatabaseImport.PasswordRequired"],
        ["wrongPassword", "DatabaseImport.WrongPassword"],
        ["noDatabase", "DatabaseImport.NoDatabase"],
        ["severalDatabases", "DatabaseImport.SeveralDatabases"],
        ["memberTooLarge", "DatabaseImport.MemberTooLarge"],
        ["noGames", "DatabaseImport.NoGames"],
    ] as const;
    for (const [databaseImport, key] of kinds) {
        const payload = {
            tag: "backend-error",
            category: "invalid-input",
            message: "The ChessBase database could not be read.",
            databaseImport,
        };
        expect(inlineFailureMessage(payload, "database", "Translated fallback")).toBe(key);
    }
    expect(notifications.show).not.toHaveBeenCalled();
});

test("a refused ChessBase opening book shows its own sentence for each kind", () => {
    for (const [openingBook, key] of [
        ["unreadable", "OpeningBook.Unreadable"],
        ["missingFile", "OpeningBook.MissingFile"],
        ["indexMismatch", "OpeningBook.IndexMismatch"],
    ] as const) {
        const payload = {
            tag: "backend-error",
            category: "invalid-input",
            message: "The opening book could not be read",
            openingBook,
        };
        expect(inlineFailureMessage(payload, undefined, "Translated fallback")).toBe(key);
    }
});

test("a file or folder attached to an engine that cannot be opened shows its own sentence", () => {
    const payload = {
        tag: "backend-error",
        category: "missing-resource",
        message: "Engine file or folder unavailable: I/O failure",
        engineResource: { option: "SyzygyPath", displayName: "syzygy" },
    };
    expect(inlineFailureMessage(payload, undefined, "Translated fallback")).toBe(
        "Engines.Attachment.Failure",
    );
});

test("a missing or replaced engine program shows its own sentence, another conflict does not", () => {
    const payload = { tag: "backend-error", category: "conflict", message: "Conflict: changed" };
    expect(
        inlineFailureMessage({ ...payload, engineProgramUnavailable: true }, undefined, "Fallback"),
    ).toBe("Engines.Program.Unavailable");
    expect(inlineFailureMessage(payload, undefined, "Fallback")).toBe("Fallback");
});

test("keeps the pinned Cancellation display silent", () => {
    notifyUnlessCancelled("Common.Error", new Error("Cancellation"));
    expect(notifications.show).not.toHaveBeenCalled();
});

test("notifies a real failure", () => {
    notifyUnlessCancelled("Common.Error", new Error("permission denied"));
    expect(notifications.show).toHaveBeenCalledWith({
        color: "danger",
        title: "Common.Error",
        message: "permission denied",
    });
});

test("only explicitly marked errors skip notification, without changing equivalent ordinary errors", () => {
    const failure = {
        tag: "backend-error",
        category: "platform",
        message: "platform failure",
    };
    const otherFailure = { ...failure };
    markErrorReported(failure);
    notifyUnlessCancelled("Common.Error", failure, "engine");
    expect(notifications.show).not.toHaveBeenCalled();
    notifyUnlessCancelled("Common.Error", otherFailure, "engine");
    expect(notifications.show).toHaveBeenCalledExactlyOnceWith({
        color: "danger",
        title: "Common.Error",
        message: "Common.ConfirmationError.unexpected",
    });
    notifyUnlessCancelled("Common.Error", otherFailure, "engine");
    expect(notifications.show).toHaveBeenCalledTimes(2);
});

test("listener and async notification catches respect explicit reporting ownership", async () => {
    const failure = new Error("Network request failed");
    markErrorReported(failure);
    notifyListenerError(failure);
    await expect(
        runUnlessCancelled("Common.Error", async () => {
            throw failure;
        }),
    ).resolves.toBeUndefined();
    expect(notifications.show).not.toHaveBeenCalled();
});

test("a caller's fallback replaces the backend label but never more specific guidance", () => {
    const io = { tag: "backend-error", category: "io", message: "I/O failure" };
    notifyUnlessCancelled("Error", io, "files", "translated guidance");
    expect(notifications.show).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: "translated guidance" }),
    );
    const cleanup = { tag: "backend-error", category: "operation-and-cleanup", message: "x" };
    notifyUnlessCancelled("Error", cleanup, "files");
    const cleanupCopy = vi.mocked(notifications.show).mock.lastCall![0].message;
    notifyUnlessCancelled("Error", cleanup, "files", "translated guidance");
    expect(notifications.show).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: cleanupCopy }),
    );
    const rooted = { ...io, rootFailure: "missing" };
    notifyUnlessCancelled("Error", rooted, "files");
    const rootCopy = vi.mocked(notifications.show).mock.lastCall![0].message;
    expect(rootCopy).not.toBe("I/O failure");
    notifyUnlessCancelled("Error", rooted, "files", "translated guidance");
    expect(notifications.show).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: rootCopy }),
    );
    notifyUnlessCancelled("Error", { ...io, message: "Cancellation" }, "files", "translated");
    expect(notifications.show).toHaveBeenCalledTimes(5);
    notifyUnlessCancelled("Error", io, "files", "");
    expect(notifications.show).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: "Common.ConfirmationError.unexpected" }),
    );
});

test("files cleanup notifications select localized copy without changing other domains", () => {
    const cause = {
        tag: "backend-error",
        category: "operation-and-cleanup",
        message: "private diagnostic",
    };
    notifyUnlessCancelled("Error", cause, "files");
    expect(notifications.show).toHaveBeenLastCalledWith(
        expect.objectContaining({
            message:
                "The file operation failed, and cleanup also failed. Files or folders may remain. Check the collection before trying again.",
        }),
    );
    notifyUnlessCancelled("Error", cause, "engine");
    expect(notifications.show).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: "private diagnostic" }),
    );
});

test("does not treat abort-like diagnostics as picker cancellation", () => {
    notifyUnlessCancelled("Common.Error", new Error("connection aborted"));
    expect(notifications.show).toHaveBeenCalledWith({
        color: "danger",
        title: "Common.Error",
        message: "connection aborted",
    });
});

test("notifies a real listener failure with the common error title", () => {
    notifyListenerError(new Error("listener unavailable"));
    expect(notifications.show).toHaveBeenCalledWith({
        color: "danger",
        title: "Common.Error",
        message: "listener unavailable",
    });
});

test("keeps a pinned listener Cancellation silent", () => {
    notifyListenerError(new Error("Cancellation"));
    expect(notifications.show).not.toHaveBeenCalled();
});

test("runUnlessCancelled returns the adopted value and stays silent on Cancellation", async () => {
    await expect(runUnlessCancelled("Common.Error", async () => "handle")).resolves.toBe("handle");
    await expect(
        runUnlessCancelled("Common.Error", async () => {
            throw new Error("Cancellation");
        }),
    ).resolves.toBeUndefined();
    expect(notifications.show).not.toHaveBeenCalled();
});

test("runUnlessCancelled notifies a real failure and does not return a value", async () => {
    await expect(
        runUnlessCancelled("Common.Error", async () => {
            throw new Error("permission denied");
        }),
    ).resolves.toBeUndefined();
    expect(notifications.show).toHaveBeenCalledWith({
        color: "danger",
        title: "Common.Error",
        message: "permission denied",
    });
});

test.each([
    ["database", "Databases.LoadError.RootMissing"],
    ["puzzle", "Puzzle.LoadError.RootMissing"],
    ["engine", "Engines.LoadError.RootMissing"],
    ["files", "Files.LoadFailed.Missing"],
] as const)("%s notifies its root message through both entry points", async (domain, message) => {
    const error = {
        tag: "backend-error",
        category: "io",
        message: "native failure",
        rootFailure: "missing",
    };
    notifyUnlessCancelled("Common.Error", error, domain);
    await runUnlessCancelled(
        "Common.Error",
        async () => {
            throw error;
        },
        domain,
    );
    expect(notifications.show).toHaveBeenCalledTimes(2);
    expect(notifications.show).toHaveBeenNthCalledWith(1, {
        color: "danger",
        title: "Common.Error",
        message,
    });
    expect(notifications.show).toHaveBeenNthCalledWith(2, {
        color: "danger",
        title: "Common.Error",
        message,
    });
});

test.each(["database", "puzzle", "engine", "files"] as const)(
    "%s preserves unlabelled errors and cancellation",
    (domain) => {
        notifyUnlessCancelled(
            "Common.Error",
            { tag: "backend-error", category: "conflict", message: "workspace root changed" },
            domain,
        );
        expect(notifications.show).toHaveBeenCalledWith({
            color: "danger",
            title: "Common.Error",
            message: "workspace root changed",
        });
        vi.mocked(notifications.show).mockClear();
        notifyUnlessCancelled(
            "Common.Error",
            {
                tag: "backend-error",
                category: "cancellation",
                message: "Cancellation",
                rootFailure: "changed",
            },
            domain,
        );
        expect(notifications.show).not.toHaveBeenCalled();
    },
);

test.each(["puzzle", "engine"] as const)(
    "%s retains the backend message for too-large",
    (domain) => {
        notifyUnlessCancelled(
            "Common.Error",
            {
                tag: "backend-error",
                category: "resource-limit",
                message: "listing bound reached",
                rootFailure: "too-large",
            },
            domain,
        );
        expect(notifications.show).toHaveBeenCalledWith({
            color: "danger",
            title: "Common.Error",
            message: "listing bound reached",
        });
    },
);
