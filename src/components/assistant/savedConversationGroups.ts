import type { SavedConversationEntry } from "@/bindings";
import { addCalendarDays, localTodayCalendarDate } from "@/utils/coach/week";

export type ConversationPeriod = "today" | "yesterday" | "lastSevenDays" | "older";

export type ConversationGroup = {
    period: ConversationPeriod;
    conversations: SavedConversationEntry[];
};

/**
 * The conversations by the local calendar day of their last change, in the order given (newest
 * first). The last seven days are today and the six before it; a time after `now` (the clock was
 * set back) counts as today.
 */
export function groupConversations(
    conversations: readonly SavedConversationEntry[],
    now: number,
): ConversationGroup[] {
    const today = localTodayCalendarDate(new Date(now));
    const yesterday = addCalendarDays(today, -1);
    const weekStart = addCalendarDays(today, -6);
    const groups: ConversationGroup[] = [];
    for (const conversation of conversations) {
        const day = localTodayCalendarDate(new Date(conversation.updatedAt));
        const period: ConversationPeriod =
            day >= today
                ? "today"
                : day === yesterday
                  ? "yesterday"
                  : day >= weekStart
                    ? "lastSevenDays"
                    : "older";
        const last = groups.at(-1);
        if (last?.period === period) last.conversations.push(conversation);
        else groups.push({ period, conversations: [conversation] });
    }
    return groups;
}

/** The conversations whose name or title contains `query`, in any letter case. */
export function matchingConversations(
    conversations: readonly SavedConversationEntry[],
    query: string,
): readonly SavedConversationEntry[] {
    const wanted = query.trim().toLocaleLowerCase();
    if (!wanted) return conversations;
    return conversations.filter(({ name, title }) =>
        [name, title].some((text) => text?.toLocaleLowerCase().includes(wanted)),
    );
}
