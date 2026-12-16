import { useTranslation } from "react-i18next";
import useSWR from "swr/immutable";
import type { ExplorerBook, OpeningBookFigures } from "@/bindings";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { isMissingOrReplacedFile } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import type { Opening } from "@/utils/db";

function opening(move: string, figures: OpeningBookFigures): Opening {
    return {
        move,
        white: figures.white,
        draw: figures.draw,
        black: figures.black,
        average_rating: figures.averageRating,
    };
}

/** One position of a book as the explorer's rows; the total is the position's own record. */
async function fetchBookOpening(book: ExplorerBook, fen: string) {
    const position = await tauri.readOpeningBook(book.handle, fen);
    return {
        total: opening("", position.figures),
        openings: position.moves.map(
            (entry): Opening => ({
                ...opening(entry.san, entry.figures),
                annotation: entry.annotation,
                mark: entry.mark,
            }),
        ),
    };
}

/**
 * One ChessBase book column's request, identified by book and position; a superseded or unmounted
 * request delivers nothing, and a failed one is not retried by itself. A book holds no games.
 */
export function useBookExplorer(book: ExplorerBook | null, fen: string, enabled: boolean) {
    const { t } = useTranslation();
    const key = enabled && book ? ({ type: "book", book: book.handle, fen } as const) : null;
    const owner = useNativeRequestOwner(key);
    const { data, isLoading, error } = useSWR(
        key,
        () => owner!.run(() => fetchBookOpening(book!, fen)),
        { shouldRetryOnError: false },
    );
    const message = inlineFailureMessage(error, undefined, t("OpeningBook.Unreadable"));
    return {
        openings: data?.openings ?? [],
        total: data?.total,
        games: [],
        loading: Boolean(key) && isLoading,
        error:
            message !== undefined && isMissingOrReplacedFile(error)
                ? t("OpeningBook.Moved")
                : message,
    };
}
