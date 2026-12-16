import { expect } from "vitest";
import {
    type CommentDialectCase,
    commentMarkedText,
    commentMarkSelector,
} from "./commentDialectCases";

/** Compare mark coverage across the reader and editor. */
export function assertCommentFormatting(
    element: Element,
    fixture: Pick<CommentDialectCase, "text" | "formatting" | "absent">,
    surface: "editor" | "reader",
): void {
    for (const selector of fixture.absent) {
        expect(element.querySelector(commentMarkSelector(selector))).toBeNull();
    }
    for (const mark of fixture.formatting) {
        // The editor keeps a link's title as that attribute; the reader shows it in the app's tooltip.
        const selector =
            surface === "reader"
                ? mark.selector.replace("[title=", "[data-tooltip=")
                : mark.selector;
        expect(commentMarkedText(element, selector).replace(/\s/g, "")).toBe(
            mark.text.replace(/\s/g, ""),
        );
    }
}
