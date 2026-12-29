import { describe, expect, test } from "vitest";
import { newPersonalConversation, type PersonalConversation } from "./personalCoach";
import {
    markTasksProposalAdded,
    setProposedTaskKept,
    setTasksProposalAdding,
} from "./personalTasksProposal";

describe("the added mark of proposed tasks (step 20, D)", () => {
    const tasksProposal = { reason: "r", tasks: [] };
    function conversation(id: string) {
        return {
            ...newPersonalConversation(),
            id,
            messages: [
                { id: "q", role: "user" as const, text: "Plan my week" },
                {
                    id: "a",
                    role: "assistant" as const,
                    state: "completed" as const,
                    text: "Here.",
                    tasksProposal,
                },
                {
                    id: "b",
                    role: "assistant" as const,
                    state: "completed" as const,
                    text: "No tasks.",
                },
            ],
        };
    }
    const proposalOf = (c: PersonalConversation) => {
        const message = c.messages[1];
        return message.role === "assistant" ? message.tasksProposal : undefined;
    };
    const added = { count: 2, firstDay: "2026-12-10" };

    test("marks the named message of the named conversation once", () => {
        const before = conversation("c-1");
        const marked = markTasksProposalAdded(before, "c-1", "a", added);
        const answer = marked.messages[1];
        expect(answer.role === "assistant" && answer.tasksProposal?.added).toEqual(added);
        expect(before.messages).toEqual(conversation("c-1").messages);
        expect(
            markTasksProposalAdded(marked, "c-1", "a", { count: 9, firstDay: "2026-12-11" }),
        ).toBe(marked);
    });

    test("an add is claimed once, ended on failure, and ended by the added mark", () => {
        const start: PersonalConversation = conversation("c-1");
        const claimed = setTasksProposalAdding(start, "c-1", "a", true);
        expect(claimed).not.toBe(start);
        expect(proposalOf(claimed)?.adding).toBe(true);
        // A second claim gets nothing.
        expect(setTasksProposalAdding(claimed, "c-1", "a", true)).toBe(claimed);
        // A failed add ends the claim; a new one may start.
        const ended = setTasksProposalAdding(claimed, "c-1", "a", false);
        expect(proposalOf(ended)).toEqual(tasksProposal);
        expect(setTasksProposalAdding(ended, "c-1", "a", false)).toBe(ended);
        // The added mark ends the claim, and nothing claims again afterwards.
        const added = markTasksProposalAdded(claimed, "c-1", "a", {
            count: 1,
            firstDay: "2026-12-10",
        });
        expect(proposalOf(added)?.adding).toBeUndefined();
        expect(proposalOf(added)?.added).toEqual({ count: 1, firstDay: "2026-12-10" });
        expect(setTasksProposalAdding(added, "c-1", "a", true)).toBe(added);
    });

    test("a task is left out and kept again until an add starts", () => {
        const start: PersonalConversation = conversation("c-1");
        expect(setProposedTaskKept(start, "c-1", "a", 1, true)).toBe(start);
        const one = setProposedTaskKept(start, "c-1", "a", 1, false);
        expect(proposalOf(one)?.unticked).toEqual([1]);
        expect(setProposedTaskKept(one, "c-1", "a", 1, false)).toBe(one);
        const two = setProposedTaskKept(one, "c-1", "a", 0, false);
        expect(proposalOf(setProposedTaskKept(two, "c-1", "a", 1, true))?.unticked).toEqual([0]);
        // With every task kept again the proposal is the one that came.
        expect(proposalOf(setProposedTaskKept(one, "c-1", "a", 1, true))).toEqual(tasksProposal);
        // A running add and the result fix the choice, which stays with them.
        const adding = setTasksProposalAdding(one, "c-1", "a", true);
        expect(setProposedTaskKept(adding, "c-1", "a", 1, true)).toBe(adding);
        const done = markTasksProposalAdded(adding, "c-1", "a", added);
        expect(proposalOf(done)?.unticked).toEqual([1]);
        expect(setProposedTaskKept(done, "c-1", "a", 1, true)).toBe(done);
    });

    test("another conversation, another message or one without tasks is not marked", () => {
        const current = conversation("c-2");
        expect(markTasksProposalAdded(current, "c-1", "a", added)).toBe(current);
        expect(markTasksProposalAdded(current, "c-2", "missing", added)).toBe(current);
        expect(markTasksProposalAdded(current, "c-2", "b", added)).toBe(current);
        expect(markTasksProposalAdded(current, "c-2", "q", added)).toBe(current);
    });
});
