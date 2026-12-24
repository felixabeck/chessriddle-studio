import type {
    ExplorerBook,
    OpeningBookFailure,
    OpeningBookFigures,
    OpeningBookMove,
    PersonalToolCall,
    PersonalToolOutcome,
} from "@/bindings";
import { isMissingOrReplacedFile, normalizeError, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import type { Atoms } from "@/state/aiTurnController";
import { explorerBooksAtom } from "@/state/atoms";
import { ANNOTATION_INFO, nagGlyph } from "@/utils/annotation";
import { clean, error, ok } from "@/utils/coach/personalToolAnswer";

function figuresText({ white, draw, black, averageRating }: OpeningBookFigures): string {
    const rating = averageRating === null ? "" : `, average rating ${averageRating}`;
    return `${white + draw + black} games (White won ${white}, drawn ${draw}, Black won ${black})${rating}`;
}

function moveText({ san, figures, annotation, mark }: OpeningBookMove): string {
    const glyph = annotation === null ? undefined : nagGlyph(annotation);
    return [
        `- ${san}: ${figuresText(figures)}`,
        ...(glyph ? [`annotated ${glyph} (${ANNOTATION_INFO[glyph].name})`] : []),
        ...(mark === "main" ? ["marked as a main move"] : []),
        ...(mark === "avoid" ? ["marked as not to be played"] : []),
    ].join("; ");
}

/** Why a book's own files cannot be read, as the Coach passes it on. */
const FAILURE_TEXT: Record<OpeningBookFailure, string> = {
    unreadable: "its files are damaged or incomplete.",
    missingFile: "a file is missing. Its .ctg, .cto and .ctb files must be in one folder.",
    indexMismatch:
        "its .cto and .ctb files do not belong to its .ctg file. The player can close the book in ChessBase and copy all three files again.",
};

/** What one book holds at `fen`; a book that cannot be read says so and does not end the call. */
async function bookLines(book: ExplorerBook, fen: string, signal: AbortSignal): Promise<string[]> {
    const name = `"${clean(book.name)}"`;
    try {
        const { figures, moves } = await tauri.readOpeningBook(book.handle, fen);
        if (moves.length === 0 && figures.white + figures.draw + figures.black === 0) {
            return [`${name}: this position is not in the book.`];
        }
        return [`${name}: ${figuresText(figures)}`, ...moves.map(moveText)];
    } catch (cause) {
        if (signal.aborted) return [];
        if (isMissingOrReplacedFile(cause)) {
            return [
                `${name}: could not be read: its file was moved, replaced or deleted. The player can remove it in the opening explorer and add it again.`,
            ];
        }
        const failure = normalizeError(cause);
        if (failure.openingBook) {
            return [`${name}: could not be read: ${FAILURE_TEXT[failure.openingBook]}`];
        }
        warnSafely(`personal Coach: an opening book could not be read: ${failure.message}`);
        return [`${name}: could not be read.`];
    }
}

/**
 * `opening_books`: a position in the ChessBase books of the explorer's list, the only ones the
 * Coach reads. `book` narrows the answer to the books of that name; a name the list does not hold
 * is refused before anything is read.
 */
export async function openingBooks(
    atoms: Pick<Atoms, "get">,
    request: Extract<PersonalToolCall, { kind: "openingBooks" }>,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    const listed = atoms.get(explorerBooksAtom);
    if (listed.length === 0) return error("noOpeningBooks");
    // The Coach knows a book by its cleaned name, so that is what it is asked for by.
    const wanted = request.book == null ? null : clean(request.book).toLowerCase();
    const books =
        wanted === null
            ? listed
            : listed.filter((book) => clean(book.name).toLowerCase() === wanted);
    if (books.length === 0) return error("unknownOpeningBook");
    // The names come first: a long answer is cut at its end, and a name asks for one book.
    const lines = [`Opening books read: ${books.map(({ name }) => `"${clean(name)}"`).join(", ")}`];
    for (const book of books) {
        lines.push("", ...(await bookLines(book, request.fen, signal)));
        if (signal.aborted) return error("tooSlow");
    }
    return ok(lines.join("\n"));
}
