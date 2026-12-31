import { TARGET_REF_PATTERN } from "../topics/format";
import type { HelpTargetEntry } from "../targets";

export type GuideListItem = {
    text: string;
    /** The number written before the item, for an ordered list. */
    number?: number;
    /** Lists indented under this item, one level deep. */
    children?: GuideList[];
};

export type GuideList = { kind: "unordered-list" | "ordered-list"; items: GuideListItem[] };

export type GuideBlock = { kind: "paragraph"; text: string } | GuideList;

export type PlainInlineSegment = { kind: "text"; text: string } | { kind: "code"; text: string };

export type GuideInlineSegment =
    | PlainInlineSegment
    | { kind: "link"; entry: HelpTargetEntry }
    | { kind: "plain"; text: string };

const LIST_ITEM = /^(\s*)(?:-|(\d+)\.) (.*)$/;
/** An item is a child of the item above it from this many columns further in. */
const CHILD_INDENT = 2;
const TAB_COLUMNS = 4;
const DUPLICATE_PARENTHETICAL = /^(\s*)\(([^()]+)\)([\s\S]*)$/;
const INLINE_CODE_SPLIT = /(`[^`\n]+`)/g;

function indentColumns(indent: string): number {
    return indent.replaceAll("\t", " ".repeat(TAB_COLUMNS)).length;
}

/** Adds the item to the last block when that is a list of the same kind, otherwise starts a new list. */
function appendItem(blocks: GuideBlock[], kind: GuideList["kind"], item: GuideListItem) {
    const last = blocks.at(-1);
    if (last?.kind === kind) last.items.push(item);
    else blocks.push({ kind, items: [item] });
}

/**
 * Parses a shipped help topic, or a note in the same plain markup, into paragraphs, unordered
 * lists, and ordered lists. An item of a list may hold one level of child lists; deeper items join
 * that level.
 */
export function parseGuideBlocks(body: string): GuideBlock[] {
    const lines = body.replace(/\r\n/g, "\n").split("\n");
    const blocks: GuideBlock[] = [];
    // The blocks since the last blank line: only these can still grow.
    let open: GuideBlock[] = [];
    let listIndent = 0;

    const flush = () => {
        blocks.push(...open);
        open = [];
    };

    for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (trimmed === "") {
            flush();
            continue;
        }

        const current = open.at(-1);
        const match = LIST_ITEM.exec(rawLine);
        if (match) {
            const [, indentText, number, text] = match;
            const indent = indentColumns(indentText);
            const kind = number === undefined ? "unordered-list" : "ordered-list";
            const item: GuideListItem =
                number === undefined ? { text } : { text, number: Number(number) };
            const parent =
                current && current.kind !== "paragraph" && indent >= listIndent + CHILD_INDENT
                    ? current.items.at(-1)
                    : undefined;
            if (parent) {
                appendItem((parent.children ??= []), kind, item);
            } else {
                listIndent = indent;
                appendItem(open, kind, item);
            }
            continue;
        }

        if (current?.kind === "paragraph") {
            current.text = `${current.text} ${trimmed}`;
        } else {
            open.push({ kind: "paragraph", text: trimmed });
        }
    }

    flush();
    return blocks;
}

type RawInlineToken = { kind: "text"; text: string } | { kind: "target"; target: string };

function tokenizeTargets(text: string): RawInlineToken[] {
    const tokens: RawInlineToken[] = [];
    let cursor = 0;

    for (const match of text.matchAll(TARGET_REF_PATTERN)) {
        const index = match.index ?? 0;
        if (index > cursor) {
            tokens.push({ kind: "text", text: text.slice(cursor, index) });
        }
        tokens.push({ kind: "target", target: match[1] });
        cursor = index + match[0].length;
    }

    if (cursor < text.length) {
        tokens.push({ kind: "text", text: text.slice(cursor) });
    }

    return tokens;
}

/**
 * Splits inline text into plain segments (for `CoachText`) and inline code spans, without
 * interpreting Guide target references or HTML.
 */
export function parseInlineCode(text: string): PlainInlineSegment[] {
    if (text === "") return [];
    const segments: PlainInlineSegment[] = [];
    for (const part of text.split(INLINE_CODE_SPLIT)) {
        if (part === "") continue;
        if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
            segments.push({ kind: "code", text: part.slice(1, -1) });
        } else {
            segments.push({ kind: "text", text: part });
        }
    }
    return segments;
}

/**
 * Splits inline text into plain segments (for `CoachText`), inline code spans, clickable target
 * links, and non-clickable plain labels for targets unavailable in the current build facts.
 * Suppresses an immediately following parenthetical that only repeats the link's own label.
 */
export function parseGuideInline(
    text: string,
    targets: ReadonlyMap<string, HelpTargetEntry>,
    fallbackTargets: ReadonlyMap<string, HelpTargetEntry>,
): GuideInlineSegment[] {
    const tokens = tokenizeTargets(text);
    const segments: GuideInlineSegment[] = [];

    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (token.kind === "target") {
            const entry = targets.get(token.target);
            const label = entry?.label ?? fallbackTargets.get(token.target)?.label ?? "";

            const next = tokens[i + 1];
            if (next?.kind === "text" && label !== "") {
                const match = DUPLICATE_PARENTHETICAL.exec(next.text);
                if (match && match[2].trim() === label.trim()) {
                    next.text = match[3];
                }
            }

            if (entry) {
                segments.push({ kind: "link", entry });
            } else if (label !== "") {
                segments.push({ kind: "plain", text: label });
            }
            continue;
        }

        segments.push(...parseInlineCode(token.text));
    }

    return segments;
}
