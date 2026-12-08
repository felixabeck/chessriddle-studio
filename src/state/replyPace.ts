import { getDefaultStore } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import { createZodStorage } from "./utils";

/**
 * How long Studio waits before the opponent's reply, so the trainee can follow it (Felix,
 * 2026-12-08). One setting for every trainer that answers a move: the Endgames tab and the
 * offline puzzle databases.
 */
export const REPLY_PACES = ["instant", "normal", "slow"] as const;
export type ReplyPace = (typeof REPLY_PACES)[number];
const REPLY_DELAY_MS: Record<ReplyPace, number> = { instant: 0, normal: 700, slow: 1500 };

/** The key keeps its first owner's name so the speed already chosen in the Endgames tab survives. */
export const replyPaceAtom = atomWithStorage<ReplyPace>(
    "endgame-reply-pace",
    "normal",
    createZodStorage(z.enum(REPLY_PACES), localStorage),
);

/** The pause a reply speed asks for. */
export function replyDelay(pace: ReplyPace): number {
    return REPLY_DELAY_MS[pace];
}

/** The pause the stored reply speed asks for, read when a reply is due outside React. */
export function currentReplyDelay(): number {
    return replyDelay(getDefaultStore().get(replyPaceAtom));
}
