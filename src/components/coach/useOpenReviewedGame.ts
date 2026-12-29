import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useSetAtom, useStore as useJotaiStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GameNote, GameNoteTakeaway, PersonalRepertoireLink } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { addRecentFileAtom, backgroundReviewTriggerAtom, tabsAtom } from "@/state/atoms";
import { resolveSourceDatabase } from "@/utils/coach/gameSources";
import {
    type OpenDepartureInRepertoireResult,
    openDepartureInRepertoire,
} from "./openDepartureInRepertoire";
import { openGameNoteOnBoard } from "./openGameNote";
import { openRepertoireLink, repertoireLinkKey } from "./openRepertoireLink";
import {
    type OpenReviewedGameDeps,
    type OpenReviewedGameResult,
    openReviewedGame,
    type ReviewedGameTarget,
} from "./openReviewedGame";

type ResolveDatabase = OpenReviewedGameDeps["resolveDatabase"];
type OnShown = OpenReviewedGameDeps["onShown"];
/** What every open from the Coach needs, for the game open and the repertoire open alike. */
type SharedOpenDeps = Pick<
    OpenReviewedGameDeps,
    | "resolveDatabase"
    | "setTabs"
    | "store"
    | "navigateToBoard"
    | "requestReviewerPass"
    | "signal"
    | "background"
>;

type OpenMode = {
    /** Opens the tab without showing it (wheel click or Ctrl/Cmd+click). */
    background?: boolean;
};
/** `onShown` is told the tab that shows the game; a background open shows none. */
type GameOpenOptions = OpenMode & { onShown?: OnShown };

/** The key of a reviewed game while it is being opened: its source and content identifier. */
export function reviewedGameKey(target: ReviewedGameTarget): string {
    return `${target.sourceId}:${target.contentId}`;
}

/**
 * Opens a reviewed game as Coach → My games does (`openReviewedGame`): in an analysis tab with its
 * Review panel in front, from the current listing (the player's sources, opponent databases, and
 * reference databases), or in the tab that already holds it (plan 13, T3). Shared by the Coach
 * page and the personal Coach's game links (step 9).
 *
 * Without `resolveDatabase` the current listing is resolved by look-up source key
 * (`resolveSourceDatabase`) at each click, so a panel that stayed open while databases changed
 * never uses an old list and a failed load is not kept. A newer open and unmounting abort a
 * running one. A background open is apart from that: the player goes on clicking while it runs, so
 * several run at once, none is aborted by another open or by unmounting, and none sets
 * `openingKey`. `open` is `openResult` plus a toast for `changed`, `ambiguous` and
 * `positionMissing`.
 * `openResult` tells `failed` as OpenFailed and leaves `changed`, `ambiguous` and
 * `positionMissing` to the caller. `declined` and `cancelled` are never toasted.
 */
export function useOpenReviewedGame(resolveDatabase?: ResolveDatabase): {
    open: (target: ReviewedGameTarget, options?: GameOpenOptions) => Promise<void>;
    /**
     * Opens the repertoire at the position where `game` left it (`openDepartureInRepertoire`).
     * Told like `open`, and a position the repertoire no longer has as a warning.
     */
    openInRepertoire: (
        target: { game: ReviewedGameTarget & { ply: number }; fileName: string },
        mode?: OpenMode,
    ) => Promise<void>;
    /**
     * Opens the place of the repertoire a Coach answer links to (`openRepertoireLink`). A place
     * that is gone, unclear or not known for sure is told as a warning and opens nothing.
     */
    openLinkedRepertoire: (link: PersonalRepertoireLink, mode?: OpenMode) => Promise<void>;
    /**
     * Opens a game note on the board: the source game when it still resolves, otherwise a
     * reconstructed main line. Pending UI keys on the note's analysis key.
     */
    openNote: (note: GameNote, takeaway?: GameNoteTakeaway, mode?: OpenMode) => Promise<void>;
    /**
     * Opens a reviewed game and returns the opener's result. `failed` is told as OpenFailed;
     * `changed`, `ambiguous` and `positionMissing` are left to the caller.
     */
    openResult: (
        target: ReviewedGameTarget,
        options?: GameOpenOptions,
    ) => Promise<OpenReviewedGameResult | null>;
    /**
     * `reviewedGameKey` of the game being opened, `repertoireLinkKey` of a repertoire link, a
     * note's analysis key, or `null`.
     */
    openingKey: string | null;
} {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const store = useJotaiStore();
    const setTabs = useSetAtom(tabsAtom);
    const addRecentFile = useSetAtom(addRecentFileAtom);
    const bumpTrigger = useSetAtom(backgroundReviewTriggerAtom);
    const [openingKey, setOpeningKey] = useState<string | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    // The caller's resolver as of its last render, read at the click.
    const resolveRef = useRef(resolveDatabase);
    resolveRef.current = resolveDatabase;

    useEffect(() => {
        return () => {
            abortRef.current?.abort();
        };
    }, []);

    /**
     * Runs one open at a time: a newer one aborts the running one, and so does unmounting.
     * Background opens run beside it to their end. `task` gets what every open needs.
     * Returned-status toasts belong to the caller; uncaught throws still toast OpenFailed.
     */
    const withOpenDeps = useCallback(
        async (
            pendingKey: string,
            { background = false }: OpenMode,
            task: (deps: SharedOpenDeps) => Promise<void>,
        ) => {
            const controller = new AbortController();
            if (!background) {
                abortRef.current?.abort();
                abortRef.current = controller;
                setOpeningKey(pendingKey);
            }
            const resolveDatabase: ResolveDatabase =
                resolveRef.current ??
                ((sourceId) => resolveSourceDatabase(sourceId, { signal: controller.signal }));
            try {
                await task({
                    resolveDatabase,
                    setTabs,
                    store,
                    navigateToBoard: () => navigate({ to: "/" }),
                    requestReviewerPass: () => bumpTrigger((n) => n + 1),
                    signal: controller.signal,
                    background,
                });
            } catch (error) {
                if (!controller.signal.aborted) {
                    notifyUnlessCancelled(t("Coach.Games.OpenFailed"), error);
                }
            } finally {
                if (abortRef.current === controller) {
                    setOpeningKey(null);
                }
            }
        },
        [bumpTrigger, navigate, setTabs, store, t],
    );

    /** Tells why a link opened no game: its game is gone, or it could mean more than one. */
    const notifyNoneOpened = useCallback(
        (status: "changed" | "ambiguous") =>
            notifications.show({
                color: "warning",
                message:
                    status === "ambiguous"
                        ? t("Coach.Games.GameAmbiguous")
                        : t("Coach.Games.GameChanged"),
            }),
        [t],
    );

    /**
     * Runs a repertoire open and tells its outcome as on the Coach page.
     */
    const run = useCallback(
        async (
            target: ReviewedGameTarget,
            mode: OpenMode,
            task: (deps: SharedOpenDeps) => Promise<OpenDepartureInRepertoireResult>,
        ) => {
            await withOpenDeps(reviewedGameKey(target), mode, async (deps) => {
                const outcome = await task(deps);
                if (deps.signal?.aborted) return;
                if (outcome.status === "changed" || outcome.status === "ambiguous") {
                    notifyNoneOpened(outcome.status);
                } else if (outcome.status === "not-in-repertoire") {
                    notifications.show({
                        color: "warning",
                        message: outcome.partial
                            ? t("Board.Analysis.Report.RepertoireIncomplete")
                            : t("Coach.Insights.RepertoirePositionGone"),
                    });
                } else if (outcome.status === "failed") {
                    notifyUnlessCancelled(t("Coach.Games.OpenFailed"), outcome.error);
                }
            });
        },
        [notifyNoneOpened, t, withOpenDeps],
    );

    const openResult = useCallback(
        async (
            target: ReviewedGameTarget,
            { onShown, ...mode }: GameOpenOptions = {},
        ): Promise<OpenReviewedGameResult | null> => {
            let outcome: OpenReviewedGameResult | null = null;
            await withOpenDeps(reviewedGameKey(target), mode, async (deps) => {
                outcome = await openReviewedGame(target, {
                    ...deps,
                    addRecentFile,
                    ...(onShown ? { onShown } : {}),
                });
                if (deps.signal?.aborted) {
                    outcome = { status: "cancelled" };
                    return;
                }
                if (outcome.status === "failed") {
                    notifyUnlessCancelled(t("Coach.Games.OpenFailed"), outcome.error);
                }
            });
            return outcome;
        },
        [addRecentFile, t, withOpenDeps],
    );

    const open = useCallback(
        async (target: ReviewedGameTarget, options?: GameOpenOptions) => {
            const outcome = await openResult(target, options);
            if (outcome?.status === "changed" || outcome?.status === "ambiguous") {
                notifyNoneOpened(outcome.status);
            } else if (outcome?.status === "positionMissing") {
                notifications.show({
                    color: "warning",
                    message: t("Coach.Notebook.Card.PositionNotInGame"),
                });
            }
        },
        [notifyNoneOpened, openResult, t],
    );

    const openInRepertoire = useCallback(
        (
            target: { game: ReviewedGameTarget & { ply: number }; fileName: string },
            mode: OpenMode = {},
        ) => run(target.game, mode, (deps) => openDepartureInRepertoire(target, deps)),
        [run],
    );

    const openLinkedRepertoire = useCallback(
        (link: PersonalRepertoireLink, mode: OpenMode = {}) =>
            withOpenDeps(repertoireLinkKey(link), mode, async (deps) => {
                const outcome = await openRepertoireLink(link, deps);
                if (deps.signal?.aborted) return;
                const warn = (message: string) => notifications.show({ color: "warning", message });
                if (outcome.status === "gone") {
                    warn(t("PersonalCoach.RepertoireLink.Gone"));
                } else if (outcome.status === "ambiguous") {
                    warn(t("PersonalCoach.RepertoireLink.Ambiguous"));
                } else if (outcome.status === "incomplete") {
                    warn(t("Board.Analysis.Report.RepertoireIncomplete"));
                } else if (outcome.status === "failed") {
                    notifyUnlessCancelled(t("PersonalCoach.RepertoireLink.Failed"), outcome.error);
                }
            }),
        [t, withOpenDeps],
    );

    const openNote = useCallback(
        (note: GameNote, takeaway?: GameNoteTakeaway, mode: OpenMode = {}) =>
            withOpenDeps(note.analysisKey, mode, (deps) =>
                openGameNoteOnBoard(note, takeaway, {
                    ...deps,
                    addRecentFile,
                    notifyOpenFailed: (error) =>
                        notifyUnlessCancelled(t("Coach.Notebook.GameNote.OpenFailed"), error),
                }),
            ),
        [addRecentFile, t, withOpenDeps],
    );

    return { open, openResult, openInRepertoire, openLinkedRepertoire, openNote, openingKey };
}
