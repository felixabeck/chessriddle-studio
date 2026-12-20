import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import type { createStore } from "jotai";
import { openPreparationCard } from "@/components/databases/openOpponentCard";
import type { DatabaseTabTarget } from "@/components/databases/openDatabaseTab";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { opponentLinksAtom } from "@/state/atoms";
import type { PreparationOwner } from "@/state/savedPreparations";
import { opponentShortName } from "@/utils/opponentPreparation";
import { resolveOpponent } from "@/utils/opponentSource";
import { userColorForOpponent } from "@/utils/preparationNotation";
import type { QuickPreparationResult } from "@/utils/quickPreparation";

/** Why a preparation did not start; `null` when it did or was cancelled. */
export function preparationFailureText(
    result: QuickPreparationResult,
    owner: PreparationOwner,
    t: TFunction,
): string | null {
    const name = opponentShortName(owner.playerName);
    switch (result.kind) {
        case "started":
        case "cancelled":
            return null;
        case "database-missing":
            return t("Home.Prepare.DatabaseMissing", { database: owner.database });
        case "player-missing":
            return t("Home.Prepare.PlayerMissing", {
                name: owner.playerName,
                database: owner.database,
            });
        case "empty-repertoire":
            if (result.reason === "no-workspace") return t("Databases.Preparation.NoWorkspace");
            if (result.reason === "no-files") return t("Databases.Preparation.NoRepertoireFiles");
            return t(
                result.reason === "paused"
                    ? "Databases.Preparation.ChaptersPaused"
                    : "Databases.Preparation.NoColorChapters",
                {
                    color: t(
                        userColorForOpponent(owner.opponentColor) === "white"
                            ? "Fen.White"
                            : "Fen.Black",
                    ),
                },
            );
        case "repertoire-failed":
            return t("Databases.Preparation.RepertoireReadFailed");
        case "no-positions":
            return t("Home.Prepare.NothingToTrain", { name });
        case "practice-unreadable":
            return t("Databases.Preparation.PracticeDataUnreadable");
        case "paused":
            return t("Databases.Preparation.TrainPaused");
        case "failed": {
            const fallback = t("Databases.LoadError.Title");
            return inlineFailureMessage(result.error, "database", fallback) ?? fallback;
        }
    }
}

/** Opens a preparation on its player's card; says why when its database or player is gone. */
export async function openSavedPreparation({
    store,
    navigate,
    owner,
    signal,
    t,
}: {
    store: ReturnType<typeof createStore>;
    navigate: (target: DatabaseTabTarget) => unknown;
    owner: PreparationOwner;
    signal: AbortSignal;
    t: TFunction;
}): Promise<void> {
    try {
        const opponent = await resolveOpponent({
            databaseFile: owner.database,
            playerName: owner.playerName,
            links: store.get(opponentLinksAtom),
            signal,
        });
        if (signal.aborted) return;
        if (opponent.kind !== "found") {
            notifications.show({
                color: "warning",
                message: preparationFailureText(opponent, owner, t),
            });
            return;
        }
        const { database, player } = opponent;
        openPreparationCard(store, navigate, {
            database,
            player: { id: player.id, name: player.name ?? owner.playerName },
            opponentColor: owner.opponentColor,
        });
    } catch (error) {
        if (!signal.aborted) throw error;
    }
}
