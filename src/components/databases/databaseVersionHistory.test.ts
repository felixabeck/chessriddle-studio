import type { DatabaseFolderHandle, DatabaseRootHandle, FileVersion } from "@/bindings";
import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import { databaseCopyDestination, hasVersionHistory } from "./databaseVersionHistory";

const root = { id: { id: "root" } } as DatabaseRootHandle;
const folder = { id: { id: "folder" } } as DatabaseFolderHandle;
const version: FileVersion = {
    id: "0000000000000001-aaaaaaaa",
    createdAt: "2026-11-30T09:05:00",
    gameCount: 3,
    size: 2048,
    hasPractice: false,
    reason: "edit",
};
const t = ((_key: string, options: { name: string; date: string }) =>
    `${options.name} (version ${options.date})`) as unknown as TFunction;

describe("database version history", () => {
    it("offers history for databases in the Databases folder, not for linked collections", () => {
        expect(hasVersionHistory(root, {})).toBe(true);
        expect(hasVersionHistory(null, {})).toBe(false);
        expect(hasVersionHistory(root, { collection: {} as never })).toBe(false);
    });

    it("puts a copy next to the original and titles it after the version", () => {
        const inFolder = databaseCopyDestination(root, { parent: folder }, "Games", version, t);
        expect(inFolder).toMatchObject({
            kind: "database",
            root,
            target: { kind: "folder", folder },
            title: "Games (version 2026-11-30 09.05)",
        });
        expect(inFolder.kind === "database" && inFolder.filename).toMatch(/^[0-9a-f-]{36}\.db3$/);
        expect(databaseCopyDestination(root, { parent: null }, "Games", version, t)).toMatchObject({
            target: { kind: "root" },
        });
    });
});
