import { createInstance } from "i18next";
import { afterEach, expect, test, vi } from "vitest";
import i18n from "@/i18n";
import { catalogueI18n } from "@/tests/catalogues";
import { persistStorageWriteError, persistTreeSaveError } from "./storageWriteError";

afterEach(() => vi.restoreAllMocks());

test.each([42, null, undefined])(
    "wraps a non-Error storage failure with its original cause: %s",
    (cause) => {
        const reported = persistStorageWriteError(cause);

        expect(reported.message).toBe(
            "Could not save this game. Session storage rejected the write.",
        );
        expect(reported.cause).toBe(cause);
    },
);

test("recognizes a plain quota-shaped failure and retains its cause", () => {
    const cause = { name: "QuotaExceededError" };

    expect(persistStorageWriteError(cause)).toMatchObject({
        message:
            "Could not open the game: the browser's session storage is full. Close some open tabs and try again.",
        cause,
    });
});

test("a full storage names the unsaved changes of an open game", () => {
    const cause = { name: "QuotaExceededError" };

    expect(persistTreeSaveError(cause)).toMatchObject({
        message:
            "Your last changes to this game are not stored yet: the storage for open tabs is full. Save the game or close other tabs.",
        cause,
    });
    const other = new Error("disk went away");
    expect(persistTreeSaveError(other)).toBe(other);
});

test("returns a non-quota Error as-is", () => {
    const cause = new Error("disk went away");
    expect(persistStorageWriteError(cause)).toBe(cause);
});

test("both refusals are shown in the app language", async () => {
    vi.spyOn(i18n, "t").mockImplementation((await catalogueI18n("de-DE")).t);

    expect(persistStorageWriteError({ name: "QuotaExceededError" }).message).toBe(
        "Die Partie konnte nicht geöffnet werden: Der Sitzungsspeicher des Browsers ist voll. Schließe einige offene Tabs und versuche es erneut.",
    );
    expect(persistStorageWriteError(null).message).toBe(
        "Diese Partie konnte nicht gespeichert werden. Der Sitzungsspeicher hat das Schreiben abgelehnt.",
    );
});

test("a refusal before i18next is initialized is shown in English", () => {
    vi.spyOn(i18n, "t").mockImplementation(createInstance().t);

    expect(persistStorageWriteError({ name: "QuotaExceededError" }).message).toContain(
        "session storage is full",
    );
});
