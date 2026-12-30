import { describe, expect, test } from "vitest";
import type { PersonalConversation, PersonalFeedbackMessage } from "./personalCoach";
import { answerPersonalFeedback, earlierFeedback, MAX_EARLIER_FEEDBACK } from "./personalFeedback";

function feedback(text: string, answer?: PersonalFeedbackMessage["answer"]) {
    return {
        feedbackType: "bug" as const,
        text,
        message: `Suggested by the Coach\n\n${text}`,
        ...(answer ? { answer } : {}),
    };
}

function conversation(...messages: (PersonalFeedbackMessage | null)[]): PersonalConversation {
    return {
        id: "c1",
        messages: [
            { id: "q1", role: "user", text: "?" },
            ...messages.map((one, index) => ({
                id: `a${index}`,
                role: "assistant" as const,
                text: "",
                state: "completed" as const,
                ...(one ? { feedback: one } : {}),
            })),
        ],
    };
}

describe("messages to the developer", () => {
    test("the player's answer stays on the message, and a sent one stays sent", () => {
        const before = conversation(null, feedback("No clock."));
        const declined = answerPersonalFeedback(before, "c1", "a1", "declined");
        expect(declined).toEqual(conversation(null, feedback("No clock.", "declined")));
        const sent = answerPersonalFeedback(declined, "c1", "a1", "sent");
        expect(sent).toEqual(conversation(null, feedback("No clock.", "sent")));
        expect(answerPersonalFeedback(sent, "c1", "a1", "declined")).toBe(sent);
        // Another conversation is open by now, or the answer has no message.
        expect(answerPersonalFeedback(before, "c2", "a1", "sent")).toBe(before);
        expect(answerPersonalFeedback(before, "c1", "a0", "sent")).toBe(before);
    });

    test("a question carries the newest messages with what became of them", () => {
        expect(earlierFeedback(conversation(null))).toEqual([]);
        expect(
            earlierFeedback(
                conversation(
                    feedback("One.", "sent"),
                    null,
                    feedback("Two."),
                    feedback("Three.", "declined"),
                ),
            ),
        ).toEqual([
            { text: "One.", answer: "sent" },
            { text: "Two.", answer: "open" },
            { text: "Three.", answer: "declined" },
        ]);
        const many = Array.from({ length: MAX_EARLIER_FEEDBACK + 1 }, (_, n) => feedback(`${n}`));
        const carried = earlierFeedback(conversation(...many));
        expect(carried).toHaveLength(MAX_EARLIER_FEEDBACK);
        expect(carried[0].text).toBe("1");
    });
});
