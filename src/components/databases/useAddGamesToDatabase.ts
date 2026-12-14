import { useSetAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { type ScopedMutator, useSWRConfig } from "swr";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import { databaseConversionRefreshFailedAtom, databaseConversionStateAtom } from "@/state/atoms";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { pickPgnFile } from "@/utils/files";
import { addGamesToDatabase } from "./databaseMutation";

/**
 * Adds games from a PGN file to a database, as the Library's "Add Games" and an open database's
 * "Add games from file…" run it (`addGamesToDatabase`).
 *
 * `refreshList` reloads the database list; the default publishes it for work that may outlive the
 * view that started it.
 */
export function useAddGamesToDatabase(refreshList?: (mutate: ScopedMutator) => Promise<unknown>) {
    const { t } = useTranslation();
    const { cache, mutate } = useSWRConfig();
    const setConversionState = useSetAtom(databaseConversionStateAtom);
    const setRefreshFailed = useSetAtom(databaseConversionRefreshFailedAtom);
    return (
        database: Pick<SuccessDatabaseInfo, "file" | "title">,
        pgnSource: Parameters<typeof addGamesToDatabase>[0]["pgnSource"] = pickPgnFile,
    ) =>
        void addGamesToDatabase({
            database,
            pgnSource,
            refresh: () => (refreshList ?? publishDatabaseList)(mutate),
            cache,
            mutate,
            viewRefreshFailedTitle: t("Databases.AddGames.RefreshFailed"),
            setConversionState,
            setRefreshFailed,
            errorTitle: t("Common.Error"),
        });
}
