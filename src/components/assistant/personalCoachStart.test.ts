import { describe, expect, test, vi } from "vitest";
import type { AiModelSelectionState } from "@/components/panels/coach/AiModelSelection";
import type { LocalEngine } from "@/utils/engines";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));

const { startBlocker } = await import("./personalCoachStart");

const engine = { id: "e" } as unknown as LocalEngine;

function selection(over: {
    connection?: boolean;
    model?: boolean;
    modelsFailed?: boolean;
}): AiModelSelectionState {
    const connection = over.connection === false ? null : "conn-1";
    return {
        chosen: {
            connection: connection ? { handle: connection } : null,
            model: over.model === false ? null : { id: "m" },
            effort: null,
        },
        connection,
        modelsState: over.modelsFailed
            ? { status: "failed", connection }
            : { status: "ready", connection, models: [] },
    } as unknown as AiModelSelectionState;
}

describe("startBlocker (step 4, K3 and K5)", () => {
    const board = { tab: "t", tree: {} as never, engine, referenceDb: null };
    const everything = {
        selection: selection({}),
        connectionAccepted: true,
        board,
        running: false,
    };

    test("nothing missing: no blocker", () => {
        expect(startBlocker(everything)).toBeNull();
    });

    test("names the first missing thing in the plan's order", () => {
        const all = {
            selection: selection({ connection: false, model: false, modelsFailed: true }),
            connectionAccepted: false,
            board: { ...board, engine: null },
            running: true,
        };
        expect(startBlocker(all)).toBe("noConnection");
        expect(
            startBlocker({ ...all, selection: selection({ model: false, modelsFailed: true }) }),
        ).toBe("modelsFailed");
        expect(startBlocker({ ...all, selection: selection({ model: false }) })).toBe(
            "notTurnedOn",
        );
        expect(
            startBlocker({
                ...all,
                selection: selection({ model: false }),
                connectionAccepted: true,
            }),
        ).toBe("noModel");
        expect(startBlocker({ ...all, selection: selection({}), connectionAccepted: true })).toBe(
            "noEngine",
        );
        expect(startBlocker({ ...everything, running: true })).toBe("running");
    });

    test("away from the board no engine is needed", () => {
        expect(startBlocker({ ...everything, board: undefined })).toBeNull();
    });
});
