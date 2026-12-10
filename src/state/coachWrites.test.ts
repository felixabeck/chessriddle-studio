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

describe("the Coach's write access preference (areas 1, 2 and 3)", () => {
    test("an absent value reads as every switch on", () => {
        const { storage } = storageOf(null);
        expect(createCoachWritesStorage(storage).getItem("k", DEFAULT_COACH_WRITES)).toEqual({
            version: 3,
            gameNotes: true,
            gameComments: true,
            training: true,
        });
    });

    test("a stored choice reads back", () => {
        const { storage } = storageOf(
            '{"version":3,"gameNotes":true,"gameComments":false,"training":false}',
        );
        expect(createCoachWritesStorage(storage).getItem("k", DEFAULT_COACH_WRITES)).toEqual({
            version: 3,
            gameNotes: true,
            gameComments: false,
            training: false,
        });
    });

    test("a valid version 2 keeps its choices and turns the training side on", () => {
        const { storage, written } = storageOf(
            '{"version":2,"gameNotes":false,"gameComments":false}',
        );
        expect(createCoachWritesStorage(storage).getItem("k", DEFAULT_COACH_WRITES)).toEqual({
            version: 3,
            gameNotes: false,
            gameComments: false,
            training: true,
        });
        expect(written).toEqual([]);
    });

    test("a valid version 1 keeps its game-notes choice and turns the rest on", () => {
        for (const gameNotes of [true, false]) {
            const { storage, written } = storageOf(JSON.stringify({ version: 1, gameNotes }));
            expect(createCoachWritesStorage(storage).getItem("k", DEFAULT_COACH_WRITES)).toEqual({
                version: 3,
                gameNotes,
                gameComments: true,
                training: true,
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
            '{"version":3,"gameNotes":true,"gameComments":true,"training":"yes"}',
            '{"version":4,"gameNotes":true,"gameComments":true,"training":true}',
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
        expect(UNREADABLE_COACH_WRITES).toMatchObject({
            gameNotes: false,
            gameComments: false,
            training: false,
        });
    });

    test("the unreadable sentinel is never written over the stored bytes; a readable value is", () => {
        const { storage, written } = storageOf("{");
        const writes = createCoachWritesStorage(storage);
        writes.setItem("k", UNREADABLE_COACH_WRITES);
        expect(written).toEqual([]);
        writes.setItem("k", { version: 3, gameNotes: false, gameComments: true, training: false });
        expect(written).toEqual([
            '{"version":3,"gameNotes":false,"gameComments":true,"training":false}',
        ]);
    });
});
