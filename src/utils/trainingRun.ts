import type {
    RunExercise,
    RunJump,
    RunPhase,
    RunPosition,
    RunResult,
    RunSection,
    TrainingRun,
} from "@/bindings";

const MINUTE_MS = 60_000;

/**
 * Where a run stands on this computer. The server owns the position but does not count the
 * exercises of a timer section, so `exercise` is this client's count there.
 */
export type RunPointer = { section: number; exercise: number; results: number };

/** Monotonic times from which the run and its current section count. */
export type RunClock = { startedAt: number; sectionStartedAt: number };

/** What a result does to the position besides the ordinary step, as the server wants it named. */
export type RunTransition = { sectionComplete: boolean; jump: RunJump | null };

type Template = Pick<
    TrainingRun,
    "sections" | "totalMinutes" | "warmupMinutes" | "cooldownMinutes"
>;

export function currentSection(
    run: Pick<TrainingRun, "sections">,
    pointer: RunPointer,
): RunSection | null {
    return run.sections[pointer.section] ?? null;
}

/** The puzzle to solve now; null for a coordinates round. A timer section's last one repeats. */
export function currentExercise(
    run: Pick<TrainingRun, "sections">,
    pointer: RunPointer,
): RunExercise | null {
    const content = currentSection(run, pointer)?.content;
    if (!content || content.kind === "coordinates") return null;
    const { exercises } = content;
    return (
        (content.kind === "timer"
            ? exercises[Math.min(pointer.exercise, exercises.length - 1)]
            : exercises[pointer.exercise]) ?? null
    );
}

const spentMs = (results: readonly RunResult[]) =>
    results.reduce((sum, { seconds }) => sum + seconds * 1000, 0);

/** The position and the clock of a run read from the server: a pause does not count as time. */
export function resumeRun(run: TrainingRun, now: number): { pointer: RunPointer; clock: RunClock } {
    const inSection = run.results.filter(({ sectionIndex }) => sectionIndex === run.sectionIndex);
    return {
        pointer: {
            section: run.sectionIndex,
            exercise:
                run.sections[run.sectionIndex]?.content.kind === "timer"
                    ? inSection.length
                    : run.exerciseIndex,
            results: run.results.length,
        },
        clock: {
            startedAt: now - spentMs(run.results),
            sectionStartedAt: now - spentMs(inSection),
        },
    };
}

/** The position after a stored result. */
export function advanceRun(
    run: Pick<TrainingRun, "sections">,
    pointer: RunPointer,
    position: RunPosition,
): RunPointer {
    const stays =
        position.sectionIndex === pointer.section &&
        currentSection(run, pointer)?.content.kind === "timer";
    return {
        section: position.sectionIndex,
        exercise: stays ? pointer.exercise + 1 : position.exerciseIndex,
        results: position.results,
    };
}

/**
 * Whether the current timer section's time is over. Its share is taken of the time still left when
 * it started, among the timer sections not finished yet, so that earlier sections that ran long or
 * short still leave a run of the planned length.
 */
function timerExpired(run: Template, pointer: RunPointer, clock: RunClock, now: number): boolean {
    const content = currentSection(run, pointer)?.content;
    if (content?.kind !== "timer") return false;
    const shares = run.sections
        .slice(pointer.section)
        .reduce((sum, { content: c }) => (c.kind === "timer" ? sum + c.share : sum), 0);
    if (shares <= 0) return false;
    const cooldown = run.sections.some(({ phase }) => phase === "cooldown")
        ? run.cooldownMinutes
        : 0;
    const left = Math.max(
        0,
        (run.totalMinutes - cooldown) * MINUTE_MS - (clock.sectionStartedAt - clock.startedAt),
    );
    return now - clock.sectionStartedAt >= (content.share / shares) * left;
}

const laterPhase = (run: Template, pointer: RunPointer, phase: RunPhase) =>
    run.sections.findIndex((section) => section.phase === phase) > pointer.section;

/**
 * The website's rules for what a result ends, asked when the result is sent. Nothing interrupts an
 * exercise: a time that ran out counts with its result. Only a run with a warm-up budget may leave
 * the warm-up early or end by time; every run may move on to its cool-down.
 */
export function runTransition(
    run: Template,
    pointer: RunPointer,
    clock: RunClock,
    now: number,
): RunTransition {
    const sectionComplete = timerExpired(run, pointer, clock, now);
    const section = currentSection(run, pointer);
    if (!section) return { sectionComplete, jump: null };
    const { phase, content } = section;
    const elapsed = now - clock.startedAt;
    const budget = run.warmupMinutes;
    const cooldownAhead = laterPhase(run, pointer, "cooldown");

    if (budget !== null && elapsed >= run.totalMinutes * MINUTE_MS) {
        const leavesSection =
            content.kind === "timer"
                ? sectionComplete
                : content.kind === "coordinates" ||
                  pointer.exercise + 1 >= content.exercises.length;
        const entersCooldown =
            leavesSection && run.sections[pointer.section + 1]?.phase === "cooldown";
        if (phase === "cooldown" || (phase === "main" && cooldownAhead) || entersCooldown)
            return { sectionComplete, jump: "end" };
    }
    if (
        budget !== null &&
        phase === "warmup" &&
        laterPhase(run, pointer, "main") &&
        elapsed >= budget * MINUTE_MS
    )
        return { sectionComplete: true, jump: "main" };
    if (
        phase === "main" &&
        cooldownAhead &&
        elapsed >= (run.totalMinutes - run.cooldownMinutes) * MINUTE_MS
    )
        return { sectionComplete: true, jump: "cooldown" };
    return { sectionComplete, jump: null };
}

export const RUN_PHASES = ["warmup", "main", "cooldown"] as const satisfies readonly RunPhase[];

export type PhaseTally = { phase: RunPhase; correct: number; total: number; skipped: number };

/**
 * Right answers per phase the run has. Skipped exercises and coordinates rounds have no verdict and
 * stay out of the count.
 */
export function phaseTallies(run: Pick<TrainingRun, "sections" | "results">): PhaseTally[] {
    return RUN_PHASES.filter((phase) =>
        run.sections.some((section) => section.phase === phase),
    ).map((phase) => {
        const results = run.results.filter(
            (result) =>
                (result.phase ?? run.sections[result.sectionIndex ?? -1]?.phase ?? "main") ===
                phase,
        );
        const judged = results.filter(({ skipped, correct }) => !skipped && correct !== null);
        return {
            phase,
            correct: judged.filter(({ correct }) => correct).length,
            total: judged.length,
            skipped: results.filter(({ skipped }) => skipped).length,
        };
    });
}

/** The time spent on exercises; a pause between them does not count. */
export function runSeconds(run: Pick<TrainingRun, "results">): number {
    return Math.round(spentMs(run.results) / 1000);
}
