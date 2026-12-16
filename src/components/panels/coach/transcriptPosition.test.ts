import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
    anchorShift,
    captureAnchor,
    LINE_START_ATTRIBUTE,
    MAX_READING_POSITIONS,
    MESSAGE_ATTRIBUTE,
    QUESTION_ATTRIBUTE,
    questionAbove,
    readingPosition,
    ROUND_ATTRIBUTE,
} from "./transcriptPosition";

// jsdom lays nothing out: each element's place comes from its `data-box`, "top,bottom", and the
// frame shows 100 to 300.
let viewport: HTMLElement;
const original = Element.prototype.getBoundingClientRect;

beforeEach(() => {
    viewport = document.createElement("div");
    viewport.dataset.box = "100,300";
    Element.prototype.getBoundingClientRect = function (this: Element) {
        const [top, bottom] = (this.getAttribute("data-box") ?? "0,0").split(",").map(Number);
        return DOMRect.fromRect({ x: 0, y: top, width: 100, height: bottom - top });
    };
});
afterEach(() => {
    Element.prototype.getBoundingClientRect = original;
});

const line = (top: number) => `<span ${LINE_START_ATTRIBUTE} data-box="${top},${top}"></span>`;
const question = (id: string, top: number, bottom: number) =>
    `<div ${MESSAGE_ATTRIBUTE}="${id}" ${QUESTION_ATTRIBUTE} data-box="${top},${bottom}"></div>`;
const answer = (id: string, top: number, bottom: number, content: string) =>
    `<div ${MESSAGE_ATTRIBUTE}="${id}" data-box="${top},${bottom}">${content}</div>`;
const round = (index: number, top: number, content: string) =>
    `<div ${ROUND_ATTRIBUTE}="${index}" data-box="${top},${top}">${content}</div>`;

describe("the line being read", () => {
    test("is the first that starts inside the frame", () => {
        viewport.innerHTML =
            question("q", -50, 0) + answer("a", 10, 900, line(60) + line(140) + line(220));
        expect(captureAnchor(viewport)).toEqual({ message: "a", round: null, line: 2, offset: 40 });
    });

    test("is the last one above where a single line fills the frame, and none without messages", () => {
        viewport.innerHTML = answer("a", 10, 900, line(60) + line(400));
        expect(captureAnchor(viewport)).toEqual({
            message: "a",
            round: null,
            line: 1,
            offset: -40,
        });
        viewport.innerHTML = answer("a", 10, 900, line(60));
        expect(captureAnchor(viewport)?.line).toBe(1);
        viewport.innerHTML = "";
        expect(captureAnchor(viewport)).toBeNull();
    });

    test("is found in its round, and in the finished answer that replaces the rounds", () => {
        const anchor = { message: "a", round: "1", line: 1, offset: 20 };
        viewport.innerHTML = answer("a", 10, 900, round(0, 10, line(50)) + round(1, 90, line(150)));
        expect(anchorShift(viewport, anchor)).toBe(30);
        viewport.innerHTML = answer("a", 10, 900, line(70));
        expect(anchorShift(viewport, anchor)).toBe(-50);
    });

    test("is the last one of a text that became shorter, and nowhere once its message is gone", () => {
        viewport.innerHTML = answer("a", 10, 900, line(70));
        expect(anchorShift(viewport, { message: "a", round: null, line: 9, offset: 0 })).toBe(-30);
        expect(anchorShift(viewport, { message: "b", round: null, line: 0, offset: 0 })).toBeNull();
    });
});

describe("the question above", () => {
    test("is the one of the answer being read, and at the end the last one", () => {
        viewport.innerHTML =
            question("q1", -400, -380) +
            answer("a1", -380, 250, "") +
            question("q2", 250, 270) +
            answer("a2", 270, 300, "");
        const above = (atEnd: boolean) =>
            questionAbove(viewport, atEnd)?.getAttribute(MESSAGE_ATTRIBUTE) ?? null;
        expect(above(false)).toBe("q1");
        // The last answer is short: its question is in view.
        expect(above(true)).toBeNull();
    });

    test("is none while the read answer's question is at the frame's edge, a fraction included", () => {
        viewport.innerHTML = question("q1", -400, -380) + question("q2", 100.6, 130);
        expect(questionAbove(viewport, false)).toBeNull();
    });
});

test("reading positions are kept for the latest shown conversations", () => {
    const first = readingPosition("first");
    const second = readingPosition("second");
    for (let index = 0; index < MAX_READING_POSITIONS - 2; index++) readingPosition(`c${index}`);
    expect(readingPosition("first")).toBe(first);
    readingPosition("one more");
    expect(readingPosition("first")).toBe(first);
    expect(readingPosition("second")).not.toBe(second);
});
