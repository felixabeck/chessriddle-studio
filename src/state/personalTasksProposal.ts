import { changeAnswer } from "./personalAnswerChange";
import type { PersonalConversation } from "./personalCoach";

/*
 * What the player does with the tasks an answer proposed (step 20, D). Apart from
 * `personalCoach.ts`, which loads at startup; only the card under the answer needs these.
 */

/**
 * Keeps (`true`) or leaves out (`false`) one of an answer's proposed tasks (step 20, D). Changes
 * nothing once an add runs or the tasks were added.
 */
export function setProposedTaskKept(
    conversation: PersonalConversation,
    conversationId: string,
    messageId: string,
    index: number,
    kept: boolean,
): PersonalConversation {
    return changeAnswer(conversation, conversationId, messageId, (message) => {
        const proposal = message.tasksProposal;
        if (!proposal || proposal.adding || proposal.added) return null;
        const { unticked: before = [], ...rest } = proposal;
        if (before.includes(index) === !kept) return null;
        const unticked = kept ? before.filter((other) => other !== index) : [...before, index];
        return {
            ...message,
            tasksProposal: unticked.length > 0 ? { ...rest, unticked } : rest,
        };
    });
}

/**
 * Starts (`true`) or ends (`false`) the add of an answer's proposed tasks (step 20, D). Starting
 * changes nothing when an add runs or the tasks were added, so the caller can tell from the
 * returned object whether it may add.
 */
export function setTasksProposalAdding(
    conversation: PersonalConversation,
    conversationId: string,
    messageId: string,
    adding: boolean,
): PersonalConversation {
    return changeAnswer(conversation, conversationId, messageId, (message) => {
        const proposal = message.tasksProposal;
        if (!proposal || proposal.added) return null;
        if (adding) {
            return proposal.adding
                ? null
                : { ...message, tasksProposal: { ...proposal, adding: true } };
        }
        if (!proposal.adding) return null;
        const { adding: _ended, ...rest } = proposal;
        return { ...message, tasksProposal: rest };
    });
}

/** Marks an answer's proposed tasks as added (step 20, D), once, ending its add. */
export function markTasksProposalAdded(
    conversation: PersonalConversation,
    conversationId: string,
    messageId: string,
    added: { count: number; firstDay: string },
): PersonalConversation {
    return changeAnswer(conversation, conversationId, messageId, (message) => {
        const proposal = message.tasksProposal;
        if (!proposal || proposal.added) return null;
        const { adding: _ended, ...rest } = proposal;
        return { ...message, tasksProposal: { ...rest, added } };
    });
}
