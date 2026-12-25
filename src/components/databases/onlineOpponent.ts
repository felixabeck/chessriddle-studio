import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import { atom, type createStore } from "jotai";
import type { OpponentAccount } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import { opponentLinksAtom } from "@/state/atoms";
import {
    defaultOpponentFilter,
    findLinkWithAccount,
    findOpponentLink,
    MAX_OPPONENT_ACCOUNTS,
    type OpponentFilter,
    type OpponentLink,
    sameOpponentAccount,
    withOpponentAccount,
    withOpponentFilter,
} from "@/state/opponentLinks";
import type { DatabaseList } from "@/utils/db";
import type { DatabaseTabTarget } from "./openDatabaseTab";
import { openOpponentCard } from "./openOpponentCard";
import {
    isOpponentImportRunning,
    type OpponentFlowDeps,
    runOpponentImport,
} from "./opponentImport";
import { reportOpponentImport, reportOpponentUnavailable } from "./opponentImportNotice";
import { lookupDatabaseByFilename } from "@/components/databases/databaseLookup";

type Store = ReturnType<typeof createStore>;

export type OnlineOpponentDeps = OpponentFlowDeps & {
    navigate: (target: DatabaseTabTarget) => unknown;
    t: TFunction;
};

/** The opponent link whose download progress modal is requested from the Library entry. */
export const onlineOpponentDownloadAtom = atom<string | null>(null);

/**
 * Link id currently shown by a mounted `OnlineOpponentDownload` modal, or `null`.
 * Written only by the mounted modal (and cleared when closing it), so leaving `/library`
 * before or while a download runs never looks like a visible modal when it finishes.
 */
let shownEntryModalLink: string | null = null;
const entryContinuations = new Set<string>();

/**
 * Registers `linkId` as currently displayed by the mounted `OnlineOpponentDownload` modal and
 * returns a cleanup that clears it on unmount or when the displayed link changes.
 */
export function registerShownEntryModal(linkId: string): () => void {
    shownEntryModalLink = linkId;
    return () => {
        if (shownEntryModalLink === linkId) shownEntryModalLink = null;
    };
}

/**
 * Dismisses the entry's download modal for `linkId` without stopping the import, clearing both
 * the mounted-modal marker and the modal request atom.
 */
export function closeOnlineOpponentModal(store: Store, linkId: string): void {
    if (shownEntryModalLink === linkId) shownEntryModalLink = null;
    if (store.get(onlineOpponentDownloadAtom) === linkId) {
        store.set(onlineOpponentDownloadAtom, null);
    }
}

function startOrJoinEntryImport(
    deps: OnlineOpponentDeps,
    link: OpponentLink,
    filter: OpponentFilter | null,
): void {
    const startedByEntry = !isOpponentImportRunning(link.id);
    // A running download keeps the filter it was started with.
    if (startedByEntry && filter) {
        deps.store.set(opponentLinksAtom, (links) => withOpponentFilter(links, link.id, filter));
    }
    const title = deps.t("Databases.Opponent.DatabaseTitle", {
        defaultValue: "{{name}} (online)",
        name: link.playerName,
    });
    deps.store.set(onlineOpponentDownloadAtom, link.id);
    const run = runOpponentImport(deps, link.id, title);
    if (!entryContinuations.has(link.id)) {
        entryContinuations.add(link.id);
        const openCard = () => {
            void openOpponentCard(deps.store, deps.navigate, deps.mutateCache, link.id);
        };
        void run.then(
            (result) => {
                entryContinuations.delete(link.id);
                const modalWasShown = shownEntryModalLink === link.id;
                closeOnlineOpponentModal(deps.store, link.id);
                if (startedByEntry) {
                    if (result.kind === "imported") {
                        if (modalWasShown) {
                            reportOpponentImport(deps.t, result);
                            openCard();
                        } else {
                            reportOpponentImport(deps.t, result, openCard);
                        }
                    } else {
                        reportOpponentImport(deps.t, result);
                    }
                } else if (result.kind === "imported" && modalWasShown) {
                    openCard();
                }
            },
            (error) => {
                entryContinuations.delete(link.id);
                closeOnlineOpponentModal(deps.store, link.id);
                notifyUnlessCancelled(deps.t("Common.Error"), error, "database");
            },
        );
    }
}

/**
 * The period and time controls the Library entry starts from for an account: those of the opponent
 * it belongs or will be added to, else the default. `null` when confirming the account starts no
 * download: its games are there to open or are being downloaded, or the opponent of its name takes
 * no further account now.
 */
export function onlineOpponentFilter(
    store: Store,
    databases: readonly { filename: string }[],
    account: OpponentAccount,
): OpponentFilter | null {
    const links = store.get(opponentLinksAtom);
    const withAccount = findLinkWithAccount(links, account);
    const link = withAccount ?? findOpponentLink(links, account.username);
    const settled = withAccount
        ? databases.some((database) => database.filename === withAccount.database)
        : link !== undefined && link.accounts.length >= MAX_OPPONENT_ACCOUNTS;
    if (settled || (link && isOpponentImportRunning(link.id))) return null;
    return link?.filter ?? defaultOpponentFilter();
}

/**
 * Handles a confirmed online account from the Library entry: opens an already downloaded card,
 * adds the account to an existing same-named opponent or creates a new online-only opponent, and
 * starts or joins the download. A download it starts uses `filter`, when one is given, and keeps it
 * on the link.
 */
export async function enterOnlineOpponent(
    deps: OnlineOpponentDeps,
    account: OpponentAccount,
    filter: OpponentFilter | null = null,
): Promise<void> {
    let listing: DatabaseList | undefined;
    try {
        listing = await publishDatabaseList(deps.mutateCache);
    } catch (error) {
        notifyUnlessCancelled(deps.t("Common.Error", { defaultValue: "Error" }), error, "database");
        return;
    }

    const links = deps.store.get(opponentLinksAtom);
    const existingWithAccount = findLinkWithAccount(links, account);
    if (existingWithAccount) {
        if (existingWithAccount.database) {
            const lookup = listing
                ? lookupDatabaseByFilename(
                      listing.databases,
                      listing.unread,
                      existingWithAccount.database,
                  )
                : undefined;
            if (lookup?.kind === "found") {
                if (lookup.database.type === "success") {
                    await openOpponentCard(
                        deps.store,
                        deps.navigate,
                        deps.mutateCache,
                        existingWithAccount.id,
                    );
                    return;
                }
                reportOpponentUnavailable(deps.t);
                return;
            }
            if (lookup?.kind === "unavailable") {
                reportOpponentUnavailable(deps.t);
                return;
            }
        }
        startOrJoinEntryImport(deps, existingWithAccount, filter);
        return;
    }

    const existingWithName = findOpponentLink(links, account.username);
    if (existingWithName) {
        if (isOpponentImportRunning(existingWithName.id)) {
            notifications.show({
                color: "warning",
                message: deps.t("Databases.Opponent.AddWhileDownloading", {
                    defaultValue:
                        "The games of {{name}} are being downloaded. You can add this account once it has finished.",
                    name: existingWithName.playerName,
                }),
            });
            return;
        }
        if (existingWithName.accounts.length >= MAX_OPPONENT_ACCOUNTS) {
            notifications.show({
                color: "warning",
                message: deps.t("Databases.Opponent.AccountLimit", {
                    defaultValue:
                        "{{name}} already has {{max}} linked accounts, the maximum allowed.",
                    name: existingWithName.playerName,
                    max: MAX_OPPONENT_ACCOUNTS,
                }),
            });
            return;
        }
    }

    const playerName = existingWithName?.playerName ?? account.username;
    const targetId = existingWithName?.id ?? crypto.randomUUID();
    let targetLink: OpponentLink | undefined;
    deps.store.set(opponentLinksAtom, (current) => {
        const next = withOpponentAccount(current, playerName, account, targetId);
        targetLink = next.find((link) => link.id === targetId);
        return next;
    });
    if (!targetLink || !targetLink.accounts.some((other) => sameOpponentAccount(other, account))) {
        return;
    }
    startOrJoinEntryImport(deps, targetLink, filter);
}
