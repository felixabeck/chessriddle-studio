import { createStore } from "jotai";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import useSWR, { SWRConfig, useSWRConfig } from "swr";
import { beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle, GameSelection } from "@/bindings";
import { databaseConversionStateAtom } from "@/state/atoms";
import { copyGamesToDatabase } from "./gameSelectionActions";

const mocks = vi.hoisted(() => ({
    show: vi.fn(),
    notify: vi.fn(),
    copy: vi.fn(),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.show } }));
vi.mock("@/components/files/notifyError", async (original) => ({
    ...(await original<typeof import("@/components/files/notifyError")>()),
    notifyUnlessCancelled: mocks.notify,
}));
vi.mock("@/platform/native", () => ({ error: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/platform/tauri", async (original) => {
    const mod = await original<typeof import("@/platform/tauri")>();
    return {
        ...mod,
        withConversionTicket: (execute: (ticket: string) => Promise<unknown>) => execute("ticket"),
        tauri: { ...mod.tauri, copyGamesToDatabase: mocks.copy },
    };
});

const source: DatabaseHandle = { id: { id: "source" }, kind: "database" };
const target = {
    file: { id: { id: "target" }, kind: "database" } as DatabaseHandle,
    title: "Club",
};
const selection: GameSelection = { query: {}, games: { kind: "only", ids: [2, 1] } };
const t = ((key: string, options?: Record<string, unknown>) =>
    options ? `${key}(${JSON.stringify(options)})` : key) as never;

function run(
    swr: Partial<Pick<Parameters<typeof copyGamesToDatabase>[0], "cache" | "mutate">> = {},
) {
    const store = createStore();
    return copyGamesToDatabase({
        source,
        selection,
        target,
        refresh: vi.fn().mockResolvedValue(undefined),
        cache: new Map(),
        mutate: vi.fn().mockResolvedValue([]),
        ...swr,
        setConversionState: (update) => store.set(databaseConversionStateAtom, update),
        setRefreshFailed: vi.fn(),
        t,
    });
}

beforeEach(() => {
    mocks.show.mockReset();
    mocks.notify.mockReset();
    mocks.copy.mockReset();
});

test("a copy sends the selection to its target and reports the count the native side added", async () => {
    mocks.copy.mockResolvedValue(2);
    await run();
    expect(mocks.copy).toHaveBeenCalledWith(
        expect.any(String),
        source,
        selection,
        target.file,
        "ticket",
    );
    expect(mocks.show).toHaveBeenCalledWith(
        expect.objectContaining({
            color: "success",
            message: expect.stringContaining('"count":2'),
        }),
    );
});

test("a copy that was probably applied warns instead of reporting a failure", async () => {
    mocks.copy.mockRejectedValue({
        tag: "backend-error",
        category: "durability",
        message: "fsync",
    });
    await expect(run()).resolves.toBeUndefined();
    expect(mocks.show).toHaveBeenCalledWith(
        expect.objectContaining({
            color: "warning",
            message: expect.stringContaining("Databases.Selection.ProbablyCopied"),
        }),
    );
    expect(mocks.notify).not.toHaveBeenCalled();
});

test("any other failure is reported and the returned promise still settles", async () => {
    const failure = {
        tag: "backend-error",
        category: "invalid-input",
        message: "no games selected",
    };
    mocks.copy.mockRejectedValue(failure);
    await expect(run()).resolves.toBeUndefined();
    expect(mocks.notify).toHaveBeenCalledWith(
        expect.stringContaining("Databases.Selection.CopyFailed"),
        failure,
        "database",
    );
});

test("a copy makes an open game list of its target read again, and no other database's", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    mocks.copy.mockResolvedValue(2);
    const read = vi.fn(async ([, file]: readonly [string, DatabaseHandle, object]) => file.id.id);
    let config!: ReturnType<typeof useSWRConfig>;
    function Lists() {
        config = useSWRConfig();
        useSWR(["games", target.file, {}] as const, read);
        useSWR(["games", source, {}] as const, read);
        return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () =>
        root.render(
            createElement(
                SWRConfig,
                { value: { provider: () => new Map(), dedupingInterval: 0 } },
                createElement(Lists),
            ),
        ),
    );
    read.mockClear();
    await act(async () => run(config));
    expect(read.mock.calls.map(([key]) => key[1])).toEqual([target.file]);
    await act(async () => root.unmount());
});
