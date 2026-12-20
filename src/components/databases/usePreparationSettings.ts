import { useAtom, useAtomValue, useStore } from "jotai";
import { useMemo, useRef, useState } from "react";
import type { DatabaseHandle, Player } from "@/bindings";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { opponentPreparationAtom, practiceTrainMinutesAtom } from "@/state/atoms";
import { preparationDefencesAtom, savedPreparationsAtom } from "@/state/preparationPreferences";
import {
    defaultPreparationSettings,
    findSavedPreparation,
    type PreparationOwner,
    type PreparationSettings,
    savedSettings,
    withSavedSettings,
} from "@/state/savedPreparations";
import { databaseHandleKey } from "@/utils/db";
import type { PreparationColor } from "@/utils/preparationNotation";

/**
 * The settings of the card's player in each colour: what was changed here, else what was saved with
 * his preparation, else the defaults. A change is saved too once his preparation was trained, and
 * never touches the other colour's. `owner` names the preparation; `null` while the database's
 * file is unknown.
 */
export function usePreparationSettings(
    player: Player,
    file: DatabaseHandle,
    opponentColor: PreparationColor,
): {
    settings: PreparationSettings;
    change: (change: Partial<PreparationSettings>) => void;
    owner: PreparationOwner | null;
} {
    const store = useStore();
    const key = databaseHandleKey(file);
    const { data: listing } = useDatabaseList();
    const database = listing?.databases.find(
        (item) => databaseHandleKey(item.file) === key,
    )?.filename;
    const owner = useMemo(
        () =>
            player.name && database ? { playerName: player.name, database, opponentColor } : null,
        [player.name, database, opponentColor],
    );
    const [entries, setEntries] = useAtom(savedPreparationsAtom);
    const entry = owner ? findSavedPreparation(entries, owner) : undefined;
    const minutes = useAtomValue(practiceTrainMinutesAtom);
    const remembered = useAtomValue(preparationDefencesAtom);

    const [changed, setChanged] = useState<Partial<Record<PreparationColor, PreparationSettings>>>(
        () => {
            const shown = store.get(opponentPreparationAtom);
            if (shown?.cardDatabaseKey !== key || shown.playerId !== player.id) return {};
            const { requestedPeriod, source, minGames, scope, minutes, choices, ticks } = shown;
            return {
                [shown.opponentColor]: {
                    period: requestedPeriod,
                    source,
                    minGames,
                    scope,
                    minutes,
                    choices,
                    ticks,
                },
            };
        },
    );
    const settings = useMemo(
        () =>
            changed[opponentColor] ??
            (entry ? savedSettings(entry) : defaultPreparationSettings(remembered, minutes)),
        [changed, entry, minutes, opponentColor, remembered],
    );
    // Two changes before the next render both count.
    const latest = useRef(settings);
    latest.current = settings;

    return {
        settings,
        change: (change) => {
            latest.current = { ...latest.current, ...change };
            setChanged((previous) => ({ ...previous, [opponentColor]: latest.current }));
            if (owner && entry) setEntries((list) => withSavedSettings(list, owner, change));
        },
        owner,
    };
}
