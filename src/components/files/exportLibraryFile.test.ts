import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import type { FileWorkspaceHandle } from "@/bindings";
import type { Tab } from "@/utils/tabs";
import { exportLibraryFile } from "./exportLibraryFile";

const mocks = vi.hoisted(() => ({
    notify: vi.fn(),
    issuePgnExportDestination: vi.fn(),
    exportPgnFile: vi.fn(),
    firstBlockingTabOfFile: vi.fn(),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/platform/native", () => ({ error: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/platform/tauri", async (original) => {
    const mod = await original<typeof import("@/platform/tauri")>();
    return {
        ...mod,
        tauri: {
            ...mod.tauri,
            issuePgnExportDestination: mocks.issuePgnExportDestination,
            exportPgnFile: mocks.exportPgnFile,
        },
    };
});
vi.mock("@/utils/fileGameWrite", () => ({
    firstBlockingTabOfFile: mocks.firstBlockingTabOfFile,
}));
vi.mock("@/i18n", async (original) => ({
    ...(await original<typeof import("@/i18n")>()),
    default: { t: (key: string) => key },
}));

const handle: FileWorkspaceHandle = { id: { id: "repertoire" }, kind: "fileWorkspace" };
const destination: FileWorkspaceHandle = { id: { id: "chosen" }, kind: "fileWorkspace" };
const file = { handle, name: "Sicilian" };
const tabs: Tab[] = [];
const t = ((key: string) => key) as unknown as TFunction;

describe("exportLibraryFile", () => {
    let setLoading: ReturnType<typeof vi.fn<(loading: boolean) => void>>;
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.firstBlockingTabOfFile.mockReturnValue(null);
        setLoading = vi.fn<(loading: boolean) => void>();
    });
    const loadingCalls = () => setLoading.mock.calls.map((call) => call[0]);

    it("suggests the file's name and copies the file to the chosen destination", async () => {
        mocks.issuePgnExportDestination.mockResolvedValue({ handle: destination });
        mocks.exportPgnFile.mockResolvedValue(null);
        await exportLibraryFile({ file, tabs, t, setLoading });
        expect(mocks.firstBlockingTabOfFile).toHaveBeenCalledWith(tabs, handle);
        expect(mocks.issuePgnExportDestination).toHaveBeenCalledWith("Sicilian");
        expect(mocks.exportPgnFile).toHaveBeenCalledWith(handle, destination);
        expect(mocks.notify).not.toHaveBeenCalled();
        expect(loadingCalls()).toEqual([true, false]);
    });

    it("writes nothing and stays silent when the Save dialog is closed", async () => {
        mocks.issuePgnExportDestination.mockRejectedValue(new Error("Cancellation"));
        await exportLibraryFile({ file, tabs, t, setLoading });
        expect(mocks.exportPgnFile).not.toHaveBeenCalled();
        expect(mocks.notify).not.toHaveBeenCalled();
        expect(loadingCalls()).toEqual([true, false]);
    });

    it("reports a failed write and ends loading", async () => {
        mocks.issuePgnExportDestination.mockResolvedValue({ handle: destination });
        mocks.exportPgnFile.mockRejectedValue(new Error("No space left on device"));
        await exportLibraryFile({ file, tabs, t, setLoading });
        expect(mocks.notify).toHaveBeenCalledWith(
            expect.objectContaining({
                color: "danger",
                title: "Common.Error",
                message: "No space left on device",
            }),
        );
        expect(loadingCalls()).toEqual([true, false]);
    });

    it("refuses before the dialog while an open tab holds unsaved work in the file", async () => {
        mocks.firstBlockingTabOfFile.mockReturnValue({ value: "tab-1", name: "Sicilian" });
        await exportLibraryFile({ file, tabs, t, setLoading });
        expect(mocks.issuePgnExportDestination).not.toHaveBeenCalled();
        expect(mocks.exportPgnFile).not.toHaveBeenCalled();
        expect(mocks.notify).toHaveBeenCalledWith({
            color: "danger",
            title: "Common.Error",
            message: "Files.LineSection.UnsavedTab",
        });
        expect(setLoading).not.toHaveBeenCalled();
    });
});
