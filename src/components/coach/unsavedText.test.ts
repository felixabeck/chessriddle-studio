import { describe, expect, test, vi } from "vitest";
import type { EditBase } from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import { settleBeforeExit } from "@/state/quitGate";
import {
    finishBeforeExit,
    saveUnsavedText,
    type UnsavedText,
    withUnsavedText,
} from "./unsavedText";

const typed = (fields: Partial<UnsavedText> = {}): UnsavedText => ({
    text: "Mine",
    base: 3,
    conflict: false,
    error: null,
    saving: null,
    ...fields,
});

/** Saves `edit`; `meanwhile` is the window's edit when the answer arrives. */
async function save(
    edit: UnsavedText,
    send: (text: string, base: EditBase) => Promise<string>,
    meanwhile: (sent: UnsavedText) => UnsavedText | null = (sent) => sent,
) {
    let window: UnsavedText | null = edit;
    const onStored = vi.fn();
    const onFailed = vi.fn();
    const done = saveUnsavedText({
        edit,
        text: edit.text,
        current: () => window,
        set: (next) => {
            window = next;
        },
        send,
        onStored,
        onFailed,
    });
    expect(window).toEqual({ ...edit, error: null, saving: { text: edit.text } });
    window = meanwhile(window);
    await done;
    return { window, onStored, onFailed };
}
const failing = (code: "conflict" | "storage" | "cancelled") => async () => {
    throw new NotebookCommandError(code);
};

describe("saveUnsavedText", () => {
    test("sends the text on its stamp and hands the answer on with the edit as it is by then", async () => {
        const send = vi.fn(async () => "stored");
        const { onStored, window } = await save(typed(), send, (sent) => ({
            ...sent,
            text: "Mine, longer",
        }));
        expect(send).toHaveBeenCalledWith("Mine", { kind: "loaded", updatedAt: 3 });
        expect(onStored).toHaveBeenCalledWith("stored", window);
        expect(window?.text).toBe("Mine, longer");
    });

    test("a refusal arms the replace, which a later failure keeps", async () => {
        const refused = await save(typed(), failing("conflict"));
        expect(refused.window).toEqual(typed({ conflict: true }));
        const failed = await save(refused.window!, failing("storage"));
        expect(failed.window).toEqual(typed({ conflict: true, error: "storage" }));
        const send = vi.fn(async () => "stored");
        await save(failed.window!, send);
        expect(send).toHaveBeenCalledWith("Mine", { kind: "replace" });
    });

    test("a cancelled save leaves no error", async () => {
        const { window, onFailed } = await save(typed({ error: "storage" }), failing("cancelled"));
        expect(window).toEqual(typed());
        expect(onFailed).toHaveBeenCalledTimes(1);
    });

    test("an answer changes neither a newer edit nor a dropped one", async () => {
        const newer = typed({ text: "Newer", saving: { text: "Mine" } });
        for (const meanwhile of [newer, null]) {
            const failed = await save(typed(), failing("storage"), () => meanwhile);
            expect(failed.window).toBe(meanwhile);
            expect(failed.onFailed.mock.calls[0][1]).toBeNull();
            const stored = await save(
                typed(),
                async () => "stored",
                () => meanwhile,
            );
            expect(stored.onStored).toHaveBeenCalledWith("stored", null);
        }
    });
});

test("withUnsavedText keeps the newest edit last and drops one for null", () => {
    const edits = withUnsavedText(
        { a: typed(), b: typed(), c: typed() },
        "a",
        typed({ text: "A" }),
    );
    expect(Object.keys(edits)).toEqual(["b", "c", "a"]);
    expect(Object.keys(withUnsavedText(edits, "b", null))).toEqual(["c", "a"]);
});

test("the end of Studio waits for every running save, also one that fails", async () => {
    const warn = vi.fn();
    let store!: (answer: string) => void;
    let refuse!: (cause: Error) => void;
    const saved = save(typed(), () => new Promise((resolve) => (store = resolve)));
    const failed = finishBeforeExit(new Promise((_, reject) => (refuse = reject)));
    const ended = vi.fn();
    const ending = settleBeforeExit(undefined, warn).then(ended);

    refuse(new Error("store gone"));
    await expect(failed).rejects.toThrow("store gone");
    await new Promise((resolve) => setTimeout(resolve));
    expect(ended).not.toHaveBeenCalled();

    store("stored");
    await saved;
    await ending;
    expect(ended).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
});
