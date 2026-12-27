import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import { getDefaultStore } from "jotai";
import type { FileWorkspaceHandle } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import { LINE_SECTION_TAG } from "@/components/files/lineSection";
import { buildFromSources, type PracticeSource } from "@/components/files/opening";
import { filesMutationErrorMessage } from "@/components/files/workspaceError";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { cancellationError } from "@/platform/tauri";
import { tabsAtom } from "@/state/atoms";
import {
    type PracticeCarryReadiness,
    practiceCarryReadiness,
    createPracticeFileDeck,
    fileDeckKey,
    readPracticeDeckPositions,
} from "@/state/practiceStorage";
import { currentRepertoireDocument, type WrittenGamesFacts } from "@/state/repertoireDocument";
import { REPERTOIRE_BOUNDS } from "@/state/repertoireIndex";
import { firstBlockingTabOfFile } from "@/utils/fileGameWrite";
import { lineTitleOf } from "@/utils/lineTitle";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { Position } from "@/utils/practicePosition";
import { carryPracticeProgress } from "@/utils/repertoireCombine";
import type { GameHeaders, TreeState } from "@/utils/treeReducer";
import {
    type CreateRepertoireFromPgnResult,
    outsideTreeLines,
    type RepertoireCreationOptions,
    runRepertoireCreation,
} from "./createRepertoireFromPgn";

/** What a finished combine reports. */
export type CombineReport = {
    /** Games of the new file. */
    games: number;
    /** Games that could not be used, as "file › chapter". */
    unusable: string[];
    skippedForColor: number;
    cardsCarried: number;
    /** Files whose progress was not carried; every file when `progressBlocked`. */
    progressNotCarried: string[];
    /** The practice store took no deck: no progress was carried. */
    progressBlocked: boolean;
};

function fileLabel(file: FileMetadata): string {
    return file.name.replace(/\.pgn$/i, "");
}

/** `headers` with its colour and, on a source file's first game only, the file's name as Section. */
function combinedHeaders(
    headers: GameHeaders,
    color: "white" | "black",
    section: string | null,
): GameHeaders {
    const other = { ...headers.other };
    delete other[LINE_SECTION_TAG];
    if (section !== null) other[LINE_SECTION_TAG] = section;
    return { ...headers, orientation: color, other };
}

/**
 * Combines the chapters of `files` (ticked, in Library order) into one new repertoire in `parent`
 * (f-20261212-08, C7): its games are the files' usable chapters of the chosen colour (a chapter's
 * colour is its own, else its file's), in file order, each with that colour written; the first
 * game of each file carries the file's name as Section. Practice progress is carried into the new
 * file's deck, a closing report names what was left out. The originals are never changed.
 */
export async function combineRepertoireFiles({
    files,
    parent,
    ...options
}: RepertoireCreationOptions & {
    files: readonly FileMetadata[];
    parent: FileWorkspaceHandle | null;
}): Promise<CreateRepertoireFromPgnResult & { combine?: CombineReport }> {
    const { color, t } = options;
    const atoms = options.store ?? getDefaultStore();
    const labels = files.map(fileLabel);
    let readiness: PracticeCarryReadiness = { writable: false };
    let deck: Position[] | null = null;
    let report: CombineReport | null = null;

    const result = await runRepertoireCreation({
        ...options,
        stage: {
            parent,
            collect: async (signal) => {
                // A source open with unsaved work, a conflict or an uninspectable state refuses.
                const tabs = atoms.get(tabsAtom);
                for (const file of files) {
                    const blocking = firstBlockingTabOfFile(tabs, file.handle);
                    if (blocking)
                        return {
                            refusal: t("Repertoire.Combine.Error.OpenTab", { tab: blocking.name }),
                        };
                }
                // The practice inventory settles before anything is read, evaluated once for the run.
                readiness = await practiceCarryReadiness();
                const games: TreeState[] = [];
                const practice: PracticeSource[] = [];
                const unusable: string[] = [];
                let skippedForColor = 0;
                for (const [index, file] of files.entries()) {
                    if (signal?.aborted) throw cancellationError();
                    const document = await currentRepertoireDocument(file.handle);
                    if (document.status !== "ready")
                        return {
                            refusal: `${labels[index]}: ${filesMutationErrorMessage(
                                document.error,
                                t("Repertoire.Combine.Error.Unreadable", {
                                    defaultValue:
                                        "The file could not be read. Check that it is still there and try again.",
                                }),
                                t,
                            )}`,
                        };
                    if (!document.complete)
                        return {
                            refusal: `${labels[index]}: ${
                                document.noTree?.reason === "bound" &&
                                document.noTree.bound === "games"
                                    ? t("Repertoire.Import.Error.TooManyGames", {
                                          max: REPERTOIRE_BOUNDS.games,
                                      })
                                    : t("Repertoire.Import.Error.MaxBytes")
                            }`,
                        };
                    let first = true;
                    for (const game of document.games) {
                        if (!game.usable || !game.tree) {
                            const title = game.tree
                                ? lineTitleOf(game.tree.headers).name
                                : undefined;
                            unusable.push(
                                `${labels[index]} › ${
                                    title ??
                                    t("Databases.Preparation.ChapterFallback", {
                                        number: game.index + 1,
                                    })
                                }`,
                            );
                            continue;
                        }
                        if (game.color !== color) {
                            skippedForColor += 1;
                            continue;
                        }
                        const tree = structuredClone(game.tree);
                        tree.headers = combinedHeaders(
                            tree.headers,
                            color,
                            first ? labels[index] : null,
                        );
                        first = false;
                        games.push(tree);
                        practice.push({
                            root: game.tree.root,
                            color,
                            start: game.start,
                            stable: true,
                        });
                    }
                }
                if (games.length === 0)
                    return { refusal: t("Repertoire.Combine.Error.NothingMerged") };
                if (signal?.aborted) throw cancellationError();
                const carry = await carriedDeck(buildFromSources(practice));
                deck = carry.deck;
                report = {
                    games: games.length,
                    unusable,
                    skippedForColor,
                    cardsCarried: carry.carried,
                    progressNotCarried: carry.notCarried,
                    progressBlocked: !readiness.writable,
                };
                return { games };
            },
            created: async (file) => {
                if (!deck || !report) return;
                try {
                    // The new file's deck, created like any file deck (A3) with no source decks.
                    // A deck already there is not written over: no progress is carried.
                    const created = await createPracticeFileDeck(
                        fileWorkspaceKey(file.handle),
                        null,
                        [],
                        deck,
                    );
                    if (created.status !== "created") {
                        throw new Error("The new file already has a practice deck.");
                    }
                } catch (error) {
                    // The file stays; the report says that no progress was carried. No retry.
                    warnSafely(
                        `Combined repertoire deck not written: ${safeFailureContext(error).message}`,
                    );
                    report = {
                        ...report,
                        cardsCarried: 0,
                        progressBlocked: true,
                        progressNotCarried: labels,
                    };
                }
            },
            announce: ({ facts }) => {
                if (report) notifyCombineReport(t, report, facts);
            },
        },
    });
    return result.status === "opened" && report ? { ...result, combine: report } : result;

    /**
     * The new file's cards with the sources' progress carried over, or no deck when the practice
     * store takes none. A source whose file deck cannot be read (its deck step failed, for a
     * failed migration among other causes) carries nothing and is named; a healthy file deck is
     * read whatever else its file's inventory reports (A14).
     */
    async function carriedDeck(
        positions: Position[],
    ): Promise<{ deck: Position[] | null; carried: number; notCarried: string[] }> {
        if (!readiness.writable) return { deck: null, carried: 0, notCarried: labels };
        const decks: Position[][] = [];
        const notCarried: string[] = [];
        for (let index = 0; index < files.length; index += 1) {
            const fileId = fileWorkspaceKey(files[index].handle);
            try {
                decks.push(await readPracticeDeckPositions(fileDeckKey(fileId)));
            } catch (error) {
                warnSafely(
                    `Combine: practice of ${labels[index]} not carried: ${safeFailureContext(error).message}`,
                );
                notCarried.push(labels[index]);
            }
        }
        const carry = carryPracticeProgress(positions, decks);
        return { deck: carry.positions, carried: carry.carried, notCarried };
    }
}

/**
 * The lines of a combine's closing report, in plain words: the games; those that are not part of
 * the new repertoire's tree (`facts`), when there are any; the practice progress only
 * when some was carried, or the warning when it could not be; skipped and unusable chapters only
 * when there are any; and that the original files are unchanged.
 */
export function combineReportLines(
    t: TFunction,
    report: CombineReport,
    facts: WrittenGamesFacts,
): string[] {
    return [
        t("Repertoire.Combine.Report.Chapters", { count: report.games }),
        ...outsideTreeLines(t, facts),
        ...(report.progressBlocked
            ? [t("Repertoire.Combine.Report.NoProgress")]
            : report.cardsCarried > 0
              ? [t("Repertoire.Combine.Report.Progress", { count: report.cardsCarried })]
              : []),
        ...(!report.progressBlocked && report.progressNotCarried.length > 0
            ? [
                  t("Repertoire.Combine.Report.NotCarried", {
                      list: report.progressNotCarried.join(", "),
                  }),
              ]
            : []),
        ...(report.skippedForColor > 0
            ? [t("Repertoire.Combine.Report.SkippedColor", { number: report.skippedForColor })]
            : []),
        ...(report.unusable.length > 0
            ? [
                  t("Repertoire.Combine.Report.Unusable", {
                      number: report.unusable.length,
                      list: report.unusable.join(", "),
                  }),
              ]
            : []),
        t("Repertoire.Combine.Report.Originals"),
    ];
}

/** The closing report of a combine, kept on screen until it is dismissed. */
function notifyCombineReport(t: TFunction, report: CombineReport, facts: WrittenGamesFacts): void {
    const lines = combineReportLines(t, report, facts);
    const degraded =
        outsideTreeLines(t, facts).length > 0 ||
        report.progressBlocked ||
        report.progressNotCarried.length > 0 ||
        report.unusable.length > 0;
    notifications.show({
        color: degraded ? "warning" : "success",
        autoClose: false,
        title: t("Repertoire.Combine.Report.Title"),
        message: lines.join("\n"),
        style: { whiteSpace: "pre-line" },
    });
}
