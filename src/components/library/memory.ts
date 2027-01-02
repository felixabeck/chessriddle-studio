import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import type { Entry } from "@/components/files/file";
import { createZodStorage } from "@/state/utils";

type Selection =
    | { kind: "workspace"; workspaceKey: string; entry: Entry }
    | { kind: "database"; key: string }
    | { kind: "missingCollection"; id: string };

// Plain atoms live for this renderer only. Keep exactly one file's position, by handle identity.
export const librarySelectionAtom = atom<Selection | null>(null);
export const librarySearchAtom = atom("");
export const libraryFilterAtom = atom("");
export const libraryGamePositionAtom = atom<{ key: string; index: number } | null>(null);

// Unlike the atoms above, this choice is kept between starts. It lives here instead of with the other
// preferences because only the Library needs it, and those load with the start code.
/** The order of a games file's list: by date, or as the games stand in the file. */
const GAME_ORDERS = ["newest", "file"] as const;
export type LibraryGameOrder = (typeof GAME_ORDERS)[number];
export const libraryGameOrderAtom = atomWithStorage<LibraryGameOrder>(
    "library-game-order",
    "newest",
    createZodStorage(z.enum(GAME_ORDERS), localStorage),
    // The first list after a start already has the chosen order.
    { getOnInit: true },
);
