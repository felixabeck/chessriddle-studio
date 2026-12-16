/**
 * Where a reader is in a conversation's transcript (f-20261215-16): at its end, which the
 * transcript follows, or at a line of one of its messages, which stays where it is on the screen
 * whatever changes above or below it.
 *
 * Attributes name the places: `MESSAGE_ATTRIBUTE` a question or an answer by its id
 * (`QUESTION_ATTRIBUTE` marks the questions among them),
 * `ROUND_ATTRIBUTE` the text of one round of a running answer, and `LINE_START_ATTRIBUTE` every
 * start of a line of text after the first. A finished answer keeps the running one's id and line
 * breaks, so a line keeps its name when the one replaces the other.
 */
export const MESSAGE_ATTRIBUTE = "data-transcript-message";
export const QUESTION_ATTRIBUTE = "data-transcript-question";
export const ROUND_ATTRIBUTE = "data-transcript-round";
export const LINE_START_ATTRIBUTE = "data-line-start";

/** A line of the transcript and how far below the frame's upper edge it is shown. */
type ReadingAnchor = {
    message: string;
    /** The round of a running answer; `null` for a question and a finished answer. */
    round: string | null;
    /** 0 is the start of the text, n the line after its nth line break. */
    line: number;
    offset: number;
};

export type ReadingPosition = {
    following: boolean;
    /** The line a reader away from the end is at. */
    anchor: ReadingAnchor | null;
    /** The newest question that has been shown (`nextAsked`); 0 before the first. */
    asked: number;
};

/** The conversations whose reading position the window remembers, the latest shown ones. */
export const MAX_READING_POSITIONS = 50;

const positions = new Map<string, ReadingPosition>();

/**
 * The reading position of a conversation, for this window's lifetime. A conversation shown for
 * the first time starts at its end.
 */
export function readingPosition(conversationId: string): ReadingPosition {
    const position = positions.get(conversationId) ?? { following: true, anchor: null, asked: 0 };
    positions.delete(conversationId);
    positions.set(conversationId, position);
    for (const oldest of positions.keys()) {
        if (positions.size <= MAX_READING_POSITIONS) break;
        positions.delete(oldest);
    }
    return position;
}

/** Scroll positions are whole pixels in some browsers, so a place may sit this far off its edge. */
const ROUNDING_SLACK_PX = 1;

type Place = { element: Element; anchor: Omit<ReadingAnchor, "offset"> };

/** The places of one message from top to bottom: each text's start and its line starts. */
function placesOf(message: Element): Place[] {
    const id = message.getAttribute(MESSAGE_ATTRIBUTE) ?? "";
    const rounds = [...message.querySelectorAll(`[${ROUND_ATTRIBUTE}]`)];
    return (rounds.length > 0 ? rounds : [message]).flatMap((text) =>
        [text, ...text.querySelectorAll(`[${LINE_START_ATTRIBUTE}]`)].map((element, line) => ({
            element,
            anchor: { message: id, round: text.getAttribute(ROUND_ATTRIBUTE), line },
        })),
    );
}

/**
 * The line the reader is at: the first one that starts inside the frame, or, where a single line
 * fills it, the one that started last above it. `null` in a transcript without messages.
 */
export function captureAnchor(viewport: HTMLElement): ReadingAnchor | null {
    const view = viewport.getBoundingClientRect();
    let above: ReadingAnchor | null = null;
    for (const message of viewport.querySelectorAll(`[${MESSAGE_ATTRIBUTE}]`)) {
        // A message wholly above the frame holds no line inside it.
        if (message.getBoundingClientRect().bottom < view.top) continue;
        for (const { element, anchor } of placesOf(message)) {
            const offset = element.getBoundingClientRect().top - view.top;
            if (offset >= view.height) return above ?? { ...anchor, offset };
            if (offset >= 0) return { ...anchor, offset };
            above = { ...anchor, offset };
        }
    }
    return above;
}

/**
 * How far the transcript must be scrolled to show `anchor` where the reader had it, or `null`
 * when its message is gone. A line its text no longer has stands for the text's last one.
 */
export function anchorShift(viewport: HTMLElement, anchor: ReadingAnchor): number | null {
    const message = [...viewport.querySelectorAll(`[${MESSAGE_ATTRIBUTE}]`)].find(
        (element) => element.getAttribute(MESSAGE_ATTRIBUTE) === anchor.message,
    );
    if (!message) return null;
    const places = placesOf(message);
    const sameRound = places.filter((place) => place.anchor.round === anchor.round);
    const candidates = sameRound.length > 0 ? sameRound : places;
    const place = candidates[Math.min(anchor.line, candidates.length - 1)];
    const offset = place.element.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    return offset - anchor.offset;
}

/**
 * The question of the answer being read, when it is out of view above the frame; else `null`. At
 * the transcript's end that is the last question, further up the one before the frame's upper
 * edge.
 */
export function questionAbove(viewport: HTMLElement, atEnd: boolean): Element | null {
    const top = viewport.getBoundingClientRect().top + ROUNDING_SLACK_PX;
    const questions = [...viewport.querySelectorAll(`[${QUESTION_ATTRIBUTE}]`)];
    const question = atEnd
        ? questions.at(-1)
        : questions.findLast((element) => element.getBoundingClientRect().top <= top);
    return question && question.getBoundingClientRect().bottom <= top ? question : null;
}
