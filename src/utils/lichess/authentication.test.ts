import { getDefaultStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { accountFetchStatesAtom } from "@/state/accountFetchProblems";
import { sessionsAtom } from "@/state/atoms";

const mocks = vi.hoisted(() => ({
    authenticate: vi.fn(),
    getAuthenticationStatus: vi.fn(),
    getLichessAccount: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        authenticate: mocks.authenticate,
        getAuthenticationStatus: mocks.getAuthenticationStatus,
    },
}));
vi.mock("@/utils/lichess/api", () => ({ getLichessAccount: mocks.getLichessAccount }));

import { authenticateLichess } from "./authentication";

beforeEach(() => {
    vi.clearAllMocks();
    getDefaultStore().set(sessionsAtom, []);
    mocks.authenticate.mockResolvedValue("job-id");
    mocks.getLichessAccount.mockResolvedValue({ id: "player", username: "Player" });
});

describe("authenticateLichess", () => {
    test("tags the native sign-in with the attempt it reports, and a joining call gets the same one", async () => {
        let settle!: (status: { state: "failed"; reason: "other" }) => void;
        mocks.getAuthenticationStatus.mockReturnValue(
            new Promise((resolve) => {
                settle = resolve;
            }),
        );
        const first = vi.fn();
        const second = vi.fn();
        const running = authenticateLichess("alias", "Player", first);
        const joined = authenticateLichess("alias", " player ", second);
        settle({ state: "failed", reason: "other" });
        await expect(running).resolves.toEqual({ ok: false, reason: "other" });
        await expect(joined).resolves.toEqual({ ok: false, reason: "other" });

        expect(mocks.authenticate).toHaveBeenCalledTimes(1);
        const [, attempt] = mocks.authenticate.mock.calls[0] as [string, string];
        expect(attempt).toMatch(/^[0-9a-f-]{36}$/);
        expect(first).toHaveBeenCalledWith(attempt);
        expect(second).toHaveBeenCalledWith(attempt);
    });

    test("returns failure without upserting when native authentication fails", async () => {
        for (const reason of ["other", "account_mismatch", "cancelled"]) {
            mocks.getAuthenticationStatus.mockResolvedValue({ state: "failed", reason });
            await expect(authenticateLichess("alias", "Player")).resolves.toEqual({
                ok: false,
                reason,
            });
            expect(getDefaultStore().get(sessionsAtom)).toEqual([]);
        }
    });

    test("upserts a successful native account", async () => {
        mocks.getAuthenticationStatus.mockResolvedValue({
            state: "succeeded",
            account: { handle: "native-handle", username: "Player" },
            durability_uncertain: false,
        });
        getDefaultStore().set(
            accountFetchStatesAtom,
            new Map([["lichess_player", { problem: "signIn", connectionFailures: 0 }]]),
        );
        await expect(authenticateLichess("alias", "Player")).resolves.toEqual({
            ok: true,
            durabilityUncertain: false,
        });
        expect(getDefaultStore().get(sessionsAtom)[0]).toMatchObject({
            alias: "alias",
            lichess: { handle: "native-handle", username: "Player" },
        });
        // The new sign-in answers what the account card said about the old one.
        expect(getDefaultStore().get(accountFetchStatesAtom).get("lichess_player")?.problem).toBe(
            null,
        );
    });

    test("an empty player name stores the account without an alias", async () => {
        mocks.getAuthenticationStatus.mockResolvedValue({
            state: "succeeded",
            account: { handle: "native-handle", username: "Player" },
            durability_uncertain: false,
        });
        await authenticateLichess("", "Player");
        expect(getDefaultStore().get(sessionsAtom)[0]).not.toHaveProperty("alias");
    });

    test("preserves the durability warning on successful authentication", async () => {
        mocks.getAuthenticationStatus.mockResolvedValue({
            state: "succeeded",
            account: { handle: "native-handle", username: "Player" },
            durability_uncertain: true,
        });
        await expect(authenticateLichess("alias", "Player")).resolves.toEqual({
            ok: true,
            durabilityUncertain: true,
        });
        expect(getDefaultStore().get(sessionsAtom)).toHaveLength(1);
    });

    test("falls back to native metadata when the account profile is unavailable", async () => {
        mocks.getAuthenticationStatus.mockResolvedValue({
            state: "succeeded",
            account: { handle: "native-handle", username: "Player" },
        });
        mocks.getLichessAccount.mockResolvedValue(null);
        await expect(authenticateLichess("alias", "Player")).resolves.toEqual({
            ok: true,
            durabilityUncertain: false,
        });
        expect(getDefaultStore().get(sessionsAtom)[0].lichess).toMatchObject({
            handle: "native-handle",
            username: "Player",
            account: { id: "player", username: "Player" },
        });
    });

    test("links the job username when the account profile rejects", async () => {
        mocks.getAuthenticationStatus.mockResolvedValue({
            state: "succeeded",
            account: { handle: "native-handle", username: "JobPlayer" },
        });
        mocks.getLichessAccount.mockRejectedValue(new Error("Lichess account identity changed"));

        await expect(authenticateLichess("alias", "RequestedPlayer")).resolves.toEqual({
            ok: true,
            durabilityUncertain: false,
        });

        expect(mocks.getLichessAccount).toHaveBeenCalledExactlyOnceWith({
            handle: "native-handle",
        });
        expect(getDefaultStore().get(sessionsAtom)).toEqual([
            {
                alias: "alias",
                updatedAt: expect.any(Number),
                lichess: {
                    handle: "native-handle",
                    username: "JobPlayer",
                    account: { id: "jobplayer", username: "JobPlayer" },
                },
            },
        ]);
    });
});
