import { expect, test } from "vitest";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import { headersToPGN } from "./chess";
import { filePauseState, isTrainingPaused } from "./trainingPause";
import { defaultTree } from "./treeReducer";

test("a chapter is paused by a Training tag reading paused, trimmed and in any case", () => {
    expect(isTrainingPaused({ other: { Training: "paused" } })).toBe(true);
    expect(isTrainingPaused({ other: { Training: " PAUSED " } })).toBe(true);
    expect(isTrainingPaused({ other: { Training: "later" } })).toBe(false);
    expect(isTrainingPaused({ other: { Section: "paused" } })).toBe(false);
    expect(isTrainingPaused({ other: {} })).toBe(false);
    expect(isTrainingPaused({})).toBe(false);
});

type ReadyDocument = Extract<RepertoireDocument, { status: "ready" }>;

function documentOf(games: { paused: boolean; read?: boolean }[], complete = true): ReadyDocument {
    return {
        status: "ready",
        revision: "r1",
        games: games.map(({ paused, read = true }, index) => ({
            index,
            stamp: `s${index}`,
            ownColor: undefined,
            color: "white",
            tree: read ? defaultTree() : undefined,
            start: [],
            usable: read,
            inTree: read,
            trainingPaused: paused,
        })),
        complete,
        gameCount: games.length,
        bytes: 0,
        color: "white",
        tree: null,
    };
}

test("a file's pause state says none, partly, all or unknown", () => {
    expect(filePauseState(documentOf([{ paused: false }, { paused: false }]))).toBe("none");
    expect(filePauseState(documentOf([]))).toBe("none");
    expect(filePauseState(documentOf([{ paused: true }, { paused: false }]))).toBe("partly");
    expect(filePauseState(documentOf([{ paused: true }, { paused: true }]))).toBe("all");
    // A chapter whose text could not be read has an unknown tag.
    expect(filePauseState(documentOf([{ paused: true }, { paused: false, read: false }]))).toBe(
        "unknown",
    );
    // A bound left chapters unread.
    expect(filePauseState(documentOf([{ paused: true }], false))).toBe("unknown");
    expect(filePauseState(null)).toBe("unknown");
    expect(
        filePauseState({
            status: "unavailable",
            error: { category: "unexpected", message: "unreadable" },
        }),
    ).toBe("unknown");
});

test("a chapter saved from its tab keeps its pause", () => {
    const headers = { ...defaultTree().headers, other: { Training: "paused" } };
    expect(headersToPGN(headers)).toContain('[Training "paused"]');
});
