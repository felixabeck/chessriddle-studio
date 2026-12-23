import { describe, expect, it, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import type {
    CombinedDatabaseInfo,
    DatabaseCatalogEntry,
    DownloadableDatabaseInfo,
    ManagedDatabaseInfo,
} from "@/utils/db";
import type { CarryChoicesTo } from "./databaseReplacement";
import {
    MissingSourceError,
    planReferenceInstall,
    runReferenceInstall,
    SOURCE_SETTLE_INTERVAL_MS,
    SOURCE_SETTLE_LIMIT_MS,
    type SourceStep,
} from "./referenceDatabase";

const download = (title: string, release: string): DownloadableDatabaseInfo => ({
    title,
    description: "",
    player_count: 1,
    game_count: 10,
    storage_size: 1000,
    downloadLink: `https://example.org/${title}.zst`,
    sha256: "a".repeat(64),
    signature: "sig",
    credit: {
        author: title,
        website: "https://example.org",
        license: { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
        release,
    },
});
const combined: CombinedDatabaseInfo = {
    kind: "combined",
    title: "Reference",
    description: "",
    formerTitles: ["Old Reference"],
    sources: ["Base", "Broadcasts"],
    optionalSources: ["Correspondence"],
};
const catalog: DatabaseCatalogEntry[] = [
    download("Base", "2026-12"),
    download("Broadcasts", "2026-11"),
    combined,
    download("Correspondence", "2024-08"),
];

const handle = (name: string) => ({ id: { id: name }, kind: "database" }) as DatabaseHandle;

function installed(
    title: string,
    release: string | null,
    extra: Partial<ManagedDatabaseInfo> = {},
): ManagedDatabaseInfo {
    return {
        type: "success",
        file: handle(title),
        filename: `${title}.db3`,
        title,
        description: "",
        player_count: 1,
        event_count: 1,
        game_count: 1,
        storage_size: "1",
        indexed: true,
        catalog_release: release,
        ...extra,
    } as ManagedDatabaseInfo;
}

/** The Library row of a database Studio is still checking or upgrading. */
const preparing = (title: string): ManagedDatabaseInfo =>
    ({
        type: "error",
        file: handle(title),
        filename: `${title}.db3`,
        indexed: false,
        transient: "upgrading",
        error: "upgrading",
    }) as ManagedDatabaseInfo;

const plan = (
    databases: ManagedDatabaseInfo[],
    options: { selected?: string[]; filenames?: string[]; busy?: string } = {},
) =>
    planReferenceInstall(
        catalog,
        combined,
        options.selected ?? [],
        databases,
        options.filenames ?? databases.map((database) => database.filename),
        (entry) => entry.title === options.busy,
    );

describe("planReferenceInstall", () => {
    it("reuses a current source, replaces an older release and downloads a missing one", () => {
        const result = plan(
            [installed("Base", "2026-12"), installed("Correspondence", "2024-01")],
            {
                selected: ["Correspondence"],
            },
        );
        expect(result.blocked).toBeUndefined();
        if (result.blocked) return;
        expect(result.steps.map((step) => [step.action, step.entry.title])).toEqual([
            ["reuse", "Base"],
            ["download", "Broadcasts"],
            ["replace", "Correspondence"],
        ]);
        expect(result.catalogSources).toEqual({
            Base: "2026-12",
            Broadcasts: "2026-11",
            Correspondence: "2024-08",
        });
        expect(result.requiredBytes).toBe(6000);
    });

    it("replaces a first issue of the same release when the catalog re-issues it", () => {
        const reissued = catalog.map((entry) =>
            entry.title === "Base" && "credit" in entry && entry.credit
                ? { ...entry, credit: { ...entry.credit, edition: 2 } }
                : entry,
        );
        const result = planReferenceInstall(
            reissued,
            combined,
            [],
            [installed("Base", "2026-12"), installed("Broadcasts", "2026-11")],
            ["Base.db3", "Broadcasts.db3"],
            () => false,
        );
        expect(result.blocked).toBeUndefined();
        if (result.blocked) return;
        expect(result.steps.map((step) => [step.action, step.entry.title])).toEqual([
            ["replace", "Base"],
            ["reuse", "Broadcasts"],
        ]);
        expect(result.catalogSources).toEqual({ Base: "2026-12.2", Broadcasts: "2026-11" });
    });

    it("leaves out an optional source that is not selected", () => {
        const result = plan([]);
        expect(result.blocked ? [] : result.steps.map((step) => step.entry.title)).toEqual([
            "Base",
            "Broadcasts",
        ]);
    });

    it("stops before anything changes on a copy in a folder, an unreadable copy or a busy card", () => {
        expect(
            plan([installed("Base", "2026-12", { parent: { id: "folder" } } as never)]).blocked,
        ).toEqual({
            title: "Base",
            reason: "folder",
        });
        expect(plan([], { filenames: ["Broadcasts.db3"] }).blocked).toEqual({
            title: "Broadcasts",
            reason: "unreadable",
        });
        expect(plan([], { busy: "Broadcasts" }).blocked).toEqual({
            title: "Broadcasts",
            reason: "busy",
        });
    });

    it("blocks on a copy the Library is still preparing, and only a permanent failure is unreadable", () => {
        expect(plan([installed("Base", "2026-12"), preparing("Broadcasts")]).blocked).toEqual({
            title: "Broadcasts",
            reason: "preparing",
        });
        const failed = { ...preparing("Broadcasts"), transient: undefined } as ManagedDatabaseInfo;
        expect(plan([installed("Base", "2026-12"), failed]).blocked).toEqual({
            title: "Broadcasts",
            reason: "unreadable",
        });
    });

    it("stops when the current title's leaf is already taken by another copy", () => {
        expect(
            plan([
                installed("Old Reference", null),
                installed("Reference", "2026-12", { parent: { id: "folder" } as never }),
            ]).blocked,
        ).toEqual({ title: "Reference", reason: "folder" });
        expect(
            plan([installed("Old Reference", null)], {
                filenames: ["Old Reference.db3", "Reference.db3"],
            }).blocked,
        ).toEqual({ title: "Reference", reason: "unreadable" });
        expect(plan([installed("Old Reference", null), installed("Base", "2026-12")]).blocked).toBe(
            undefined,
        );
    });
});

describe("runReferenceInstall", () => {
    const steps: SourceStep[] = [
        { action: "reuse", entry: download("Base", "2026-12"), file: handle("Base") },
        {
            action: "replace",
            entry: download("Broadcasts", "2026-11"),
            file: handle("old Broadcasts"),
        },
    ];
    const sources = { Base: "2026-12", Broadcasts: "2026-11" };

    function actions(overrides: Partial<Parameters<typeof runReferenceInstall>[3]> = {}) {
        const calls: string[] = [];
        return {
            calls,
            actions: {
                deleteDatabase: vi.fn(async (file: DatabaseHandle) => {
                    calls.push(`delete ${file.id.id}`);
                }),
                deleteForReplacement: vi.fn(async (file: DatabaseHandle) => {
                    calls.push(`replace ${file.id.id}`);
                    return (replacement: DatabaseHandle) => {
                        calls.push(`carry ${file.id.id} to ${replacement.id.id}`);
                    };
                }),
                download: vi.fn(
                    async (entry: DownloadableDatabaseInfo, carryTo?: CarryChoicesTo) => {
                        calls.push(`download ${entry.title}`);
                        carryTo?.(handle(entry.title));
                    },
                ),
                reload: vi.fn(async () => {
                    calls.push("reload");
                    return [
                        installed("Base", "2026-12", { game_count: 1200 }),
                        installed("Broadcasts", "2026-11", { game_count: 34 }),
                    ];
                }),
                build: vi.fn(async (base: DatabaseHandle, more: DatabaseHandle[]) => {
                    calls.push(`build ${base.id.id} + ${more.map((file) => file.id.id).join(",")}`);
                    return handle("new Reference");
                }),
                onRemoveFailure: vi.fn(),
                wait: vi.fn(async (ms: number) => {
                    calls.push(`wait ${ms}`);
                }),
                ...overrides,
            },
        };
    }

    it("deletes the installed copy, replaces, builds with the base first and keeps the sources", async () => {
        const { calls, actions: run } = actions();
        await runReferenceInstall(
            steps,
            sources,
            { installed: handle("Reference"), removeSources: false },
            run,
        );
        expect(calls).toEqual([
            "replace Reference",
            "replace old Broadcasts",
            "download Broadcasts",
            "carry old Broadcasts to Broadcasts",
            "reload",
            "build Base + Broadcasts",
            "carry Reference to new Reference",
        ]);
        // The build counts every game of every source once, so its total is their sum.
        expect(run.build).toHaveBeenCalledWith(
            handle("Base"),
            [handle("Broadcasts")],
            sources,
            1234,
        );
    });

    it("removes the sources only after a successful build, and reports a failed removal on its own", async () => {
        const failure = new Error("busy");
        const { calls, actions: run } = actions({
            deleteDatabase: vi.fn(async (file: DatabaseHandle) => {
                if (file.id.id === "Base") throw failure;
            }),
        });
        await runReferenceInstall(steps, sources, { installed: null, removeSources: true }, run);
        expect(vi.mocked(run.deleteDatabase).mock.calls.map(([file]) => file.id.id)).toEqual([
            "Base",
            "Broadcasts",
        ]);
        expect(run.onRemoveFailure).toHaveBeenCalledWith("Base", failure);
        expect(calls).toContain("build Base + Broadcasts");
    });

    it("keeps every source when the build fails", async () => {
        const { calls, actions: run } = actions({
            build: vi.fn(async () => {
                throw new Error("disk full");
            }),
        });
        await expect(
            runReferenceInstall(
                steps,
                sources,
                { installed: handle("Reference"), removeSources: true },
                run,
            ),
        ).rejects.toThrow("disk full");
        expect(run.deleteDatabase).not.toHaveBeenCalled();
        // The replaced source is there; the database that was not built takes nothing over.
        expect(calls.filter((call) => call.startsWith("carry"))).toEqual([
            "carry old Broadcasts to Broadcasts",
        ]);
    });

    it("stops when a downloaded source is not in the Library afterwards", async () => {
        const { actions: run } = actions({
            reload: vi.fn(async () => [installed("Base", "2026-12")]),
        });
        await expect(
            runReferenceInstall(steps, sources, { installed: null, removeSources: false }, run),
        ).rejects.toEqual(new MissingSourceError("Broadcasts"));
        expect(run.build).not.toHaveBeenCalled();
    });

    it("reads the Library again until a downloaded source is ready, then builds", async () => {
        const listings = [
            [installed("Base", "2026-12"), preparing("Broadcasts")],
            [installed("Base", "2026-12"), preparing("Broadcasts")],
            [installed("Base", "2026-12"), installed("Broadcasts", "2026-11")],
        ];
        const { calls, actions: run } = actions({
            reload: vi.fn(async () => {
                calls.push("reload");
                return listings.shift()!;
            }),
        });
        await runReferenceInstall(steps, sources, { installed: null, removeSources: false }, run);
        expect(calls.slice(3)).toEqual([
            "reload",
            `wait ${SOURCE_SETTLE_INTERVAL_MS}`,
            "reload",
            `wait ${SOURCE_SETTLE_INTERVAL_MS}`,
            "reload",
            "build Base + Broadcasts",
        ]);
    });

    it("gives up with the missing source when it is never ready", async () => {
        const { actions: run } = actions({
            reload: vi.fn(async () => [installed("Base", "2026-12"), preparing("Broadcasts")]),
        });
        await expect(
            runReferenceInstall(steps, sources, { installed: null, removeSources: false }, run),
        ).rejects.toEqual(new MissingSourceError("Broadcasts"));
        expect(run.wait).toHaveBeenCalledTimes(SOURCE_SETTLE_LIMIT_MS / SOURCE_SETTLE_INTERVAL_MS);
        expect(run.build).not.toHaveBeenCalled();
    });
});
