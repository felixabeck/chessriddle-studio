import { expect, test } from "vitest";
import { runRatingFillJob } from "./ratingFillJobs";

test("one job runs per identity, a second start is refused, and a failed job frees its identity", async () => {
    let release!: () => void;
    const first = runRatingFillJob("a", () => new Promise<void>((resolve) => (release = resolve)));
    let secondRan = false;
    await expect(
        runRatingFillJob("a", async () => {
            secondRan = true;
        }),
    ).resolves.toBe(false);
    expect(secondRan).toBe(false);
    // Another identity is independent.
    await expect(runRatingFillJob("b", async () => undefined)).resolves.toBe(true);
    release();
    await expect(first).resolves.toBe(true);

    await expect(
        runRatingFillJob("a", async () => {
            throw new Error("write failed");
        }),
    ).rejects.toThrow("write failed");
    await expect(runRatingFillJob("a", async () => undefined)).resolves.toBe(true);
});
