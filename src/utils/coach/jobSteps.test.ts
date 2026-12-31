import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";
import type { CoachJob, JobStepReport } from "@/bindings";
import { fileWorkspaceAtom } from "@/state/atoms/directories";
import { coachWritesAtom, DEFAULT_COACH_WRITES } from "@/state/atoms/coachWrites";
import { coachJobAtom } from "@/state/coachJobs";
import { CoachCommandError, NotebookCommandError } from "@/platform/coach";
import { personalCoachNoticeAcceptedAtom } from "@/state/personalCoach";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";

const mocks = vi.hoisted(() => ({
    coachJob: vi.fn(),
    coachJobChange: vi.fn(),
    coachJobStep: vi.fn(),
    prepareNativeRead: vi.fn(),
    cancelNativeRead: vi.fn(),
    stopTools: vi.fn(),
    serve: vi.fn(),
    files: vi.fn(),
}));
vi.mock("@/platform/tauri", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/platform/tauri")>();
    return { ...actual, tauri: { ...actual.tauri, ...mocks } };
});
vi.mock("@/state/personalToolOwner", () => ({ servePersonalTools: mocks.serve }));
vi.mock("@/state/turnEngine", () => ({ turnEngine: async () => ({ engineId: "engine" }) }));
vi.mock("./lookupDatabases", () => ({
    loadTurnDatabases: async () => ({
        lookup: { kind: "list", databases: [] },
        reviewSources: [{ sourceId: "src" }],
    }),
}));
vi.mock("./personalToolHandlers", () => ({ coachRepertoireFiles: mocks.files }));

const { runCoachJobHere } = await import("./jobSteps");

const workspace = { id: { id: "library" }, kind: "fileWorkspace" } as const;
const job: CoachJob = {
    id: "job",
    title: "Translate",
    status: "running",
    connection: "conn",
    workspace: fileWorkspaceKey(workspace),
    total: 2,
    done: 0,
    pending: [0, 1],
    exceptions: [],
    changes: 0,
};
let atoms: ReturnType<typeof createStore>;
let stored: CoachJob;

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    stored = job;
    mocks.coachJob.mockImplementation(async () => stored);
    mocks.prepareNativeRead.mockResolvedValue("ticket");
    mocks.cancelNativeRead.mockResolvedValue(undefined);
    mocks.files.mockResolvedValue([{ name: "Rep" }]);
    mocks.serve.mockResolvedValue({ stop: mocks.stopTools });
    mocks.coachJobChange.mockImplementation(async (_id, { reason }) => {
        stored = { ...stored, status: "paused", pause: reason };
        return stored;
    });
    atoms = createStore();
    atoms.set(fileWorkspaceAtom, workspace);
    atoms.set(coachWritesAtom, DEFAULT_COACH_WRITES);
    atoms.set(personalCoachNoticeAcceptedAtom, ["conn"]);
});

const run = (signal = new AbortController().signal) =>
    runCoachJobHere(atoms, "job", () => undefined, signal);

test("a step gets what only this window knows and serves its tools until it ends", async () => {
    mocks.coachJobStep.mockImplementation(async (): Promise<JobStepReport> => {
        expect(mocks.stopTools).not.toHaveBeenCalled();
        stored = { ...job, status: "finished", pending: [], done: 2 };
        return { outcome: { kind: "worked" }, job: stored };
    });
    await run();
    const [turnId, ticket, input] = mocks.coachJobStep.mock.calls[0];
    expect(mocks.serve).toHaveBeenCalledWith(atoms, turnId);
    expect(ticket).toBe("ticket");
    expect(input).toMatchObject({
        job: "job",
        position: 0,
        workspace: job.workspace,
        writesGameComments: true,
        engine: { engineId: "engine" },
        lookup: { kind: "list", databases: [] },
        reviewSources: [{ sourceId: "src" }],
        repertoireFiles: [{ name: "Rep" }],
    });
    expect(mocks.stopTools).toHaveBeenCalledOnce();
    expect(atoms.get(coachJobAtom)?.done).toBe(2);
    expect(mocks.cancelNativeRead).not.toHaveBeenCalled();
});

test("closing the window gives the running step's reservation back, which ends it", async () => {
    const controller = new AbortController();
    let end: (report: JobStepReport) => void = () => undefined;
    mocks.coachJobStep.mockImplementation(
        () => new Promise<JobStepReport>((resolve) => (end = resolve)),
    );
    const running = run(controller.signal);
    await vi.waitFor(() => expect(mocks.coachJobStep).toHaveBeenCalled());
    controller.abort();
    expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ticket");
    end({ outcome: { kind: "stopped" }, job });
    await running;
    expect(mocks.coachJobStep).toHaveBeenCalledOnce();
    expect(mocks.stopTools).toHaveBeenCalledOnce();
});

test("closing the window while the step is reserved starts no step", async () => {
    const controller = new AbortController();
    mocks.prepareNativeRead.mockImplementation(async () => {
        controller.abort();
        return "late";
    });
    await run(controller.signal);
    expect(mocks.coachJobStep).not.toHaveBeenCalled();
    expect(mocks.cancelNativeRead).toHaveBeenCalledWith("late");
    expect(mocks.stopTools).toHaveBeenCalledOnce();
});

test("a job waits for its notice, its Library and the player's leave to write", async () => {
    const cases: [string, () => void][] = [
        ["notice", () => atoms.set(personalCoachNoticeAcceptedAtom, ["another"])],
        ["otherLibrary", () => atoms.set(fileWorkspaceAtom, null)],
        [
            "writesOff",
            () => atoms.set(coachWritesAtom, { ...DEFAULT_COACH_WRITES, gameComments: false }),
        ],
    ];
    for (const [reason, change] of cases) {
        stored = job;
        atoms.set(personalCoachNoticeAcceptedAtom, ["conn"]);
        atoms.set(fileWorkspaceAtom, workspace);
        change();
        await run();
        expect(mocks.coachJobChange).toHaveBeenLastCalledWith("job", { kind: "pause", reason });
        expect(atoms.get(coachJobAtom)?.pause).toBe(reason);
    }
    expect(mocks.coachJobStep).not.toHaveBeenCalled();
});

test("a setting changed while the step is prepared keeps it from going out", async () => {
    mocks.files.mockImplementationOnce(async () => {
        atoms.set(personalCoachNoticeAcceptedAtom, []);
        return [];
    });
    vi.useFakeTimers();
    try {
        const running = run();
        await vi.runAllTimersAsync();
        await running;
    } finally {
        vi.useRealTimers();
    }
    expect(mocks.coachJobStep).not.toHaveBeenCalled();
    expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ticket");
    expect(mocks.coachJobChange).toHaveBeenCalledWith("job", { kind: "pause", reason: "notice" });
});

test("a refused step gives its reservation back and pauses with the refusal's reason", async () => {
    mocks.coachJobStep.mockRejectedValue(new CoachCommandError("signInAgain"));
    await run();
    expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ticket");
    expect(mocks.stopTools).toHaveBeenCalledOnce();
    expect(atoms.get(coachJobAtom)?.pause).toBe("signIn");
});

test("a failure on this computer is no failure of the AI service", async () => {
    mocks.prepareNativeRead.mockRejectedValueOnce(new Error("no room"));
    await run();
    expect(mocks.prepareNativeRead).toHaveBeenCalledOnce();
    expect(atoms.get(coachJobAtom)?.pause).toBe("other");

    // A step whose answer was no Coach error at all, as `@/platform/tauri` hands it on.
    stored = job;
    mocks.coachJobStep.mockRejectedValue(new CoachCommandError(new TypeError("no channel")));
    await run();
    expect(mocks.coachJobStep).toHaveBeenCalledOnce();
    expect(atoms.get(coachJobAtom)?.pause).toBe("other");
});

test("a pause the player was faster with is shown and ends the run quietly", async () => {
    atoms.set(personalCoachNoticeAcceptedAtom, []);
    mocks.coachJobChange.mockImplementation(async () => {
        stored = { ...job, status: "stopped" };
        throw new NotebookCommandError("conflict");
    });
    await run();
    expect(atoms.get(coachJobAtom)?.status).toBe("stopped");
});
