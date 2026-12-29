import type { CoachReading } from "@/components/assistant/coachReading";

/** An answer being read aloud, for tests of what ends a reading. */
export function playingReading(over: Partial<CoachReading> = {}): CoachReading {
    return {
        jobId: "job-1",
        messageId: "a0",
        status: "playing",
        marker: null,
        chunk: null,
        sources: [],
        speed: 1,
        voice: null,
        byItself: false,
        ...over,
    };
}
