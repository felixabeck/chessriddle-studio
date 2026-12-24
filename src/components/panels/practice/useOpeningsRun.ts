import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { activeTabAtom, practiceTrainMinutesAtom, tabsAtom } from "@/state/atoms";
import { takeBackTrainerOpen } from "@/utils/coach/openTrainer";
import { createTab } from "@/utils/tabs";
import {
    startOpeningsRun,
    type OpeningsRunFile,
    type TrainOpeningsLaunch,
} from "./startOpeningsRun";

/** Trains in a board tab opened for the run: the Library's and the training day's launch. */
export function useOpenTabLaunch(): TrainOpeningsLaunch {
    const { t } = useTranslation();
    const store = useStore();
    const navigate = useNavigate();
    const setTabs = useSetAtom(tabsAtom);
    // The tab that was active before a start opened one, put back if the start fails.
    const previousActive = useRef<string | null>(null);
    return {
        kind: "openTab",
        openTab: (signal) => {
            previousActive.current = store.get(activeTabAtom);
            return createTab({ tab: { name: t("Tab.NewTab"), type: "new" }, setTabs, signal });
        },
        show: () => navigate({ to: "/" }),
        discard: (tabId) =>
            takeBackTrainerOpen(
                store,
                { tabId, reused: false },
                previousActive.current,
                t("Tab.NewTab"),
            ),
    };
}

/**
 * Starts timed runs over repertoire files and says why one did not start. One start at a time;
 * `cancel` and leaving the page give up a start that is still being prepared.
 */
export function useOpeningsRun(launch: TrainOpeningsLaunch) {
    const { t } = useTranslation();
    const store = useStore();
    const minutes = useAtomValue(practiceTrainMinutesAtom);
    const [preparing, setPreparing] = useState(false);
    const current = useRef<AbortController | null>(null);

    const cancel = useCallback(() => {
        current.current?.abort();
        current.current = null;
        setPreparing(false);
    }, []);
    useEffect(
        () => () => {
            current.current?.abort();
            current.current = null;
        },
        [],
    );

    const start = async (
        files: readonly OpeningsRunFile[],
        {
            onLaunched,
            onNothing,
        }: {
            onLaunched?: () => void;
            /**
             * For a single file: runs instead of every notice when it offers nothing to train or
             * cannot be read, and shows the reason itself. `signal` aborts with the start.
             */
            onNothing?: (signal: AbortSignal) => Promise<void>;
        } = {},
    ) => {
        cancel();
        const controller = new AbortController();
        current.current = controller;
        setPreparing(true);
        try {
            const outcome = await startOpeningsRun({
                store,
                files,
                launch,
                signal: controller.signal,
                onSkipped: onNothing
                    ? undefined
                    : (count) =>
                          notifications.show({
                              color: "warning",
                              message: t("Home.TrainOpenings.FilesSkipped", { count }),
                          }),
                onLaunched,
            });
            if (onNothing && (outcome === "nothing" || outcome === "unreadable")) {
                await onNothing(controller.signal);
            } else if (outcome === "nothing") {
                notifications.show({ message: t("Home.DuePractice.NothingDue") });
            } else if (outcome === "changed") {
                notifications.show({ color: "danger", message: t("Files.LineSection.Stale") });
            } else if (outcome === "refused") {
                notifications.show({
                    color: "danger",
                    message: t("Coach.Training.Today.StartFailed"),
                });
            }
        } catch (error) {
            if (!controller.signal.aborted) notifyUnlessCancelled(t("Common.Error"), error);
        } finally {
            if (current.current === controller) {
                current.current = null;
                setPreparing(false);
            }
        }
    };

    // For a start button that does not show the minutes itself.
    const hint = t("Home.TrainOpenings.RunHint", { minutes });
    return { start, cancel, preparing, hint };
}
