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

describe("the Coach's write access preference (area 1)", () => {
    test("an absent value reads as game notes on", () => {
        const { storage } = storageOf(null);
        expect(createCoachWritesStorage(storage).getItem("k", DEFAULT_COACH_WRITES)).toEqual({
            version: 1,
            gameNotes: true,
        });
    });

    test("a stored choice reads back", () => {
        const { storage } = storageOf('{"version":1,"gameNotes":false}');
        expect(createCoachWritesStorage(storage).getItem("k", DEFAULT_COACH_WRITES)).toEqual({
            version: 1,
            gameNotes: false,
        });
    });

    test("unreadable storage, invalid JSON, a failed schema or an unknown version write nothing", () => {
        const failures: (string | (() => never))[] = [
            "{",
            "",
            '{"version":1}',
            '{"version":1,"gameNotes":"yes"}',
            '{"version":1,"gameNotes":true,"extra":1}',
            '{"version":2,"gameNotes":true}',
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
    });

    test("the unreadable sentinel is never written over the stored bytes; a readable value is", () => {
        const { storage, written } = storageOf("{");
        const writes = createCoachWritesStorage(storage);
        writes.setItem("k", UNREADABLE_COACH_WRITES);
        expect(written).toEqual([]);
        writes.setItem("k", { version: 1, gameNotes: false });
        expect(written).toEqual(['{"version":1,"gameNotes":false}']);
    });
});
