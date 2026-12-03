import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useSetAtom, useStore as useJotaiStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import {
    addRecentFileAtom,
    backgroundReviewTriggerAtom,
    ownGamesIdentityAtom,
    sessionsAtom,
    tabsAtom,
} from "@/state/atoms";
import {
    loadGameSources,
    readyGameSourceDatabase,
    resolveGameSourceCatalog,
} from "@/utils/coach/gameSources";
import {
    type OpenReviewedGameDeps,
    openReviewedGame,
    type ReviewedGameTarget,
} from "./openReviewedGame";

type ResolveDatabase = OpenReviewedGameDeps["resolveDatabase"];

/** The key of a reviewed game while it is being opened: its source and content identifier. */
export function reviewedGameKey(target: ReviewedGameTarget): string {
    return `${target.sourceId}:${target.contentId}`;
}

/**
 * Opens a reviewed game as Coach → My games does (`openReviewedGame`): in an analysis tab with its
 * Review panel in front, from the player's own source, or in the tab that already holds it (plan
 * 13, T3). Shared by the Coach page and the personal Coach's game links (step 9).
 *
 * Without `resolveDatabase` the sources are loaded at each click and resolved against the current
 * sessions and identity, so a panel that stayed open while databases changed never uses an old
 * list and a failed load is not kept. A newer open and unmounting abort a running one. The
 * outcomes are told as on the page: `changed` as a warning, `failed` unless cancelled, `declined`
 * and `cancelled` not at all.
 */
export function useOpenReviewedGame(resolveDatabase?: ResolveDatabase): {
    open: (target: ReviewedGameTarget) => Promise<void>;
    /** `reviewedGameKey` of the game being opened, or `null`. */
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

    const open = useCallback(
        async (target: ReviewedGameTarget) => {
            abortRef.current?.abort();
            const controller = new AbortController();
            abortRef.current = controller;
            setOpeningKey(reviewedGameKey(target));
            const resolve: ResolveDatabase =
                resolveRef.current ??
                (async (sourceId) =>
                    readyGameSourceDatabase(
                        resolveGameSourceCatalog({
                            ...(await loadGameSources()),
                            sessions: store.get(sessionsAtom),
                            identity: store.get(ownGamesIdentityAtom),
                        }),
                        sourceId,
                    ));
            try {
                const outcome = await openReviewedGame(target, {
                    resolveDatabase: resolve,
                    setTabs,
                    addRecentFile,
                    store,
                    navigateToBoard: () => navigate({ to: "/" }),
                    requestReviewerPass: () => bumpTrigger((n) => n + 1),
                    signal: controller.signal,
                });
                if (controller.signal.aborted) return;
                if (outcome.status === "changed") {
                    notifications.show({ color: "warning", message: t("Coach.Games.GameChanged") });
                } else if (outcome.status === "failed") {
                    notifyUnlessCancelled(t("Coach.Games.OpenFailed"), outcome.error);
                }
            } finally {
                if (abortRef.current === controller) {
                    setOpeningKey(null);
                }
            }
        },
        [addRecentFile, bumpTrigger, navigate, setTabs, store, t],
    );

    return { open, openingKey };
}
