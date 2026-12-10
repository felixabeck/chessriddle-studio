import { describe, expect, test } from "vitest";
import {
    createCoachWritesStorage,
    DEFAULT_COACH_WRITES,
    UNREADABLE_COACH_WRITES,
} from "./atoms/coachWrites";

function storageOf(value: string | null | (() => never)) {
    const written: string[] = [];
    return {
        written,
        storage: {
            getItem: () => (typeof value === "function" ? value() : value),
            setItem: (_key: string, next: string) => {
                written.push(next);
            },
            removeItem: () => {},
        },
    };
}

describe("the Coach's write access preference (areas 1 and 2)", () => {
    test("an absent value reads as both switches on", () => {
        const { storage } = storageOf(null);
        expect(createCoachWritesStorage(storage).getItem("k", DEFAULT_COACH_WRITES)).toEqual({
            version: 2,
            gameNotes: true,
            gameComments: true,
        });
    });

    test("a stored choice reads back", () => {
        const { storage } = storageOf('{"version":2,"gameNotes":true,"gameComments":false}');
        expect(createCoachWritesStorage(storage).getItem("k", DEFAULT_COACH_WRITES)).toEqual({
            version: 2,
            gameNotes: true,
            gameComments: false,
        });
    });

    test("a valid version 1 keeps its game-notes choice and turns game comments on", () => {
        for (const gameNotes of [true, false]) {
            const { storage, written } = storageOf(JSON.stringify({ version: 1, gameNotes }));
            expect(createCoachWritesStorage(storage).getItem("k", DEFAULT_COACH_WRITES)).toEqual({
                version: 2,
                gameNotes,
                gameComments: true,
            });
            expect(written).toEqual([]);
        }
    });

    test("unreadable storage, invalid JSON, a failed schema or an unknown version write nothing", () => {
        const failures: (string | (() => never))[] = [
            "{",
            "",
            '{"version":1}',
            '{"version":1,"gameNotes":"yes"}',
            '{"version":1,"gameNotes":true,"extra":1}',
            '{"version":1,"gameNotes":true,"gameComments":false}',
            '{"version":2,"gameNotes":true}',
            '{"version":2,"gameNotes":true,"gameComments":"no"}',
            '{"version":2,"gameNotes":true,"gameComments":true,"extra":1}',
            '{"version":3,"gameNotes":true,"gameComments":true}',
            () => {
                throw new Error("storage unavailable");
            },
        ];
        for (const value of failures) {
            const { storage, written } = storageOf(value);
            expect(createCoachWritesStorage(storage).getItem("k", DEFAULT_COACH_WRITES)).toEqual(
                UNREADABLE_COACH_WRITES,
            );
            expect(written).toEqual([]);
        }
        expect(UNREADABLE_COACH_WRITES).toMatchObject({ gameNotes: false, gameComments: false });
    });

    test("the unreadable sentinel is never written over the stored bytes; a readable value is", () => {
        const { storage, written } = storageOf("{");
        const writes = createCoachWritesStorage(storage);
        writes.setItem("k", UNREADABLE_COACH_WRITES);
        expect(written).toEqual([]);
        writes.setItem("k", { version: 2, gameNotes: false, gameComments: true });
        expect(written).toEqual(['{"version":2,"gameNotes":false,"gameComments":true}']);
    });
});
