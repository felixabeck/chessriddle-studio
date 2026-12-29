import { describe, expect, test, vi } from "vitest";
import { createElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createStore, Provider } from "jotai";
import type { AiModelSelectionState } from "@/components/panels/coach/AiModelSelection";
import type { LocalEngine } from "@/utils/engines";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));
vi.mock("./coachReading", () => ({ stopReading: vi.fn() }));
vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));

const { startBlocker, useStartProcedure } = await import("./personalCoachStart");
const { personalConversationAtom } = await import("@/state/personalCoach");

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
        problem: over.modelsFailed ? "network" : null,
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
            selection: selection({ connection: false, model: false }),
            connectionAccepted: false,
            board: { ...board, engine: null },
            running: true,
        };
        expect(startBlocker(all)).toBe("noConnection");
        expect(
            startBlocker({ ...all, selection: selection({ model: false, modelsFailed: true }) }),
        ).toBe("modelsFailed");
        // The keyring does not answer for the chosen connection: one is chosen, but not usable.
        expect(
            startBlocker({
                ...all,
                selection: selection({ connection: false, model: false, modelsFailed: true }),
            }),
        ).toBe("modelsFailed");
        expect(startBlocker({ ...all, selection: selection({ model: false }) })).toBe(
            "noticeNotAccepted",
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

describe("useStartProcedure (step 4, K5)", () => {
    test("a newer start ends an older one whose question is still open, and only the newer sends", async () => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        const store = createStore();
        store.set(personalConversationAtom, {
            id: "c",
            messages: [{ id: "q1", role: "user", text: "Earlier" }],
        });
        let procedure!: ReturnType<typeof useStartProcedure>;
        function Harness() {
            procedure = useStartProcedure({ blocker: null, connection: "conn-1" });
            return null;
        }
        const container = document.createElement("div");
        const root = createRoot(container);
        await act(async () => {
            root.render(createElement(Provider, { store }, createElement(Harness)));
        });
        const work = (send: () => void) => ({
            stillValid: () => true,
            prepare: async () => "ready" as const,
            failedNotice: "",
            send,
        });
        const firstSend = vi.fn();
        let firstEnded = false;
        let first!: Promise<void>;
        await act(async () => {
            first = procedure.begin(work(firstSend)).then(() => {
                firstEnded = true;
            });
        });
        expect(procedure.question).not.toBeNull();
        const secondSend = vi.fn();
        let second!: Promise<void>;
        await act(async () => {
            second = procedure.begin(work(secondSend));
        });
        // The older start ended as "not now" instead of waiting forever.
        await act(async () => first);
        expect(firstEnded).toBe(true);
        expect(firstSend).not.toHaveBeenCalled();
        await act(async () => procedure.question!("continue"));
        await act(async () => second);
        expect(secondSend).toHaveBeenCalledTimes(1);
        expect(firstSend).not.toHaveBeenCalled();
        await act(async () => root.unmount());
    });
});
