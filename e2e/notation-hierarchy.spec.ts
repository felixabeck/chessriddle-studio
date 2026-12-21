import type { Locator, Page } from "@playwright/test";
import type { Token } from "../src/bindings/generated";
import {
    assertNothingClipped,
    contrastRatio,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    paintedText,
    pgnFileCommands,
    selectFilesTreeRow,
    test,
    toggleNotationViewOption,
    waitForBoardSizeSettled,
    waitForFontsSettled,
    scrollbarFreeScreenshot,
    type MockScenario,
    wheelBoardStackTo,
    wheelColumnTo,
} from "./fixtures";

const MAIN_SAN = "e4";
const VARIATION_SAN = "Nc3";
const CURRENT_VARIATION_SAN = "d3";
const NAG_MAIN_SAN = "Nf3?";
const NAG_VARIATION_SAN = "f5?";
const MAIN_COMMENT = "Main-line comment";
const VARIATION_COMMENT = "Variation comment";
// Keep the pointer and selected move clear of the viewport's bottom/top edges.
const SCROLL_CLEARANCE_PX = 40;

const hierarchyTokens: Token[] = [
    { type: "Header", value: { tag: "Event", value: "E2E" } },
    { type: "Header", value: { tag: "White", value: "Weiss" } },
    { type: "Header", value: { tag: "Black", value: "Schwarz" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    { type: "San", value: "e4" },
    { type: "San", value: "e5" },
    { type: "Comment", value: MAIN_COMMENT },
    { type: "San", value: "Nf3" },
    { type: "Nag", value: "$2" },
    { type: "San", value: "Nc6" },
    { type: "San", value: "Bb5" },
    { type: "San", value: "a6" },
    { type: "ParenOpen" },
    { type: "San", value: "f5" },
    { type: "Nag", value: "$2" },
    { type: "Comment", value: VARIATION_COMMENT },
    { type: "San", value: "Nc3" },
    { type: "ParenOpen" },
    { type: "San", value: "d3" },
    { type: "ParenClose" },
    { type: "San", value: "fxe4" },
    { type: "ParenClose" },
    { type: "San", value: "Ba4" },
    { type: "San", value: "Nf6" },
    { type: "Outcome", value: "*" },
];

type HierarchyNames = {
    mainSan: string;
    variationSan: string;
    currentVariationSan: string;
    nagMainSan: string;
    nagVariationSan: string;
    mainComment: string;
    variationComment: string;
};

type HierarchyMetrics = {
    mainSanSize: number;
    lineStartSize: number;
    lineStartWeight: number;
    variationSanSize: number;
    mainSanWeight: number;
    variationSanWeight: number;
    mainCommentSize: number;
    variationCommentSize: number;
    blockBackground: string;
    inset: string;
    cardBackground: string;
    blockGuide: string;
    primary: string;
    variationSanColor: string;
    variationCommentColor: string;
    dimmed: string;
    mainSanColor: string;
    nagVariationColor: string;
    nagMainColor: string;
    opacities: string[];
    filters: string[];
    currentCellBackground: string;
    otherCellBackground: string;
    scrollWidth: number;
    clientWidth: number;
};

const hierarchyNames: HierarchyNames = {
    mainSan: MAIN_SAN,
    variationSan: VARIATION_SAN,
    currentVariationSan: CURRENT_VARIATION_SAN,
    nagMainSan: NAG_MAIN_SAN,
    nagVariationSan: NAG_VARIATION_SAN,
    mainComment: MAIN_COMMENT,
    variationComment: VARIATION_COMMENT,
};

async function mockHierarchyGame(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    options: { colorScheme?: "light" | "dark" } = {},
) {
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
            lex_pgn: {
                pgnTokens: {
                    [filesWorkspaceFixture.pgnGame]: hierarchyTokens,
                },
            },
        }),
    });
    if (options.colorScheme) {
        await page.emulateMedia({ colorScheme: options.colorScheme });
        await page.addInitScript(
            (scheme) => localStorage.setItem("mantine-color-scheme", scheme),
            options.colorScheme,
        );
    }
    await page.addInitScript(() => {
        localStorage.setItem("letters", JSON.stringify("letters"));
    });
}

function notationViewport(page: Page) {
    return page.locator(".mantine-ScrollArea-viewport").filter({
        has: page.getByRole("button", { name: MAIN_SAN, exact: true }),
    });
}

async function openLibraryFile(page: Page) {
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
}

async function openHierarchyGame(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    colorScheme?: "light" | "dark",
) {
    await mockHierarchyGame(page, mockScenario, { colorScheme });
    await openLibraryFile(page);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("button", { name: "View options", exact: true })).toBeVisible();
    const notation = notationViewport(page);
    await expect(notation).toHaveCount(1);
    await expect(
        notation.getByRole("button", { name: NAG_VARIATION_SAN, exact: true }),
    ).toBeVisible();
    await expect(notation.getByText(MAIN_COMMENT)).toBeVisible();
    await expect(notation.getByText(VARIATION_COMMENT)).toBeVisible();
    await wheelBoardStackTo(page, page.locator("#bottomRight"));
    await wheelColumnTo(
        page,
        page.getByRole("button", { name: "Go to end", exact: true }).locator("../.."),
        notation,
    );
    const current = notation.getByRole("button", { name: CURRENT_VARIATION_SAN, exact: true });
    const viewBox = (await notation.boundingBox())!;
    const currentBox = (await current.boundingBox())!;
    await page.mouse.move(
        viewBox.x + viewBox.width / 2,
        Math.min(viewBox.y + viewBox.height / 2, page.viewportSize()!.height - SCROLL_CLEARANCE_PX),
    );
    await page.mouse.wheel(0, currentBox.y - viewBox.y - SCROLL_CLEARANCE_PX);
    await current.click();
    await expect(notation.locator('[data-notation-current="true"] button')).toHaveText(
        CURRENT_VARIATION_SAN,
    );
    await waitForFontsSettled(page);
    await page.mouse.move(0, 0);
    return notation;
}

/** Opens a game in a window tall enough for a long notation, with these values in localStorage. */
async function openTallGame(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    tokens: Token[],
    storage: Record<string, string> & { "mantine-color-scheme": "light" | "dark" },
) {
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
            lex_pgn: { pgnTokens: { [filesWorkspaceFixture.pgnGame]: tokens } },
        }),
    });
    await page.emulateMedia({ colorScheme: storage["mantine-color-scheme"] });
    await page.addInitScript((values) => {
        for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
    }, storage);
    await page.setViewportSize({ width: 1280, height: 1400 });
    await openLibraryFile(page);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(page).toHaveURL("/");
}

async function assertNotationNoOverflow(notation: Locator, view: "inline" | "table") {
    await expect(
        notation.getByRole("button", { name: MAIN_SAN, exact: true }),
        `${view} notation has mounted move rows`,
    ).toBeVisible();
    const box = await notation.evaluate((viewport) => {
        const edge = viewport.getBoundingClientRect().right;
        const overflowing = [...viewport.querySelectorAll("[data-index], table, button")].flatMap(
            (el) => {
                const rect = el.getBoundingClientRect();
                if (rect.right <= edge + 0.5) return [];
                return [
                    {
                        tag: el.tagName,
                        text: (el.textContent ?? "").trim().slice(0, 40),
                        overflowPx: Math.round(rect.right - edge),
                    },
                ];
            },
        );
        return {
            scrollWidth: viewport.scrollWidth,
            clientWidth: viewport.clientWidth,
            overflowing,
        };
    });
    expect(
        box.scrollWidth,
        `${view} notation viewport overflow ${JSON.stringify(box)}`,
    ).toBeLessThanOrEqual(box.clientWidth);
}

async function showTableView(page: Page, notation: Locator) {
    await toggleNotationViewOption(page, "Table view");
    await expect(
        notation.locator("td").filter({
            has: page.getByRole("button", { name: MAIN_SAN, exact: true }),
        }),
    ).toHaveCount(1);
    await waitForFontsSettled(page);
    await page.mouse.move(0, 0);
}

async function measureHierarchy(notation: Locator): Promise<HierarchyMetrics> {
    return notation.evaluate((viewport, names: HierarchyNames) => {
        const buttonByName = (name: string) => {
            const match = [...viewport.querySelectorAll("button")].find(
                (button) => button.textContent === name,
            );
            if (!match) throw new Error(`missing SAN button ${name}`);
            return match;
        };
        const textNode = (text: string) => {
            const match = [...viewport.querySelectorAll("*")].find(
                (el) => el.textContent === text && el.children.length === 0,
            );
            if (!match) throw new Error(`missing comment ${text}`);
            return match;
        };
        const closestClass = (el: Element, fragment: string) => {
            let node: Element | null = el;
            while (node) {
                if ([...node.classList].some((cls) => cls.includes(fragment))) {
                    return node as HTMLElement;
                }
                node = node.parentElement;
            }
            return null;
        };
        const resolveVar = (
            variable: string,
            property: "backgroundColor" | "color" | "borderLeftColor",
        ) => {
            const probe = document.createElement("span");
            probe.style.backgroundColor = `var(${variable})`;
            probe.style.color = `var(${variable})`;
            probe.style.borderLeftColor = `var(${variable})`;
            probe.style.position = "absolute";
            probe.style.visibility = "hidden";
            viewport.appendChild(probe);
            const value = getComputedStyle(probe)[property];
            probe.remove();
            return value;
        };
        const mainSan = buttonByName(names.mainSan);
        const variationSan = buttonByName(names.variationSan);
        const currentSan = buttonByName(names.currentVariationSan);
        const nagMain = buttonByName(names.nagMainSan);
        const nagVariation = buttonByName(names.nagVariationSan);
        const mainComment = textNode(names.mainComment);
        const variationComment = textNode(names.variationComment);
        const block = closestClass(variationSan, "sideLine");
        if (!block) throw new Error("variation SAN is not inside a variation block");
        if (closestClass(mainSan, "sideLine")) {
            throw new Error("main-line SAN is inside a variation block");
        }
        const card = viewport.closest(".mantine-Paper-root");
        if (!(card instanceof HTMLElement)) throw new Error("missing notation card");
        const currentWrapper = currentSan.closest("[data-notation-current='true']");
        if (!(currentWrapper instanceof HTMLElement)) {
            throw new Error("current variation move is not marked");
        }

        const chain: string[] = [];
        const filters: string[] = [];
        let node: HTMLElement | null = block;
        while (node) {
            const style = getComputedStyle(node);
            chain.push(style.opacity);
            filters.push(style.filter);
            if (node === viewport) break;
            node = node.parentElement;
        }
        if (node !== viewport) throw new Error("variation block is outside the notation viewport");

        const variationSanColor = getComputedStyle(variationSan).color;
        const blockBackground = getComputedStyle(block).backgroundColor;
        return {
            mainSanSize: parseFloat(getComputedStyle(mainSan).fontSize),
            lineStartSize: parseFloat(getComputedStyle(nagVariation).fontSize),
            lineStartWeight: parseFloat(getComputedStyle(nagVariation).fontWeight),
            variationSanSize: parseFloat(getComputedStyle(variationSan).fontSize),
            mainSanWeight: parseFloat(getComputedStyle(mainSan).fontWeight),
            variationSanWeight: parseFloat(getComputedStyle(variationSan).fontWeight),
            mainCommentSize: parseFloat(getComputedStyle(mainComment).fontSize),
            variationCommentSize: parseFloat(getComputedStyle(variationComment).fontSize),
            blockBackground,
            inset: resolveVar("--cf-surface-inset", "backgroundColor"),
            cardBackground: getComputedStyle(card).backgroundColor,
            // The block's guide line, drawn beside its rows.
            blockGuide: (() => {
                const guide = block
                    .closest("[data-index]")
                    ?.querySelector<HTMLElement>("[data-notation-guide]");
                return guide ? getComputedStyle(guide).backgroundColor : "";
            })(),
            primary: resolveVar("--cf-primary", "backgroundColor"),
            variationSanColor,
            variationCommentColor: getComputedStyle(variationComment).color,
            dimmed: resolveVar("--mantine-color-dimmed", "color"),
            mainSanColor: getComputedStyle(mainSan).color,
            nagVariationColor: getComputedStyle(nagVariation).color,
            nagMainColor: getComputedStyle(nagMain).color,
            opacities: chain,
            filters,
            currentCellBackground: getComputedStyle(currentSan).backgroundColor,
            otherCellBackground: getComputedStyle(variationSan).backgroundColor,
            scrollWidth: viewport.scrollWidth,
            clientWidth: viewport.clientWidth,
        };
    }, hierarchyNames);
}

function assertHierarchyStyles(metrics: HierarchyMetrics, view: "inline" | "table") {
    expect(metrics.variationSanSize, `${view} variation SAN font-size`).toBeLessThan(
        metrics.mainSanSize,
    );
    expect(metrics.variationSanWeight, `${view} variation SAN font-weight`).toBeLessThan(
        metrics.mainSanWeight,
    );
    // The first move of a side line (3...f5) is bolder than the moves after it, not larger.
    expect(metrics.lineStartSize, `${view} side line's first move font-size`).toBe(
        metrics.variationSanSize,
    );
    expect(metrics.lineStartWeight, `${view} side line's first move font-weight`).toBe(700);
    // Sheet row 72: 500, one step above the comments' 400, so side-line moves stay readable.
    expect(metrics.variationSanWeight, `${view} variation SAN font-weight value`).toBe(500);
    expect(metrics.variationCommentSize, `${view} variation comment font-size`).toBeLessThan(
        metrics.mainCommentSize,
    );
    expect(metrics.blockBackground, `${view} variation block background`).toBe(metrics.inset);
    expect(metrics.blockBackground, `${view} variation block differs from card`).not.toBe(
        metrics.cardBackground,
    );
    // The current move lies in this block, so its guide line is gold.
    expect(metrics.blockGuide, `${view} variation block guide line`).toBe(metrics.primary);
    // Sheet row 72: side-line moves keep the main line's text colour, so they stand apart from
    // the dimmed side-line comments around them.
    expect(metrics.variationSanColor, `${view} unannotated variation SAN`).toBe(
        metrics.mainSanColor,
    );
    expect(metrics.variationCommentColor, `${view} variation comment`).toBe(metrics.dimmed);
    expect(metrics.variationSanColor, `${view} variation SAN differs from its comments`).not.toBe(
        metrics.variationCommentColor,
    );
    expect(
        contrastRatio(metrics.variationSanColor, [metrics.blockBackground]),
        `${view} variation SAN contrast`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(metrics.nagVariationColor, `${view} NAG $2 variation SAN`).toBe(metrics.nagMainColor);
    expect(
        contrastRatio(metrics.nagMainColor, [metrics.cardBackground]),
        `${view} NAG $2 main-line SAN contrast`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(
        contrastRatio(metrics.nagVariationColor, [metrics.blockBackground]),
        `${view} NAG $2 variation SAN contrast`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(metrics.opacities, `${view} variation block opacity chain`).toEqual(
        metrics.opacities.map(() => "1"),
    );
    expect(metrics.filters, `${view} variation block filter chain`).toEqual(
        metrics.filters.map(() => "none"),
    );
    expect(metrics.currentCellBackground, `${view} current variation cell is solid gold`).toBe(
        metrics.primary,
    );
    expect(
        metrics.currentCellBackground,
        `${view} current variation cell differs from a non-current variation cell`,
    ).not.toBe(metrics.otherCellBackground);
    expect(metrics.scrollWidth, `${view} notation viewport overflow`).toBeLessThanOrEqual(
        metrics.clientWidth,
    );
}

function notationCard(page: Page) {
    return page.locator("#bottomRight .mantine-Paper-root").filter({
        has: page.getByRole("button", { name: MAIN_SAN, exact: true }),
    });
}

/**
 * Where each text line of the moves and comments starts, measured from its row's edge, and what it starts
 * with, with the rows set to many widths so that lines break at different places.
 */
async function lineStarts(notation: Locator) {
    return notation.locator("[data-notation-rows]").evaluate((list: HTMLElement) => {
        const starts: number[] = [];
        const kinds = new Set<string>();
        for (let width = 200; width <= 600; width += 10) {
            list.style.width = `${width}px`;
            for (const row of list.querySelectorAll("[data-notation-text]")) {
                const edge =
                    row.getBoundingClientRect().left +
                    parseFloat(getComputedStyle(row).paddingLeft);
                const pieces: { rect: DOMRect; kind: string }[] = [];
                const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
                while (texts.nextNode()) {
                    const text = texts.currentNode;
                    const range = document.createRange();
                    range.selectNodeContents(text);
                    const kind = text.parentElement!.closest("[data-notation-line-summary]")
                        ? "summary"
                        : text.parentElement!.closest("button")
                          ? "move"
                          : /^\d+\./.test(text.textContent!)
                            ? "number"
                            : "comment";
                    for (const rect of range.getClientRects())
                        if (rect.width > 0) pieces.push({ rect, kind });
                }
                pieces.sort((a, b) => a.rect.bottom - b.rect.bottom);
                const lines: (typeof pieces)[] = [];
                for (const piece of pieces) {
                    const line = lines.at(-1);
                    if (line && piece.rect.bottom - line.at(-1)!.rect.bottom < 10) line.push(piece);
                    else lines.push([piece]);
                }
                for (const line of lines) {
                    const first = line.reduce((a, b) => (b.rect.left < a.rect.left ? b : a));
                    starts.push(first.rect.left - edge);
                    kinds.add(first.kind);
                }
            }
        }
        list.style.width = "100%";
        return { starts, kinds: [...kinds].sort() };
    });
}

/**
 * The space between each run-on move's text and the edges of its box, where the current move's fill
 * shows. A move without a number in front of it once lost its right side (Felix, 2026-12-21).
 */
async function moveTextInsets(notation: Locator) {
    return notation.locator("[data-notation-rows]").evaluate((list: HTMLElement) =>
        [...list.querySelectorAll("[data-notation-text] button")].map((move) => {
            const box = move.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(move);
            const text = range.getBoundingClientRect();
            return {
                move: move.textContent!.trim(),
                left: text.left - box.left,
                right: box.right - text.right,
            };
        }),
    );
}

for (const colorScheme of ["light", "dark"] as const) {
    test(`notation-hierarchy: inline and table in ${colorScheme}`, async ({
        page,
        mockScenario,
        capture,
    }) => {
        const notation = await openHierarchyGame(page, mockScenario, colorScheme);
        const inline = await measureHierarchy(notation);
        assertHierarchyStyles(inline, "inline");
        const insets = await moveTextInsets(notation);
        // Black's Nc6 and a6 carry no number; the side line's moves do.
        expect(insets.map(({ move }) => move)).toEqual(
            expect.arrayContaining(["Nc6", "a6", "f5?", "fxe4"]),
        );
        for (const { move, left, right } of insets)
            expect(Math.abs(left - right), `${move} fill is even: ${left} | ${right}`).toBeLessThan(
                0.5,
            );
        await capture(`notation-hierarchy-inline-${colorScheme}`);
        await expect
            .soft(notationCard(page))
            .toHaveScreenshot(`notation-hierarchy-inline-${colorScheme}.png`, {
                animations: "disabled",
                stylePath: scrollbarFreeScreenshot,
            });

        await showTableView(page, notation);
        const table = await measureHierarchy(notation);
        assertHierarchyStyles(table, "table");
        await capture(`notation-hierarchy-table-${colorScheme}`);
        await expect
            .soft(notationCard(page))
            .toHaveScreenshot(`notation-hierarchy-table-${colorScheme}.png`, {
                animations: "disabled",
                stylePath: scrollbarFreeScreenshot,
            });
    });
}

// An annotated preparation file (sheet row 76): long comments, side lines at several branches and
// side lines inside them. Open, every line is found by its first move; folded, the notation is a
// table of contents.
const note = (value: string): Token => ({ type: "Comment", value });
const sans = (moves: string): Token[] => moves.split(" ").map((value) => ({ type: "San", value }));
const sideLine = (...tokens: Token[]): Token[] => [
    { type: "ParenOpen" },
    ...tokens,
    { type: "ParenClose" },
];
const preparationTokens: Token[] = [
    { type: "Header", value: { tag: "White", value: "Weiss" } },
    { type: "Header", value: { tag: "Black", value: "Schwarz" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    ...sans("e4"),
    note("Ten of twelve games. In the recent ones this is the clear priority."),
    ...sideLine(
        ...sans("d4"),
        note("One game of twelve."),
        ...sans("Nf6 Nf3"),
        note("The shared moves end here. No further preparation in this branch."),
    ),
    ...sideLine(...sans("Nf3"), note("One game of twelve, with no further moves to learn.")),
    ...sans("c6"),
    note("Two games in this position, one with 2.c4 and one with 2.d4."),
    ...sans("c4"),
    note("One of two. From here to the end there is exactly one game."),
    ...sideLine(
        ...sans("d4"),
        note("One of two. The next set-up depended on another pawn move."),
        ...sans("d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6 h4"),
        note("The last move seen in a game. Keep h7 free for the bishop."),
        ...sans("h6"),
        note("From here it is your own repertoire, which prepares ...Bh7."),
        ...sans("Nf3 Nd7 h5"),
        ...sideLine(
            ...sans("Bd3 Bxd3 Qxd3 e6 Bf4 Qa5+ c3 Ngf6 O-O Be7"),
            note("The pawn still stands on h4 and both kings are on the short side."),
        ),
        ...sideLine(
            ...sans("Bc4"),
            note("A line to check, not one from a game."),
            ...sans("Ngf6 Qe2 e6"),
        ),
        ...sans("Bh7 Bd3 Bxd3 Qxd3"),
        note("One attacker less after the exchange of bishops."),
        ...sans("e6"),
    ),
    ...sans("d5 exd5 cxd5 cxd5"),
    { type: "Outcome", value: "*" },
];

for (const colorScheme of ["light", "dark"] as const) {
    test(`notation-hierarchy: an annotated file open and folded in ${colorScheme}`, async ({
        page,
        mockScenario,
        capture,
    }) => {
        await openTallGame(page, mockScenario, preparationTokens, {
            "mantine-color-scheme": colorScheme,
            letters: JSON.stringify("letters"),
        });
        const notation = page.locator("#bottomRight");
        const current = notation.locator('[data-notation-current="true"] button');
        // 8.Bd3, the first move of a side line inside the side line 2.d4.
        await notation.getByRole("button", { name: "Bd3", exact: true }).first().click();
        await expect(current).toHaveText("Bd3");
        const path = notation.getByRole("navigation", { name: "The lines on the way here" });
        await expect(path).toHaveText("Main line›2. d4›8. Bd3");
        await waitForFontsSettled(page);
        await page.mouse.move(0, 0);

        // A line of text is as high with a move in it as without one.
        const lineCounts = await notation.locator("[data-notation-line]").evaluateAll((rows) =>
            rows.map((row) => {
                const style = getComputedStyle(row);
                const inner =
                    row.getBoundingClientRect().height -
                    parseFloat(style.paddingTop) -
                    parseFloat(style.paddingBottom);
                return inner / parseFloat(style.lineHeight);
            }),
        );
        for (const lines of lineCounts)
            expect(Math.abs(lines - Math.round(lines))).toBeLessThan(0.1);
        // Every line of a row's text starts at the row's edge, whatever it starts with.
        const { starts, kinds } = await lineStarts(notation);
        expect(kinds).toEqual(["comment", "move", "number"]);
        for (const start of starts) expect(Math.abs(start)).toBeLessThan(1);
        // Each level is set in by one column, narrower in a narrow panel, with its toggle centred on
        // its guide line.
        for (const [width, column] of [
            ["100%", 24],
            ["300px", 20],
        ] as const) {
            const levels = await notation
                .locator("[data-notation-rows]")
                .evaluate((list: HTMLElement, width) => {
                    list.style.width = width;
                    const rows = [...list.querySelectorAll('[data-notation-line="open"]')];
                    const measured = rows.map((row) => {
                        const left = row.getBoundingClientRect().left;
                        const centre = (element: Element) => {
                            const box = element.getBoundingClientRect();
                            return box.left + box.width / 2 - left;
                        };
                        const guides = row.parentElement!.querySelectorAll("[data-notation-guide]");
                        return {
                            depth: guides.length,
                            text: parseFloat(getComputedStyle(row).paddingLeft),
                            guide: centre([...guides].at(-1)!),
                            toggle: centre(row.querySelector("button[aria-expanded]")!),
                        };
                    });
                    list.style.width = "100%";
                    return measured;
                }, width);
            expect(new Set(levels.map(({ depth }) => depth))).toEqual(new Set([1, 2]));
            for (const { depth, text, guide, toggle } of levels) {
                expect(text).toBeCloseTo(depth * column + 10, 0);
                expect(guide).toBeCloseTo((depth - 1) * column + 9, 0);
                expect(toggle).toBeCloseTo(guide, 0);
            }
        }
        // A level from the fifth on takes half a column (GameNotation.test.tsx): in a narrow panel
        // its toggle still clears the guide line before it and the text after it.
        const deep = await notation
            .locator('[data-index]:has([data-notation-guide="1"]):has([data-notation-line="open"])')
            .first()
            .evaluate((row: HTMLElement) => {
                const list = row.closest<HTMLElement>("[data-notation-rows]")!;
                const text = row.querySelector<HTMLElement>("[data-notation-line]")!;
                const toggle = row.querySelector<HTMLElement>("button[aria-expanded]")!;
                const before = row.querySelector<HTMLElement>('[data-notation-guide="0"]')!;
                const restore = [list, text, toggle, before].map((element) => {
                    const style = element.getAttribute("style") ?? "";
                    return () => element.setAttribute("style", style);
                });
                list.style.width = "300px";
                before.style.setProperty("--notation-guide-column", "4");
                toggle.style.setProperty("--notation-guide-column", "4.5");
                text.style.setProperty("--notation-columns", "5");
                const box = toggle.getBoundingClientRect();
                const gaps = {
                    guide: box.left - before.getBoundingClientRect().right,
                    text:
                        text.getBoundingClientRect().left +
                        parseFloat(getComputedStyle(text).paddingLeft) -
                        box.right,
                };
                restore.forEach((undo) => undo());
                return gaps;
            });
        expect(deep.guide).toBeGreaterThanOrEqual(0);
        expect(deep.text).toBeGreaterThanOrEqual(0);
        // The quiet guide lines of the other side lines show on the rows' surface.
        const quiet = await notation
            .locator("[data-notation-guide]:not([data-guide-current])")
            .first()
            .evaluate((guide) => {
                const row = guide.parentElement!.querySelector("[data-notation-line]")!;
                return {
                    guide: getComputedStyle(guide).backgroundColor,
                    surface: getComputedStyle(row).backgroundColor,
                };
            });
        expect(contrastRatio(quiet.guide, [quiet.surface])).toBeGreaterThanOrEqual(1.7);
        // The current move's fill keeps clear of its number.
        const numberGap = await current.evaluate(
            (cell) =>
                cell.getBoundingClientRect().left -
                cell.previousElementSibling!.getBoundingClientRect().right,
        );
        expect(numberGap).toBeCloseTo(2, 0);
        // The guide lines are painted over the rows' surface, gold around the current move.
        const guides = await notation
            .locator("[data-index]")
            .filter({ has: page.locator('[data-notation-current="true"]') })
            .locator("[data-notation-guide]")
            .evaluateAll((elements) =>
                elements.map((element) => {
                    const box = element.getBoundingClientRect();
                    // A guide takes no pointer; hit-testing sees it while it does.
                    (element as HTMLElement).style.pointerEvents = "auto";
                    const top = document.elementFromPoint(box.x + 1, box.bottom - 2);
                    (element as HTMLElement).style.pointerEvents = "";
                    return {
                        onTop: top === element,
                        gold: element.matches("[data-guide-current]"),
                    };
                }),
            );
        expect(guides).toEqual([
            { onTop: true, gold: true },
            { onTop: true, gold: true },
        ]);
        const colors = await current.evaluate((cell) => ({
            text: getComputedStyle(cell).color,
            fill: getComputedStyle(cell).backgroundColor,
        }));
        expect(contrastRatio(colors.text, [colors.fill])).toBeGreaterThanOrEqual(4.5);

        await capture(`notation-annotated-open-${colorScheme}`);
        await expect.soft(notation).toHaveScreenshot(`notation-annotated-open-${colorScheme}.png`, {
            animations: "disabled",
            stylePath: scrollbarFreeScreenshot,
        });

        await notation.getByRole("button", { name: "Collapse all lines", exact: true }).click();
        await expect(notation.locator('[data-notation-line="folded"]')).toHaveCount(3);
        await expect(notation.locator('[data-notation-line="open"]')).toHaveCount(0);
        await expect(
            notation.getByRole("button", { name: "Expand all lines", exact: true }),
        ).toBeVisible();
        await page.mouse.move(0, 0);
        // A folded line's size starts at the edge too where it wraps.
        const folded = await lineStarts(notation);
        expect(folded.kinds).toContain("summary");
        for (const start of folded.starts) expect(Math.abs(start)).toBeLessThan(1);
        // The toggle of the folded line that holds the current move is gold; its siblings are not.
        const toggles = await notation
            .locator('[data-notation-line="folded"]')
            .evaluateAll((rows) =>
                rows.map((row) => {
                    const toggle = row.querySelector("button[aria-expanded]")!;
                    const probe = document.createElement("span");
                    probe.style.color = "var(--cf-primary)";
                    row.append(probe);
                    const gold = getComputedStyle(probe).color;
                    probe.remove();
                    return getComputedStyle(toggle).color === gold;
                }),
            );
        expect(toggles).toEqual([false, false, true]);
        await capture(`notation-annotated-folded-${colorScheme}`);
        await expect
            .soft(notation)
            .toHaveScreenshot(`notation-annotated-folded-${colorScheme}.png`, {
                animations: "disabled",
                stylePath: scrollbarFreeScreenshot,
            });

        // The path leads back to the main line; the folded lines stay folded.
        await path.getByRole("button", { name: "Main line", exact: true }).click();
        await expect(current).toHaveText("c4");
        await expect(path).toHaveText("Main line");
        // Stepping between the main line and a side line never moves the list under the pointer.
        const listTop = () =>
            notation
                .locator(".mantine-ScrollArea-viewport:has([data-index])")
                .evaluate((element) => element.getBoundingClientRect().top);
        const onMainLine = await listTop();
        await notation.getByRole("button", { name: "Nf3", exact: true }).last().click();
        await expect(path).toContainText("›");
        expect(await listTop()).toBe(onMainLine);
        await path.getByRole("button", { name: "Main line", exact: true }).click();
        await expect(notation.locator('[data-notation-line="folded"]')).toHaveCount(2);
    });
}

// The table view with a comment after either side's move, a diagram and side lines whose first moves
// are the tallest piece symbols.
const tableEdgeTokens: Token[] = [
    { type: "Header", value: { tag: "Result", value: "1-0" } },
    note("A comment before the first move."),
    ...sans("e4"),
    note("A comment after White's move, long enough to run on to a second line in this panel."),
    ...sans("e5"),
    note("A comment after Black's move."),
    ...sans("Nf3"),
    note("[#] The knight attacks e5."),
    ...sideLine(
        ...sans("Qh5"),
        note("The queen comes out early, and this comment runs on to a second line as well."),
        ...sans("Nc6 Bc4 g6 Qf3"),
        ...sideLine(...sans("Qd1"), note("[#] She goes home."), ...sans("Bg7 Nf3 d6")),
        ...sans("Nf6"),
    ),
    ...sideLine(...sans("Ke2 Ke7 Ke1 Ke8")),
    ...sans("Nc6 Bb5"),
    { type: "Outcome", value: "1-0" },
];

for (const colorScheme of ["light", "dark"] as const) {
    test(`notation-hierarchy: the table view has one text edge in ${colorScheme}`, async ({
        page,
        mockScenario,
        capture,
    }) => {
        await openTallGame(page, mockScenario, tableEdgeTokens, {
            "mantine-color-scheme": colorScheme,
            "table-view": JSON.stringify(true),
        });
        const notation = page.locator("#bottomRight");
        await expect(notation.locator("[data-notation-diagram]")).toHaveCount(2);
        await expect(notation.locator("[data-notation-line]")).toHaveCount(3);
        await waitForFontsSettled(page);
        await page.mouse.move(0, 0);

        for (const width of ["100%", "300px", "230px"]) {
            const measured = await notation
                .locator("[data-notation-rows]")
                .evaluate(async (list: HTMLElement, width) => {
                    list.style.width = width;
                    // The small board takes its new size from a ResizeObserver.
                    for (let frame = 0; frame < 3; frame++)
                        await new Promise((resolve) => requestAnimationFrame(resolve));
                    const origin = list.getBoundingClientRect().left;
                    const left = (element: Element) =>
                        element.getBoundingClientRect().left - origin;
                    const textLeft = (element: Element) => {
                        const range = document.createRange();
                        range.selectNodeContents(element);
                        return range.getBoundingClientRect().left - origin;
                    };
                    const centre = (element: Element) =>
                        left(element) + element.getBoundingClientRect().width / 2;
                    const all = (selector: string) => [...list.querySelectorAll(selector)];
                    const board = list.querySelector("[data-mini-board]")!;
                    const whiteCells = all("td:nth-child(2)");
                    const result = {
                        edges: {
                            moves: whiteCells
                                .map((cell) => cell.querySelector("button"))
                                .filter((button) => button !== null)
                                .map((button) => textLeft(button)),
                            dots: whiteCells
                                .filter((cell) => cell.textContent === "...")
                                .map((cell) => textLeft(cell.firstElementChild!)),
                            comments: all("[data-notation-comment-row] span").map(textLeft),
                            diagram: [left(board)],
                            result: all("[data-notation-game-end] p").map(textLeft),
                            diagramComment: [
                                textLeft(list.querySelector("[data-notation-diagram] span")!),
                            ],
                            firstLevel: all(
                                '[data-index]:not(:has([data-notation-guide="1"])) > [data-notation-line]',
                            ).map(
                                (row) => left(row) + parseFloat(getComputedStyle(row).paddingLeft),
                            ),
                        },
                        // The second level, a diagram in it included, stands one column further in.
                        secondLevel: all(
                            '[data-index]:has([data-notation-guide="1"]) > [data-notation-text]',
                        )
                            .map((row) => left(row) + parseFloat(getComputedStyle(row).paddingLeft))
                            .concat(left(all("[data-notation-diagram] [data-mini-board]").at(-1)!)),
                        guides: all('[data-notation-guide="0"]').map(centre),
                        numbers: all("td:nth-child(1)").map(centre),
                        toggles: all(
                            '[data-index]:not(:has([data-notation-guide="1"])) button[aria-expanded]',
                        ).map(centre),
                        board: {
                            width: board.getBoundingClientRect().width,
                            height: board.querySelector("cg-board")!.getBoundingClientRect().height,
                            right: board.getBoundingClientRect().right - origin,
                        },
                        listWidth: list.getBoundingClientRect().width,
                    };
                    list.style.width = "100%";
                    return result;
                }, width);
            for (const [kind, edges] of Object.entries(measured.edges)) {
                // In a narrow panel the text grows longer and the result leaves the rendered rows.
                if (kind !== "result" || width === "100%")
                    expect(edges.length, `${kind} at ${width}`).toBeGreaterThan(0);
                for (const edge of edges)
                    expect(Math.abs(edge - 42), `${kind} at ${width}: ${edge}`).toBeLessThan(1);
            }
            const indent = width === "100%" ? 24 : 20;
            expect(measured.secondLevel.length).toBeGreaterThan(1);
            for (const edge of measured.secondLevel)
                expect(Math.abs(edge - 42 - indent), `second level at ${width}`).toBeLessThan(1);
            // The first level's fold arrows share the column of the move numbers, up to 3px off its
            // centre in a narrow panel, and its guide lines stand under the arrows.
            for (const toggle of measured.toggles)
                expect(Math.abs(toggle - measured.numbers[0])).toBeLessThan(4);
            for (const guide of measured.guides)
                expect(Math.abs(guide - measured.toggles[0])).toBeLessThan(1);
            expect(measured.board.right).toBeLessThanOrEqual(measured.listWidth);
            expect(measured.board.height).toBeCloseTo(measured.board.width, 0);
            if (width !== "230px") expect(measured.board.width).toBe(200);
        }

        // A comment belongs to the move above it: closer to that move than to the next one.
        const gaps = await notation.locator("[data-notation-comment-row]").evaluateAll((rows) =>
            rows.map((row) => {
                const text = row.querySelector("span")!.getBoundingClientRect();
                const box = row.getBoundingClientRect();
                return {
                    first: row.parentElement!.dataset.index === "0",
                    above: text.top - box.top,
                    below: box.bottom - text.bottom,
                };
            }),
        );
        expect(gaps.filter(({ first }) => first)).toHaveLength(1);
        for (const { first, above, below } of gaps) {
            // The comment before the first move opens the list and has no move above it.
            if (first) expect(Math.abs(above - below)).toBeLessThan(2);
            else expect(above).toBeLessThan(below);
        }

        // A piece symbol may be taller than its text line, so nothing between the symbol and its row
        // cuts it off above or below.
        const cut = await notation
            .locator("[data-notation-text] button:not([aria-expanded])")
            .evaluateAll(
                (buttons) =>
                    buttons.flatMap((button) =>
                        [button, ...button.querySelectorAll("*")].filter(
                            (element) =>
                                !(element instanceof SVGElement) &&
                                getComputedStyle(element).overflowY !== "visible",
                        ),
                    ).length,
            );
        expect(cut).toBe(0);

        // A move in the table is still cut at the edge of its cell.
        const sideways = await notation
            .locator("td button > span:first-child")
            .evaluateAll((texts) => texts.map((text) => getComputedStyle(text).overflowX));
        expect(new Set(sideways)).toEqual(new Set(["clip"]));

        // Rows are placed on whole pixels while their text is not, which can leave a gap below a row.
        // Every row of a side line paints its surface 1px over it, and its guide line too unless it
        // ends there.
        const reach = await notation.locator("[data-notation-rows]").evaluate((list) =>
            [...list.querySelectorAll("[data-index]:has([data-notation-guide])")].map((row) => {
                const surface = row.querySelector("[data-notation-text], [data-notation-diagram]")!;
                const guide = row.querySelector('[data-notation-guide="0"]')!;
                return {
                    ends: guide.hasAttribute("data-guide-end"),
                    shadow: getComputedStyle(surface).boxShadow,
                    fill: getComputedStyle(surface).backgroundColor,
                    guide:
                        guide.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom,
                };
            }),
        );
        expect(reach.some(({ ends }) => !ends)).toBe(true);
        for (const { ends, shadow, fill, guide } of reach) {
            expect(shadow).toBe(`${fill} 0px 1px 0px 0px`);
            if (ends) expect(guide).toBeLessThan(0);
            else expect(guide).toBeCloseTo(1, 1);
        }

        await capture(`notation-table-edge-${colorScheme}`);
        await expect.soft(notation).toHaveScreenshot(`notation-table-edge-${colorScheme}.png`, {
            animations: "disabled",
            stylePath: scrollbarFreeScreenshot,
        });
    });
}

test("notation-hierarchy: overflow-only in both views", async ({ page, mockScenario }) => {
    const notation = await openHierarchyGame(page, mockScenario);
    await assertNotationNoOverflow(notation, "inline");
    await showTableView(page, notation);
    await assertNotationNoOverflow(notation, "table");
});

async function assertStackedBoardGeometry(page: Page, label: string) {
    await expect(page.locator('[data-board-layout="stacked"]')).toHaveCount(1);
    await waitForFontsSettled(page);
    const geometry = await page.evaluate(() => {
        const target = document.getElementById("left")!;
        const host = target.parentElement!;
        const hostStyle = getComputedStyle(host);
        const stack = host.parentElement!;
        const stackStyle = getComputedStyle(stack);
        // The board's card; the pane wraps it together with the slot below the board.
        const card = target.querySelector(".mantine-Paper-root")!;
        const tile = target.getBoundingClientRect();
        const cardBox = card.getBoundingClientRect();
        const style = getComputedStyle(card);
        const square = target.querySelector(".cg-wrap")!.getBoundingClientRect();
        const rootStyle = getComputedStyle(document.documentElement);
        const content = [...target.querySelectorAll("[data-board-surface], [data-board-bar]")].map(
            (element) => element.getBoundingClientRect(),
        );
        const contentHeight =
            Math.max(...content.map((box) => box.bottom)) -
            Math.min(...content.map((box) => box.top));
        const tileInnerHeight =
            cardBox.height -
            parseFloat(style.borderTopWidth) -
            parseFloat(style.borderBottomWidth) -
            parseFloat(style.paddingTop) -
            parseFloat(style.paddingBottom);
        return {
            tileWidth: tile.width,
            availableWidth:
                stack.clientWidth -
                parseFloat(stackStyle.paddingLeft) -
                parseFloat(stackStyle.paddingRight) -
                parseFloat(hostStyle.marginLeft) -
                parseFloat(hostStyle.marginRight),
            tileInnerWidth: card.clientWidth,
            tileInnerHeight,
            contentHeight,
            emptySpace: Math.max(0, tileInnerHeight - contentHeight),
            rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
            squareWidth: square.width,
            squareHeight: square.height,
            // The board row's right padding, the layout reserve once kept for a focus ring.
            focusRingReserve: parseFloat(
                getComputedStyle(target.querySelector("[data-board-surface]")!).paddingRight,
            ),
            focusRingExtent:
                parseFloat(rootStyle.getPropertyValue("--cf-focus-ring-width")) +
                parseFloat(rootStyle.getPropertyValue("--cf-focus-ring-offset")),
            paintedSquareWidth: target.querySelector("cg-board")!.getBoundingClientRect().width,
            scrollWidth: document.documentElement.scrollWidth,
            viewport: innerWidth,
        };
    });
    console.log(`${label} geometry ${JSON.stringify(geometry)}`);
    expect(Math.abs(geometry.tileWidth - geometry.availableWidth)).toBeLessThanOrEqual(1);
    // The fill floors give up exactly the ring's reach, never an arbitrary reserve.
    expect(geometry.focusRingExtent).toBeGreaterThan(0);
    expect(geometry.focusRingReserve).toBe(geometry.focusRingExtent);
    expect(geometry.squareWidth).toBeGreaterThanOrEqual(
        geometry.tileWidth * 0.9 - geometry.focusRingReserve,
    );
    expect(geometry.paintedSquareWidth).toBeGreaterThanOrEqual(
        geometry.tileInnerWidth * 0.9 - geometry.focusRingReserve,
    );
    expect(Math.abs(geometry.squareWidth - geometry.squareHeight)).toBeLessThanOrEqual(1);
    expect(geometry.contentHeight).toBeLessThanOrEqual(geometry.tileInnerHeight + 1);
    expect(geometry.emptySpace).toBeLessThanOrEqual(geometry.rootFont);
    expect(geometry.scrollWidth).toBe(geometry.viewport);
}

test("notation-hierarchy: overflow-only stacked board fits content at 100%", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 560, height: 800 });
    await page.addInitScript(() => localStorage.setItem("font-size", "100"));
    await mockHierarchyGame(page, mockScenario);
    await openLibraryFile(page);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(page).toHaveURL("/");
    await expect(page.locator("html")).toHaveCSS("font-size", "16px");
    await assertStackedBoardGeometry(page, "560x800/100%");
});

test("notation-hierarchy: overflow-only stacked annotation stays over its square", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
            lex_pgn: {
                pgnTokens: {
                    [filesWorkspaceFixture.pgnGame]: [
                        { type: "Header", value: { tag: "Result", value: "*" } },
                        { type: "San", value: "a3" },
                        { type: "Nag", value: "$1" },
                        { type: "Outcome", value: "*" },
                    ],
                },
            },
        }),
    });
    await openLibraryFile(page);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(page).toHaveURL("/");
    await expect(page.locator('[data-board-layout="stacked"]')).toHaveCount(1);
    await expect(page.locator("html")).toHaveCSS("font-size", "32px");
    await wheelBoardStackTo(page, page.locator("#bottomRight"));
    await page.locator("#bottomRight").getByRole("button", { name: "a3!", exact: true }).click();
    await wheelBoardStackTo(page, page.locator("#left"));
    const hint = page.locator("#left [data-board-annotation-hint]");
    // A visible hint also proves that this tab has comments enabled.
    await expect(hint).toBeVisible();
    await waitForFontsSettled(page);
    const expectHintOverA3 = async (state: string) => {
        const geometry = await hint.evaluate((element) => {
            const hint = element.getBoundingClientRect();
            const board = document.querySelector("#left cg-board")!.getBoundingClientRect();
            // The hint's square is a percentage of the overlay, which must match the painted board.
            const layer = element.closest("[data-board-overlay]")!.getBoundingClientRect();
            // White orientation, a3 is file 0 and row 5 from the top of the painted board.
            const square = {
                left: board.left,
                right: board.left + board.width / 8,
                top: board.top + (5 * board.height) / 8,
                bottom: board.top + (6 * board.height) / 8,
            };
            return {
                hint: { x: hint.x, y: hint.y, width: hint.width, height: hint.height },
                center: { x: hint.x + hint.width / 2, y: hint.y + hint.height / 2 },
                square,
                layer: {
                    left: layer.left,
                    top: layer.top,
                    width: layer.width,
                    height: layer.height,
                },
                board: {
                    left: board.left,
                    top: board.top,
                    width: board.width,
                    height: board.height,
                },
            };
        });
        console.log(`320x720/200% a3! annotation ${state} ${JSON.stringify(geometry)}`);
        expect(geometry.center.x).toBeGreaterThanOrEqual(geometry.square.left);
        expect(geometry.center.x).toBeLessThanOrEqual(geometry.square.right);
        expect(geometry.center.y).toBeGreaterThanOrEqual(geometry.square.top);
        expect(geometry.center.y).toBeLessThanOrEqual(geometry.square.bottom);
        expect(Math.abs(geometry.layer.left - geometry.board.left)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(geometry.layer.width - geometry.board.width)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(geometry.layer.top - geometry.board.top)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(geometry.layer.height - geometry.board.height)).toBeLessThanOrEqual(0.5);
    };
    await expectHintOverA3("eval open");
    // Collapsed, the 8px stacked eval column widens to the 1rem (32px here) reopen button, which
    // the board would otherwise clip; the hint must stay on its square as the board shifts.
    await page
        .locator("#left")
        .getByRole("group", { name: /^Chessboard, / })
        .first()
        .focus();
    await page.keyboard.press("z");
    const showEvaluation = page.getByRole("button", { name: "Show evaluation", exact: true });
    await expect(showEvaluation).toBeVisible();
    // Chessground resizes cg-container only from its wrap ResizeObserver.
    await waitForBoardSizeSettled(page);
    await assertNothingClipped(showEvaluation, { mode: "reachable" });
    await expectHintOverA3("eval collapsed");
});

test("notation-hierarchy: annotation badges on edge squares stay inside the board", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
            lex_pgn: {
                pgnTokens: {
                    [filesWorkspaceFixture.pgnGame]: [
                        { type: "Header", value: { tag: "Result", value: "*" } },
                        { type: "San", value: "h4" },
                        { type: "Nag", value: "$1" },
                        { type: "San", value: "Nh6" },
                        { type: "San", value: "a3" },
                        { type: "Nag", value: "$3" },
                        { type: "San", value: "Ng8" },
                        { type: "Nag", value: "$2" },
                        { type: "San", value: "Ra2" },
                        { type: "San", value: "Nh6" },
                        { type: "San", value: "Ra1" },
                        { type: "Nag", value: "$1" },
                        { type: "Outcome", value: "*" },
                    ],
                },
            },
        }),
    });
    await openLibraryFile(page);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(page).toHaveURL("/");
    const notation = page.locator("#bottomRight");
    const hint = page.locator("#left [data-board-annotation-hint]");
    await waitForFontsSettled(page);
    // `column` and `row` count painted squares from the board's top-left corner.
    const expectHint = async (san: string, column: number, row: number) => {
        await notation.getByRole("button", { name: san, exact: true }).click();
        await expect(hint).toBeVisible();
        const geometry = await hint.evaluate((element) => {
            const rect = (r: DOMRect) => ({
                left: r.left,
                right: r.right,
                top: r.top,
                bottom: r.bottom,
            });
            return {
                hint: rect(element.getBoundingClientRect()),
                board: rect(document.querySelector("#left cg-board")!.getBoundingClientRect()),
                // The hint's percentages resolve against this overlay.
                overlay: rect(element.closest("[data-board-overlay]")!.getBoundingClientRect()),
                // The overlay spans the board, so it must let moves and arrows through.
                boardTakesPointer: (() => {
                    const board = document.querySelector("#left cg-board")!.getBoundingClientRect();
                    const hit = document.elementFromPoint(
                        board.left + board.width / 2,
                        board.top + board.height / 2,
                    );
                    return Boolean(hit?.closest("cg-board"));
                })(),
            };
        });
        console.log(`${san} annotation ${JSON.stringify(geometry)}`);
        expect(geometry.boardTakesPointer).toBe(true);
        for (const side of ["left", "right", "top", "bottom"] as const) {
            expect(Math.abs(geometry.overlay[side] - geometry.board[side])).toBeLessThanOrEqual(
                0.5,
            );
            const inward = side === "left" || side === "top" ? 1 : -1;
            expect((geometry.hint[side] - geometry.board[side]) * inward).toBeGreaterThanOrEqual(
                -0.5,
            );
        }
        // Exact placement: the badge straddles the square's top-right corner (left edge at 67.5%,
        // top edge 18% above the square) and moves inward only on the right file and top rank.
        const square = (geometry.board.right - geometry.board.left) / 8;
        const expectedLeft =
            geometry.board.left + (column + (column === 7 ? 0.55 : 0.675)) * square;
        const expectedTop = geometry.board.top + (row + (row === 0 ? 0 : -0.18)) * square;
        expect(Math.abs(geometry.hint.left - expectedLeft)).toBeLessThanOrEqual(1);
        expect(Math.abs(geometry.hint.top - expectedTop)).toBeLessThanOrEqual(1);
        expect(
            Math.abs(geometry.hint.right - geometry.hint.left - 0.45 * square),
        ).toBeLessThanOrEqual(1);
    };
    // White at the bottom: h4 is on the right edge, Ng8 on the top edge.
    await expectHint("h4!", 7, 4);
    await expectHint("♘g8?", 6, 0);
    // Flipped, the a-file is the right edge and the eighth rank the bottom.
    await page.getByRole("button", { name: /^Flip Board/ }).click();
    await expectHint("a3!!", 7, 2);
    await expectHint("♘g8?", 1, 7);
    // a1 is the flipped top-right corner, where both edges apply.
    await expectHint("♖a1!", 7, 0);
});

for (const colorScheme of ["light", "dark"] as const) {
    test(`notation-hierarchy: mark glyphs read on their fills in ${colorScheme}`, async ({
        page,
        mockScenario,
    }) => {
        // f-20261124-01: a white glyph on a light hue fell to 1.43:1. Each move carries one mark;
        // N has no hue, so its badge takes the gray fill.
        const marks = [
            ["e4", "$3", "e4!!", "Brilliant"],
            ["e5", "$1", "e5!", "Good"],
            ["Nf3", "$5", "♘f3!?", "Interesting"],
            ["Nc6", "$6", "♘c6?!", "Dubious"],
            ["Bb5", "$2", "♗b5?", "Mistake"],
            ["a6", "$4", "a6??", "Blunder"],
            ["Ba4", "$146", "♗a4N", null],
        ] as const;
        await page.emulateMedia({ colorScheme });
        await page.addInitScript(
            (scheme) => localStorage.setItem("mantine-color-scheme", scheme),
            colorScheme,
        );
        await mockScenario({
            commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
                ...pgnFileCommands,
                lex_pgn: {
                    pgnTokens: {
                        [filesWorkspaceFixture.pgnGame]: [
                            { type: "Header", value: { tag: "Result", value: "*" } },
                            ...marks.flatMap(([san, nag]) => [
                                { type: "San" as const, value: san },
                                { type: "Nag" as const, value: nag },
                            ]),
                            { type: "Outcome", value: "*" },
                        ],
                    },
                },
            }),
        });
        await openLibraryFile(page);
        await page.getByRole("button", { name: "Open game", exact: true }).click();
        await expect(page).toHaveURL("/");
        await page.getByRole("tab", { name: "Annotate", exact: true }).click();
        const notation = page.locator("#bottomRight");
        const hint = page.locator("#left [data-board-annotation-hint]");
        const below: string[] = [];
        for (const [, nag, label, buttonName] of marks) {
            await notation.getByRole("button", { name: label, exact: true }).click();
            await expect(hint).toBeVisible();
            const badge = await hint.evaluate((element) => ({
                fill: getComputedStyle(element).backgroundColor,
                glyph: getComputedStyle(element.querySelector("g path")!).fill,
            }));
            const badgeRatio = contrastRatio(badge.glyph, [badge.fill]);
            if (badgeRatio < 4.5) below.push(`badge ${nag}: ${badgeRatio.toFixed(2)}`);
            // Only the six move-quality marks fill the Annotate button with their hue.
            if (buttonName === null) continue;
            const active = page.getByRole("button", { name: buttonName, exact: true });
            await expect(active).toHaveAttribute("aria-pressed", "true");
            const button = await active.evaluate((element) => ({
                fill: getComputedStyle(element).backgroundColor,
                label: getComputedStyle(element.querySelector("p") ?? element).color,
            }));
            const buttonRatio = contrastRatio(button.label, [button.fill]);
            if (buttonRatio < 4.5) below.push(`button ${nag}: ${buttonRatio.toFixed(2)}`);
            // Hovered, the translucent fill is painted over whatever the panel sits on.
            await active.hover();
            await expect
                .poll(() => active.evaluate((element) => getComputedStyle(element).backgroundColor))
                .not.toBe(button.fill);
            const hovered = await paintedText(active.locator("p"));
            const hoverRatio = contrastRatio(hovered.color, hovered.layers);
            if (hoverRatio < 4.5) below.push(`button ${nag} hover: ${hoverRatio.toFixed(2)}`);
            await page.mouse.move(0, 0);
        }
        expect(below).toEqual([]);
    });
}

test("notation-hierarchy: overflow-only stacked geometry and wheel reachability", async ({
    page,
    mockScenario,
}) => {
    const tokens: Token[] = [
        { type: "Header", value: { tag: "Result", value: "*" } },
        ...Array.from({ length: 100 }, () =>
            ["Nf3", "Nf6", "Ng1", "Ng8"].flatMap((value): Token[] => [
                { type: "San", value },
                { type: "Comment", value: "Scroll reachability row" },
            ]),
        ).flat(),
        { type: "San", value: "e4" },
        { type: "Outcome", value: "*" },
    ];
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
            lex_pgn: { pgnTokens: { [filesWorkspaceFixture.pgnGame]: tokens } },
        }),
    });
    await openLibraryFile(page);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(page).toHaveURL("/");
    await assertStackedBoardGeometry(page, "320x720/200%");
    await expect
        .poll(() =>
            page.evaluate(() =>
                ["left", "topRight", "bottomRight"].every((id) => {
                    const element = document.getElementById(id);
                    if (!element) return false;
                    const bounds = element.getBoundingClientRect();
                    let ancestor = element.parentElement;
                    while (ancestor) {
                        const box = ancestor.getBoundingClientRect();
                        if (
                            getComputedStyle(ancestor).overflowX !== "visible" &&
                            (bounds.left < box.left - 1 || bounds.right > box.right + 1)
                        )
                            return false;
                        ancestor = ancestor.parentElement;
                    }
                    return true;
                }),
            ),
        )
        .toBe(true);
    await wheelBoardStackTo(page, page.locator("#topRight"));
    const analysis = page.locator("#topRight").getByRole("tab", { name: "Analysis", exact: true });
    await expect(analysis).toBeInViewport();
    // Not even the icons fit on one line here: the strip wraps and every tab stays inside it.
    const strip = page.locator("#topRight").getByRole("tablist");
    const tabBoxes = await strip.getByRole("tab").evaluateAll((tabs) =>
        tabs.map((tab) => {
            const list = tab.parentElement!.getBoundingClientRect();
            const box = tab.getBoundingClientRect();
            return { top: box.top, inside: box.left >= list.left && box.right <= list.right };
        }),
    );
    expect(tabBoxes.every(({ inside }) => inside)).toBe(true);
    expect(new Set(tabBoxes.map(({ top }) => Math.round(top))).size).toBe(2);
    // Only the selected tab keeps its label, in full.
    expect(
        await page
            .locator("#topRight [role='tab'][aria-selected='true'] .mantine-Tabs-tabLabel")
            .evaluate((label) => label.scrollWidth <= label.clientWidth),
    ).toBe(true);
    const move = page.locator("#bottomRight").getByRole("button", { name: "e4", exact: true });
    await expect(move, "late virtual move starts unmounted").toHaveCount(0);
    await wheelBoardStackTo(page, page.locator("#bottomRight"));
    const viewport = page.locator("#bottomRight .mantine-ScrollArea-viewport").last();
    await wheelColumnTo(
        page,
        page.getByRole("button", { name: "Go to end", exact: true }).locator("../.."),
        viewport,
    );
    const viewportBox = (await viewport.boundingBox())!;
    const stackBox = (await page.locator('[data-board-layout="stacked"]').boundingBox())!;
    const x = viewportBox.x + viewportBox.width / 2;
    const y = Math.max(viewportBox.y, stackBox.y) + 30;
    await page.mouse.move(x, y);

    const readWheelProgress = (previousTop?: number) =>
        viewport.evaluate((element, prevTop) => {
            const button = [...element.querySelectorAll("button")].find(
                (candidate) =>
                    (candidate.getAttribute("aria-label") ?? candidate.textContent?.trim()) ===
                    "e4",
            );
            let ready = false;
            if (button) {
                const box = button.getBoundingClientRect();
                const hit = document.elementFromPoint(
                    box.x + box.width / 2,
                    box.y + box.height / 2,
                );
                ready = hit !== null && button.contains(hit);
            }
            const remaining = Math.max(
                0,
                element.scrollHeight - element.clientHeight - element.scrollTop,
            );
            return {
                ready,
                remaining,
                scrollTop: element.scrollTop,
                scrollHeight: element.scrollHeight,
                advanced: prevTop === undefined ? false : element.scrollTop > prevTop,
            };
        }, previousTop);

    for (let step = 0; step < 40; step++) {
        const state = await readWheelProgress();
        if (state.ready) break;
        const delta = Math.max(4000, Math.min(8000, state.remaining));
        await page.mouse.wheel(0, delta);
        await expect
            .poll(
                async () => {
                    const next = await readWheelProgress(state.scrollTop);
                    return next.ready || next.advanced || next.scrollHeight > state.scrollHeight;
                },
                { timeout: 2000, intervals: [20, 50, 100] },
            )
            .toBe(true);
    }
    await expect
        .poll(async () => (await readWheelProgress()).ready, {
            timeout: 5000,
            intervals: [20, 50, 100],
        })
        .toBe(true);
    await expect(move).toBeInViewport();
    const moveBox = (await move.boundingBox())!;
    await page.mouse.click(moveBox.x + moveBox.width / 2, moveBox.y + moveBox.height / 2);
    await expect(page.locator('#bottomRight [data-notation-current="true"] button')).toHaveText(
        "e4",
    );
});

test("notation-hierarchy: arrow down returns to the same fork's main move and stops at the main line end", async ({
    page,
    mockScenario,
}) => {
    const notation = await openHierarchyGame(page, mockScenario);
    const current = notation.locator('[data-notation-current="true"] button');
    await expect(current).toHaveText(CURRENT_VARIATION_SAN);

    // 4.d3 → its fork's main move 4.Nc3 → line end → 3...a6 → main line end → stays.
    for (const expected of [VARIATION_SAN, "fxe4", "a6", "Nf6", "Nf6"]) {
        await page.keyboard.press("ArrowDown");
        await expect(current).toHaveText(expected);
    }
});
