import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { warnSafely } from "@/platform/errors";
import { platform } from "@/platform/native";
import { destroyMainWindow, PAGE_SETTLE_LIMIT_MS, restartStudio } from "./quitWindow";

const steps: string[] = [];
const failures = vi.hoisted(() => ({ destroy: false, exit: false, takeBack: false }));

vi.mock("@/platform/native", () => ({
    platform: vi.fn(() => "linux"),
    getCurrentWebviewWindow: () => ({
        destroy: async () => {
            if (failures.destroy) throw new Error("no window");
            steps.push("ordinary destroy");
        },
    }),
    exit: async (code: number) => {
        if (failures.exit) throw new Error("no exit");
        steps.push(`exit ${code}`);
    },
}));
vi.mock("@/platform/errors", () => ({ warnSafely: vi.fn() }));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        closeSettledWindow: async () => {
            steps.push("settled close");
        },
        setRestartAtExit: async (wanted: boolean) => {
            if (!wanted && failures.takeBack) throw new Error("no answer");
            steps.push(`restart ${wanted}`);
        },
    },
}));

const saveOnClose = () => steps.push("page saved");
const storageAnswer = vi.fn<(name: string) => Promise<boolean>>();

beforeEach(() => {
    steps.length = 0;
    Object.assign(failures, { destroy: false, exit: false, takeBack: false });
    vi.mocked(platform).mockReturnValue("linux");
    vi.mocked(warnSafely).mockClear();
    storageAnswer.mockReset();
    vi.stubGlobal("caches", { has: storageAnswer });
    window.addEventListener("pagehide", saveOnClose);
});

afterEach(() => {
    window.removeEventListener("pagehide", saveOnClose);
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

test("the page saves and its storage answers before its process is ended", async () => {
    let answer!: (found: boolean) => void;
    storageAnswer.mockImplementation(() => {
        steps.push("storage asked");
        return new Promise((resolve) => {
            answer = resolve;
        });
    });
    const quit = destroyMainWindow();
    await Promise.resolve();
    expect(steps).toEqual(["page saved", "storage asked"]);
    answer(false);
    await quit;
    expect(steps).toEqual(["page saved", "storage asked", "settled close"]);
    expect(warnSafely).not.toHaveBeenCalled();
});

test("a page whose storage fails is closed the ordinary way, never ended", async () => {
    storageAnswer.mockRejectedValue(new Error("storage is broken"));
    await destroyMainWindow();
    expect(steps).toEqual(["page saved", "ordinary destroy"]);
    expect(warnSafely).toHaveBeenCalledWith(expect.stringContaining("storage is broken"));
});

test("a page whose storage never answers is closed the ordinary way after the limit", async () => {
    vi.useFakeTimers();
    storageAnswer.mockReturnValue(new Promise(() => undefined));
    const quit = destroyMainWindow();
    await vi.advanceTimersByTimeAsync(PAGE_SETTLE_LIMIT_MS - 1);
    expect(steps).toEqual(["page saved"]);
    await vi.advanceTimersByTimeAsync(1);
    await quit;
    expect(steps).toEqual(["page saved", "ordinary destroy"]);
});

test.each(["macos", "windows"] as const)("%s keeps the ordinary close", async (os) => {
    vi.mocked(platform).mockReturnValue(os);
    await destroyMainWindow();
    expect(steps).toEqual(["ordinary destroy"]);
    expect(storageAnswer).not.toHaveBeenCalled();
});

test("a restart is recorded before the window closes the way a quit closes it", async () => {
    storageAnswer.mockResolvedValue(false);
    await restartStudio();
    expect(steps).toEqual(["restart true", "page saved", "settled close"]);
});

test("a restart whose window stays ends the process, which starts again", async () => {
    vi.mocked(platform).mockReturnValue("windows");
    failures.destroy = true;
    await restartStudio();
    expect(steps).toEqual(["restart true", "exit 0"]);
});

test("a restart that cannot end the process is taken back and reported", async () => {
    vi.mocked(platform).mockReturnValue("windows");
    Object.assign(failures, { destroy: true, exit: true });
    await expect(restartStudio()).rejects.toThrow("no exit");
    expect(steps).toEqual(["restart true", "restart false"]);
});

test("a restart that cannot be taken back still reports why the process did not end", async () => {
    vi.mocked(platform).mockReturnValue("windows");
    Object.assign(failures, { destroy: true, exit: true, takeBack: true });
    await expect(restartStudio()).rejects.toThrow("no exit");
    expect(warnSafely).toHaveBeenCalledWith(expect.stringContaining("no answer"));
});
