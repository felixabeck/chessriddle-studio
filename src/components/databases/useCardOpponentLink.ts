import { useAtomValue } from "jotai";
import type { DatabaseHandle } from "@/bindings";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { opponentLinksAtom } from "@/state/atoms";
import { findLinkOfPlayer, type OpponentLink, opponentLinkIdOfFile } from "@/state/opponentLinks";
import { databaseHandleKey } from "@/utils/db";

/**
 * The opponent link of a database player shown on a card, with the file name of the card's
 * database: in a file of downloaded online games the file says whose games they are. `inOwnGames`
 * is true when that file holds the link's own games. The file name is absent while the listing does
 * not have the database, and then it is not known whose card this is.
 */
export function useCardOpponentLink(
    playerName: string | null,
    file: DatabaseHandle,
): { link: OpponentLink | undefined; databaseFile: string | undefined; inOwnGames: boolean } {
    const links = useAtomValue(opponentLinksAtom);
    const { data: listing } = useDatabaseList();
    const fileKey = databaseHandleKey(file);
    const databaseFile = listing?.databases.find(
        (entry) => databaseHandleKey(entry.file) === fileKey,
    )?.filename;
    const link = findLinkOfPlayer(links, playerName, databaseFile);
    const inOwnGames =
        link !== undefined &&
        databaseFile !== undefined &&
        opponentLinkIdOfFile(databaseFile) === link.id;
    return { link, databaseFile, inOwnGames };
}
