import type { Event } from "@/bindings";

/** "Name (Year)", without the year for an edition whose games carry none (year 0). */
export function tournamentLabel(event: Pick<Event, "name" | "year">): string {
    const name = event.name ?? "";
    return event.year > 0 ? `${name} (${event.year})` : name;
}
