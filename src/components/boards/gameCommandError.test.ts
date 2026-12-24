import type { TFunction } from "i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TauriCommandError } from "@/platform/tauri";
import { catalogueI18n, shippedCatalogues } from "@/tests/catalogues";
import { MissingLocalEngineError } from "./playerConfig";
import {
    createGameCommandError,
    recordGameCommandError,
    translateGameCommandError,
    type GameCommand,
} from "./gameCommandError";

const mocks = vi.hoisted(() => ({ logError: vi.fn() }));
vi.mock("@/platform/native", () => ({ error: mocks.logError }));

const operationKeys = {
    start: "Board.Opponent.Error.Start",
    move: "Board.Opponent.Error.Move",
    takeback: "Board.Opponent.Error.Takeback",
    abort: "Board.Opponent.Error.Abort",
    resign: "Board.Opponent.Error.Resign",
} as const satisfies Record<GameCommand, string>;

beforeEach(() => {
    mocks.logError.mockReset().mockResolvedValue(undefined);
});

test.each(["start", "move", "takeback", "abort", "resign"] as const)(
    "typed application-id retirement uses missing-engine validation only for start, during %s",
    (operation) => {
        const result = createGameCommandError(
            operation,
            new TauriCommandError({
                tag: "backend-error",
                category: "engine-retired",
                message: "arbitrary native wording /private/engine.bin",
            }),
        );
        expect(result).toEqual(
            operation === "start"
                ? {
                      kind: "validation",
                      code: "missing-local-engine",
                      diagnostic: "arbitrary native wording [path]",
                  }
                : {
                      kind: "operation",
                      operation,
                      diagnostic: "arbitrary native wording [path]",
                  },
        );
    },
);

test.each(["cancellation", "conflict", "operation-and-cleanup", "engine-failure"] as const)(
    "start preserves %s failures even when their diagnostic mentions retirement",
    (category) => {
        const result = createGameCommandError(
            "start",
            new TauriCommandError({
                tag: "backend-error",
                category,
                message: "Engine id is retired",
            }),
        );
        expect(result).toEqual({
            kind: "operation",
            operation: "start",
            diagnostic: "Engine id is retired",
        });
    },
);

test("typed engine-position refusal uses its own localized game-start message", async () => {
    const result = createGameCommandError(
        "start",
        new TauriCommandError({
            tag: "backend-error",
            category: "engine-position-rejected",
            message: "Position cannot be played against an engine",
        }),
    );
    expect(result).toMatchObject({ kind: "validation", code: "engine-position-rejected" });
    const i18n = await catalogueI18n("en-US");
    expect(translateGameCommandError(i18n.t.bind(i18n), result)).toBe(
        "This position cannot be played against an engine.",
    );
    expect(translateGameCommandError(i18n.t.bind(i18n), result)).not.toBe(
        i18n.t("Board.Opponent.Error.Start"),
    );
});

afterEach(() => {
    vi.restoreAllMocks();
});

test("typed player validation keeps its semantic identity and sanitized diagnostic", () => {
    const result = createGameCommandError(
        "start",
        new MissingLocalEngineError("engine missing at /private/engine.bin"),
    );

    expect(result).toEqual({
        kind: "validation",
        code: "missing-local-engine",
        diagnostic: "engine missing at [path]",
    });
});

test.each(["start", "move", "takeback", "abort", "resign"] as const)(
    "backend errors use the %s operation fallback",
    (operation) => {
        const result = createGameCommandError(
            operation,
            new TauriCommandError({
                tag: "backend-error",
                category: "invalid-input",
                message: "private backend diagnostic /private/game.pgn",
            }),
        );

        expect(result).toEqual({
            kind: "operation",
            operation,
            diagnostic: "private backend diagnostic [path]",
        });
    },
);

test("non-Error failures use a generic operation fallback without exposing their value", () => {
    const result = createGameCommandError("move", { secret: "native detail /private/game.pgn" });

    expect(result.kind).toBe("operation");
    expect(result).toMatchObject({
        operation: "move",
        diagnostic: expect.not.stringContaining("/private"),
    });
});

test("logger rejection retains both sanitized diagnostics and does not escape", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.logError.mockRejectedValueOnce(new Error("logger failed at /private/logger.log"));

    const result = recordGameCommandError(
        "start",
        new Error("native failed at /private/game.pgn"),
        { tabId: "tab-a", generation: 3 },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(result.diagnostic).toBe("native failed at [path]");
    expect(mocks.logError).toHaveBeenCalledWith(
        "game command start failed [tab=tab-a generation=3]: native failed at [path]",
    );
    expect(consoleError).toHaveBeenCalledWith("Game command error logging failed", {
        operation: "start",
        primaryFailure: { category: "unexpected", message: result.diagnostic },
        game: { tabId: "tab-a", generation: 3 },
        loggerFailure: { category: "unexpected", message: "logger failed at [path]" },
    });
});

test("command logging includes the captured game identity and string session", async () => {
    recordGameCommandError("move", new Error("native move failure /private/game.pgn"), {
        tabId: "tab-b",
        generation: 8,
        gameId: "tab-b-game-id",
        session: 12n,
    });
    await Promise.resolve();

    expect(mocks.logError).toHaveBeenCalledWith(
        "game command move failed [tab=tab-b generation=8 game=tab-b-game-id session=12]: native move failure [path]",
    );
});

test("all semantic errors translate through every shipped catalogue without fallback", async () => {
    const catalogues = shippedCatalogues();
    for (const { locale, translation } of catalogues) {
        const instance = await catalogueI18n(locale as Parameters<typeof catalogueI18n>[0]);
        const t = instance.t.bind(instance);
        const validation = translateGameCommandError(t, {
            kind: "validation",
            code: "missing-local-engine",
            diagnostic: "private",
        });
        expect(validation).toBe(translation["Board.Opponent.Error.MissingEngine"]);
        expect(validation).not.toContain("private");
        const enginePosition = translateGameCommandError(t, {
            kind: "validation",
            code: "engine-position-rejected",
            diagnostic: "private",
        });
        expect(enginePosition).toBe(translation["Board.Opponent.Error.EnginePosition"]);
        expect(enginePosition).not.toContain("private");
        for (const operation of Object.keys(operationKeys) as GameCommand[]) {
            const message = translateGameCommandError(t, {
                kind: "operation",
                operation,
                diagnostic: "private",
            });
            expect(message).toBe(translation[operationKeys[operation]]);
            expect(message).not.toContain("private");
        }
    }
});

test.each([
    ["unreadable", "OpeningBook.Unreadable"],
    ["missingFile", "OpeningBook.MissingFile"],
    ["indexMismatch", "OpeningBook.IndexMismatch"],
] as const)("a start refused over its opening book (%s) keeps the reason", (openingBook, key) => {
    const result = createGameCommandError(
        "start",
        new TauriCommandError({
            tag: "backend-error",
            category: "invalid-input",
            message: "The opening book could not be read",
            openingBook,
        }),
    );
    expect(result).toEqual({
        kind: "openingBook",
        failure: openingBook,
        diagnostic: "The opening book could not be read",
    });
    expect(translateGameCommandError(((name: string) => name) as TFunction, result)).toBe(key);
});

test("starting a game names the attached engine file or folder that cannot be opened", async () => {
    const error = createGameCommandError(
        "start",
        new TauriCommandError({
            tag: "backend-error",
            category: "missing-resource",
            message: "Engine file or folder unavailable: I/O failure",
            engineResource: { option: "SyzygyPath", displayName: "syzygy" },
        }),
    );
    expect(error).toMatchObject({
        kind: "engineFile",
        failure: { engineResource: { option: "SyzygyPath", displayName: "syzygy" } },
    });
    for (const { locale } of shippedCatalogues()) {
        const { t } = await catalogueI18n(locale as Parameters<typeof catalogueI18n>[0]);
        const text = translateGameCommandError(t, error);
        expect(text).toContain("SyzygyPath");
        expect(text).toContain("syzygy");
    }
});

test("starting a game with a replaced engine program says so", () => {
    const failure = (extra: { engineProgramUnavailable?: true }) =>
        translateGameCommandError(
            ((name: string) => name) as TFunction,
            createGameCommandError(
                "start",
                new TauriCommandError({
                    tag: "backend-error",
                    category: "conflict",
                    message: "Conflict",
                    ...extra,
                }),
            ),
        );
    expect(failure({ engineProgramUnavailable: true })).toBe("Engines.Program.Unavailable");
    expect(failure({})).toBe("Board.Opponent.Error.Start");
});
