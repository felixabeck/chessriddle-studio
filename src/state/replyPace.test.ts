import { getDefaultStore } from "jotai";
import { expect, test } from "vitest";
import { currentReplyDelay, replyPaceAtom } from "./replyPace";

test("the stored reply speed sets the pause and reaches storage", () => {
    const store = getDefaultStore();
    expect(currentReplyDelay()).toBe(700);
    store.set(replyPaceAtom, "slow");
    expect(currentReplyDelay()).toBe(1500);
    expect(localStorage.getItem("endgame-reply-pace")).toBe(JSON.stringify("slow"));
    store.set(replyPaceAtom, "instant");
    expect(currentReplyDelay()).toBe(0);
    store.set(replyPaceAtom, "normal");
});
