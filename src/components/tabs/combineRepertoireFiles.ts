import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import { getDefaultStore } from "jotai";
import { INITIAL_FEN } from "chessops/fen";
import type { FileWorkspaceHandle } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import { buildFromTree } from "@/components/files/opening";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tabsAtom } from "@/state/atoms";
import {
    type PracticeCarryReadiness,
    practiceCarryReadiness,
    readPracticeDeckPositions,
    writeNewPracticeDeck,
} from "@/state/practiceStorage";
import { firstBlockingTabOfFile } from "@/utils/fileGameWrite";
import { lineTitleOf } from "@/utils/lineTitle";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { Position } from "@/utils/practicePosition";
import {
    carryPracticeProgress,
    chapterMainLine,
    chapterMainReplies,
    keepTrainedReplies,
    nameCombinedTree,
    type PlacedChapter,
    placeChapterComments,
    shortenFileLabels,
} from "@/utils/repertoireCombine";
import {
    RepertoireImportError,
    type RepertoireMerger,
    type RepertoireMergeRefusalReason,
    repertoireSizeRefusal,
} from "@/utils/repertoireImport";
import { withSingleTreeLayout } from "@/utils/repertoireLayout";
import { getTreeStats } from "@/utils/repertoire";
import { getBoardState, ownReplySummary, type TreeNode, type TreeState } from "@/utils/treeReducer";
import {
    type CreateRepertoireFromPgnResult,
    type RepertoireCreationOptions,
    repertoireMergeRefusalMessage,
    runRepertoireCreation,
} from "./createRepertoireFromPgn";

/** What a finished combine reports (O7's closing report). */
export type CombineReport = {
    chaptersMerged: number;
    lines: number;
    /** Replies a file played beside the tree's answer, kept so practice accepts them. */
    keptTrained: number;
    /** Positions where the player has several replies (`ownReplySummary`). */
    severalReplies: number;
    /** Of those replies, the ones practice does not accept yet (side lines in the files). */
    openReplies: number;
    /** Chapters that could not be placed, as "file › chapter". */
    unplaced: string[];
    skippedForColor: number;
    namesCreated: number;
    cardsCarried: number;
    /** Files whose progress was not carried; every file when `progressBlocked`. */
    progressNotCarried: string[];
    /** The practice store took no deck: no progress was carried. */
    progressBlocked: boolean;
};

const STANDARD_BOARD_STATE = getBoardState(INITIAL_FEN);

function fileLabel(file: FileMetadata): string {
    return file.name.replace(/\.pgn$/i, "");
}

/**
 * Combines the chapters of `files` (ticked, in Library order) into one new single-tree repertoire
 * in `parent` through the shared creation pipeline: chapters from the standard position first,
 * then the others where their position occurs; names from the chapters; the `RepertoireLayout
 * "tree"` tag; the practice progress carried into the new deck; a closing report. The originals
 * are never changed (R8). An opened result carries the report.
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
    // Position names leave out the leading text every file name shares ("Weiß_").
    const nameLabels = shortenFileLabels(labels);
    const placed: PlacedChapter[] = [];
    const deferred: { game: TreeState; file: number; label: string; title: string | undefined }[] =
        [];
    const unplaced: string[] = [];
    const games: number[] = files.map(() => 0);
    const chapters: number[] = files.map(() => 0);
    let skippedForColor = 0;
    let readiness: PracticeCarryReadiness = { writable: false, failedFiles: new Set() };
    let deck: Position[] | null = null;
    let report: CombineReport | null = null;

    const addChapter = (
        merger: RepertoireMerger,
        game: TreeState,
        file: number,
        label: string,
        title: string | undefined,
    ): RepertoireMergeRefusalReason | null => {
        // A chapter from the standard position anchors at the combined root: its comment before
        // the first move describes the chapter, so it goes on the chapter's position afterwards
        // (`placeChapterComments`) instead of onto the root. The root's other annotations stay.
        const comment =
            getBoardState(game.root.fen) === STANDARD_BOARD_STATE && game.root.comment.trim() !== ""
                ? game.root.comment
                : undefined;
        const source =
            comment === undefined ? game : { ...game, root: { ...game.root, comment: "" } };
        let anchor: TreeNode | null = null;
        const refusal = merger.add(source, (node) => {
            anchor = node;
        });
        if (refusal !== null) return refusal;
        if (anchor) {
            placed.push({
                file,
                title,
                mainLine: chapterMainLine(game),
                anchor,
                comment,
                mainReplies: chapterMainReplies(game, color),
            });
        } else unplaced.push(label);
        return null;
    };

    const result = await runRepertoireCreation({
        ...options,
        sources: files.map((file) => ({ kind: "file" as const, file })),
        stage: {
            parent,
            // The player's own files: a side line of theirs is no conflict (several own replies).
            markConflicts: false,
            prepare: async () => {
                // A source open with unsaved work, a conflict or an uninspectable state refuses.
                const tabs = atoms.get(tabsAtom);
                for (const file of files) {
                    const blocking = firstBlockingTabOfFile(tabs, file.handle);
                    if (blocking)
                        return t("Repertoire.Combine.Error.OpenTab", { tab: blocking.name });
                }
                // The migration pass settles before anything is read, evaluated once for the run.
                readiness = await practiceCarryReadiness();
                return null;
            },
            onGame: (merger, game, index) => {
                chapters[index] += 1;
                const orientation = game.headers.orientation;
                if (orientation && orientation !== color) {
                    skippedForColor += 1;
                    return null;
                }
                const title = lineTitleOf(game.headers).name;
                const chapterName =
                    title ??
                    t("Databases.Preparation.ChapterFallback", { number: chapters[index] });
                const label = `${labels[index]} › ${chapterName}`;
                if (getBoardState(game.root.fen) !== STANDARD_BOARD_STATE) {
                    deferred.push({ game, file: index, label, title });
                    return null;
                }
                return addChapter(merger, game, index, label, title);
            },
            sourceRead: (index, count) => {
                games[index] = count;
            },
            sourceFailed: (error, index, message) =>
                // A ticked file with no usable game adds nothing; the run goes on.
                error instanceof RepertoireImportError && error.code === "no-usable-games"
                    ? "skip"
                    : `${labels[index]}: ${message}`,
            mergeHeldBack: (merger) => {
                for (const chapter of deferred) {
                    const refusal = addChapter(
                        merger,
                        chapter.game,
                        chapter.file,
                        chapter.label,
                        chapter.title,
                    );
                    if (refusal !== null) return;
                }
            },
            complete: async (merged) => {
                if (placed.length === 0) {
                    return { refusal: t("Repertoire.Combine.Error.NothingMerged") };
                }
                const namesCreated = nameCombinedTree(merged.root, placed, nameLabels);
                placeChapterComments(merged.root, placed, nameLabels);
                const keptTrained = keepTrainedReplies(merged.root, placed, color);
                const tree = { ...merged, headers: withSingleTreeLayout(merged.headers) };
                // Names, comments and the tag were added after the merger's checks: it must still fit.
                const sizeRefusal = repertoireSizeRefusal(tree);
                if (sizeRefusal !== null) {
                    return { refusal: repertoireMergeRefusalMessage(sizeRefusal, t) };
                }
                // Several own replies of the finished tree, as the tree statistics line counts them.
                const replies = ownReplySummary(tree.root, color, []);
                const carry = await carriedDeck(tree.root);
                deck = carry.deck;
                report = {
                    chaptersMerged: placed.length,
                    lines: getTreeStats(tree.root).leafs,
                    keptTrained,
                    severalReplies: replies.severalReplies,
                    openReplies: replies.openReplies.length,
                    unplaced,
                    skippedForColor,
                    namesCreated,
                    cardsCarried: carry.carried,
                    progressNotCarried: carry.notCarried,
                    progressBlocked: !readiness.writable,
                };
                return tree;
            },
            created: async (file) => {
                if (!deck || !report) return;
                try {
                    await writeNewPracticeDeck(fileWorkspaceKey(file.handle), 0, deck);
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
            announce: () => {
                if (report) notifyCombineReport(t, report);
            },
        },
    });
    return result.status === "opened" && report ? { ...result, combine: report } : result;

    /**
     * The deck of the combined tree with the sources' progress carried over, or no deck when the
     * practice store takes none. A file whose migration failed or whose deck cannot be read
     * carries nothing and is named.
     */
    async function carriedDeck(
        root: TreeNode,
    ): Promise<{ deck: Position[] | null; carried: number; notCarried: string[] }> {
        if (!readiness.writable) return { deck: null, carried: 0, notCarried: labels };
        const decks: Position[][] = [];
        const notCarried: string[] = [];
        for (let index = 0; index < files.length; index += 1) {
            const fileId = fileWorkspaceKey(files[index].handle);
            if (readiness.failedFiles.has(fileId)) {
                notCarried.push(labels[index]);
                continue;
            }
            // A file carries all of its decks or none: a deck that cannot be read leaves it out.
            const fileDecks: Position[][] = [];
            try {
                for (let game = 0; game < games[index]; game += 1) {
                    fileDecks.push(await readPracticeDeckPositions(fileId, game));
                }
                decks.push(...fileDecks);
            } catch (error) {
                warnSafely(
                    `Combine: practice of ${labels[index]} not carried: ${safeFailureContext(error).message}`,
                );
                notCarried.push(labels[index]);
            }
        }
        const carry = carryPracticeProgress(buildFromTree(root, color, []), decks);
        return { deck: carry.positions, carried: carry.carried, notCarried };
    }
}

/** The closing report of a combine, kept on screen until it is dismissed. */
function notifyCombineReport(t: TFunction, report: CombineReport): void {
    const lines = [
        t("Repertoire.Combine.Report.Merged", {
            chapters: report.chaptersMerged,
            lines: report.lines,
        }),
        t("Repertoire.Combine.Report.Kept", { number: report.keptTrained }),
        t("Repertoire.Combine.Report.Several", {
            positions: report.severalReplies,
            open: report.openReplies,
        }),
        t("Repertoire.Combine.Report.Names", { number: report.namesCreated }),
        ...(report.skippedForColor > 0
            ? [t("Repertoire.Combine.Report.SkippedColor", { number: report.skippedForColor })]
            : []),
        ...(report.unplaced.length > 0
            ? [
                  t("Repertoire.Combine.Report.Unplaced", {
                      number: report.unplaced.length,
                      list: report.unplaced.join(", "),
                  }),
              ]
            : []),
        report.progressBlocked
            ? t("Repertoire.Combine.Report.NoProgress")
            : t("Repertoire.Combine.Report.Carried", { number: report.cardsCarried }),
        ...(!report.progressBlocked && report.progressNotCarried.length > 0
            ? [
                  t("Repertoire.Combine.Report.NotCarried", {
                      list: report.progressNotCarried.join(", "),
                  }),
              ]
            : []),
        t("Repertoire.Combine.Report.Originals"),
    ];
    const degraded =
        report.progressBlocked ||
        report.progressNotCarried.length > 0 ||
        report.unplaced.length > 0;
    notifications.show({
        color: degraded ? "warning" : "success",
        autoClose: false,
        title: t("Repertoire.Combine.Report.Title"),
        message: lines.join("\n"),
        style: { whiteSpace: "pre-line" },
    });
}
