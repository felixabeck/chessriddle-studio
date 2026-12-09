import { describe, expect, test, vi } from "vitest";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));

import {
    type AiUserMessage,
    keepNewestPictures,
    MAX_KEPT_CHAT_PICTURES,
    userHistoryItem,
} from "./aiTurnController";
import { assistantHistory } from "./assistant";

const picture = (index: number) => `data:image/jpeg;base64,${index}`;

function question(id: string, pictures: number, first: number): AiUserMessage {
    return {
        id,
        role: "user",
        text: id,
        pictures: Array.from({ length: pictures }, (_, index) => picture(first + index)),
    };
}

describe("pictures of a conversation", () => {
    test("only the newest pictures keep their data; every question keeps its count", () => {
        expect(MAX_KEPT_CHAT_PICTURES).toBe(12);
        // Five questions with three pictures each: the oldest three pictures lose their data.
        const messages = Array.from({ length: 5 }, (_, index) =>
            question(`q${index}`, 3, index * 3),
        );
        const kept = keepNewestPictures(messages);
        expect(kept[0].pictures).toEqual([null, null, null]);
        for (const message of kept.slice(1)) {
            expect(message.pictures?.every((entry) => entry !== null)).toBe(true);
        }
        // The history still sends the original count.
        expect(kept.map((message) => userHistoryItem(message).pictures)).toEqual([3, 3, 3, 3, 3]);
    });

    test("a question without pictures sends no count", () => {
        expect(userHistoryItem({ id: "q", role: "user", text: "Hi" })).toEqual({
            role: "user",
            text: "Hi",
        });
    });

    test("the Assistant's history carries a completed question's picture count", () => {
        const history = assistantHistory({
            id: "c",
            messages: [
                { ...question("What is this panel?", 2, 0) },
                {
                    id: "a",
                    role: "assistant",
                    segments: [{ type: "text", text: "Engines." }],
                    state: "completed",
                },
            ],
        });
        expect(history).toEqual([
            { role: "user", text: "What is this panel?", pictures: 2 },
            { role: "assistant", text: "Engines." },
        ]);
    });
});
