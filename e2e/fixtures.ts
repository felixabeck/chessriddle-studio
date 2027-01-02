import { createEmptyCard } from "ts-fsrs";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import type { KeyedNode } from "@lichess-org/chessground/types";
import { expect, test as base, type Locator, type Page, type Request } from "@playwright/test";
import { INITIAL_FEN } from "chessops/fen";
import type {
    AccountCompletion,
    BestMovesPayload,
    CalendarRange,
    CalendarRangeQuery,
    DatabaseInfo,
    ErrorPayload,
    NormalizedGame,
    StampedGame,
    EngineCompletion,
    EngineInstallRequest,
    InstalledEngineResult,
} from "../src/bindings/generated";
import { defaultBoardArrangement, type BoardArrangement } from "../src/state/boardArrangement";
import { needsTwoPaneStack } from "../src/state/paneLayout";
import { deserializeStorageValue } from "../src/state/store/debouncedStorage";
import type { Tab } from "../src/state/workspaceTypes";

type MockCommand = {
    /** Builds and retains an engine workflow result from its real submitted intent. */
    engineInstall?: boolean;
    /** Game replies echo the submitted exact identity through the real transport facade. */
    gameState?: Record<string, unknown>;
    /** Multi-game fixtures retain the requested native index and PGN identity. */
    pgnGames?: StampedGame[];
    pgnTokens?: Record<string, unknown[]>;
    /**
     * `lex_pgn` lexes a text `pgnTokens` does not list with a small headers, moves, comments,
     * variations, NAGs and results lexer, for PGN the app writes itself (a tree save checks the
     * games it is about to write by reading them back).
     */
    lexUnknown?: boolean;
    /** Current database rows retain orientation writes and the returned CAS stamp. */
    databaseGames?: NormalizedGame[];
    /**
     * A database's whole game list: `get_games` answers its requested page in the requested
     * sort (id, date, white or event, ties by id in the sort direction, as the native list), and
     * `get_game_position` the game's 1-based place in that order. `delete_db_game` removes the
     * game from every command's list, `write_db_game_headers` updates its event and date.
     */
    gameList?: NormalizedGame[];
    /**
     * Replies by the id of the database handle a command is asked of (its `file` argument), for
     * scenarios with more than one database. A database without an entry gets the usual reply.
     */
    byDatabase?: Record<string, unknown>;
    /**
     * Replies by the `kind` of a `get_public_lichess_json` request, so a scenario whose requests
     * arrive in no fixed order (a FIDE record and its rating history) answers each one correctly.
     */
    byRequestKind?: Record<string, unknown>;
    delay?: number;
    /**
     * Keep the command pending until `window.__E2E_TAURI__.release(command)` runs; tests call it
     * through `releaseHeld`, which waits for the call to be made.
     * When set, `delay` is ignored so a screenshot cannot race the mock timer.
     */
    hold?: boolean;
    error?: string | ErrorPayload;
    result?: unknown;
    /** Sequential command results model polling and post-mutation refreshes. */
    results?: unknown[];
    /** Sequential command outcomes model successful calls followed by failures. */
    outcomes?: ({ result: unknown } | { error: string | ErrorPayload })[];
    /**
     * Last-games query reply for `get_games` (`player1`, `sides: "Any"`, date desc,
     * pageSize 10). The Games table keeps `result`.
     */
    lastGames?: unknown;
    /** `notebook_list_calendar` answers the tasks and minutes of the days asked for, as natively. */
    calendar?: CalendarRange;
};

export type MockScenario = {
    commands?: Record<string, MockCommand>;
};

type MockEngineSearchState = {
    pending: unknown[];
    settled: { generation: unknown; outcome: "cancelled" | "failed"; error: ErrorPayload }[];
    stops: { engine: unknown; tab: unknown; generation: unknown; result: unknown }[];
};

export type AnalysisRequest = {
    id: string;
    tab: string;
    generation: string;
    options: { fen: string; moves: string[] };
};

// Native IPC serializes these bigint counters as JSON numbers.
export type BestMovesFixturePayload = Omit<BestMovesPayload, "bestLines"> & {
    bestLines: (Omit<BestMovesPayload["bestLines"][number], "nodes" | "nps"> & {
        nodes: number;
        nps: number;
    })[];
};

export function bestMovesPayload(
    request: AnalysisRequest,
    sanMoves: string[],
    uciMoves: string[],
    score: number,
): BestMovesFixturePayload {
    return {
        engine: request.id,
        tab: request.tab,
        generation: request.generation,
        fen: request.options.fen,
        moves: request.options.moves,
        progress: 50,
        bestLines: [
            {
                depth: 20,
                multipv: 1,
                nodes: 1234,
                nps: 5678,
                score: { value: { type: "cp", value: score }, wdl: null },
                sanMoves,
                uciMoves,
            },
        ],
    };
}

/** Waits until the newest search is for `moves` and returns it, so a payload can answer it. */
export async function waitForAnalysisRequest(
    page: Page,
    moves: string[],
): Promise<AnalysisRequest> {
    let latest: AnalysisRequest | undefined;
    await expect
        .poll(async () => {
            latest = await page.evaluate((moves) => {
                const calls = window.__E2E_TAURI__
                    .invocations()
                    .filter(({ command }) => command === "get_best_moves");
                const args = calls.at(-1)?.args as AnalysisRequest | undefined;
                return JSON.stringify(args?.options.moves) === JSON.stringify(moves)
                    ? args
                    : undefined;
            }, moves);
            return latest !== undefined;
        })
        .toBe(true);
    return latest!;
}

export const DEFAULT_BOARD_ARRANGEMENT: BoardArrangement = defaultBoardArrangement();

export async function seedBoardLayouts(
    page: Page,
    arrangement: BoardArrangement = DEFAULT_BOARD_ARRANGEMENT,
) {
    await page.addInitScript((layoutArrangement) => {
        // The page fixture seeds the default arrangement on every fresh load; replace it then too.
        const freshLoad = (window as { __e2eFreshStorage?: boolean }).__e2eFreshStorage === true;
        if (freshLoad || localStorage.getItem("analysis-board-layouts") === null) {
            const layout = { arrangement: layoutArrangement, tabsHidden: false };
            localStorage.setItem(
                "analysis-board-layouts",
                JSON.stringify({
                    version: 1,
                    kinds: { repertoire: layout, game: layout, preparation: layout },
                    saved: [],
                }),
            );
        }
    }, arrangement);
}

export async function seedAnalysisEngines(
    page: Page,
    engines: {
        id: string;
        name: string;
        handleId: string;
        settings?: { type: "string"; name: string; value: string }[];
    }[],
) {
    await page.addInitScript((engines) => {
        localStorage.setItem("erase-drawables-on-click", "false");
        localStorage.setItem(
            "engines",
            JSON.stringify(
                engines.map(({ id, name, handleId, settings }) => ({
                    type: "local",
                    id,
                    name,
                    version: "19",
                    filename: "stockfish",
                    handle: { id: { id: handleId }, kind: "engine" },
                    loaded: true,
                    settings: settings ?? [],
                    go: { t: "Infinite" },
                })),
            ),
        );
    }, engines);
}

/** The engine the Play form offers as the opponent. */
export async function seedGameEngine(page: Page) {
    await page.addInitScript(() =>
        localStorage.setItem(
            "engines",
            JSON.stringify([
                {
                    type: "local",
                    id: "game-engine",
                    name: "E2E engine",
                    version: "1",
                    filename: "engine",
                    handle: { id: { id: "game-engine-handle" }, kind: "engine" },
                    settings: [],
                    go: { t: "Depth", c: 1 },
                },
            ]),
        ),
    );
}

export const filesWorkspaceFixture = {
    workspace: { id: { id: "files-workspace" }, kind: "fileWorkspace" },
    defaultWorkspace: { id: { id: "file-root" }, kind: "fileWorkspace" },
    openingDirectory: {
        handle: { id: { id: "opening-directory" }, kind: "fileWorkspace" },
        kind: "directory",
        name: "Openings",
        children: [],
        metadata: null,
        gameCount: null,
        lastModified: 0,
    },
    pgnFile: {
        handle: { id: { id: "najdorf-file" }, kind: "fileWorkspace" },
        kind: "file",
        name: "Najdorf",
        children: [],
        metadata: { type: "game", tags: [] },
        gameCount: 1,
        lastModified: 0,
    },
    pgnGame: '[Event "E2E"]\n[White "Weiss"]\n[Black "Schwarz"]\n[Result "*"]\n\n1. e4 c5 *',
} as const;

const pgnGameStamp = "e".repeat(64);
const pgnGameRevision = "e2e-pgn-revision";
const stampedPgnGame = {
    pgn: filesWorkspaceFixture.pgnGame,
    stamp: pgnGameStamp,
    revision: pgnGameRevision,
    present: true,
};

/**
 * The browser failure a failed request contributes to the page fixture, or `null` when it is not
 * one. A file the document itself gave up is not a broken request: a board that first renders the
 * default texture and then hydrates a stored "off" can abandon the in-flight tile (f-20261102-06),
 * and in WebKit a reload cuts off the files still loading, such as lazy chunks (f-20261226-18).
 * Only these cancellations are exempt. Refused, reset and blocked requests, and every other abort,
 * stay failures.
 */
export function localRequestFailure(request: Request, allowedOrigin: string): string | null {
    if (new URL(request.url()).origin !== allowedOrigin) return null;
    const error = request.failure()?.errorText;
    const type = request.resourceType();
    if (error === "net::ERR_ABORTED" && type === "image") return null;
    if (
        error === "Load request cancelled" &&
        ["font", "image", "script", "stylesheet"].includes(type)
    )
        return null;
    return `Failed local request: ${request.url()}`;
}

/** The arguments of every call of `command` so far, oldest first. */
export const invocationArgs = (page: Page, command: string) =>
    page.evaluate(
        (name) =>
            window.__E2E_TAURI__
                .invocations()
                .filter((call) => call.command === name)
                .map((call) => call.args),
        command,
    );

/** What the system's title bar, Alt+F4 and the taskbar send: the cursor stays in its field. */
export const requestClose = (page: Page) =>
    page.evaluate(() => window.__E2E_TAURI__.emit("tauri://close-requested", null));

export const unsavedChangesDialog = (page: Page) =>
    page.getByRole("dialog").filter({ hasText: "Unsaved changes" });

/**
 * Release the held call `index` of `command` (by default the oldest), waiting until the page has
 * made that call. A release before the call reaches the mock finds nothing held and returns false,
 * so it must be retried rather than assumed to have landed.
 */
export async function releaseHeld(page: Page, command: string, index = 0) {
    await expect
        .poll(() =>
            page.evaluate(([name, at]) => window.__E2E_TAURI__.release(name, at), [
                command,
                index,
            ] as const),
        )
        .toBe(true);
}

export async function expectNotificationSettled(notification: Locator) {
    await expect(notification).toHaveCSS("opacity", "1");
    // Opacity completes before Mantine's cubic transform stops overshooting its container.
    await expect(notification).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
}

/** Skip cancelled or retargeted transitions and await their replacements before geometry or colour reads.
 * Ignore infinite animations. */
export async function waitForTransitionsSettled(page: Page) {
    await page.evaluate(async () => {
        while (true) {
            const animations = document.getAnimations().filter((animation) => {
                const endTime = animation.effect?.getComputedTiming().endTime;
                return (
                    typeof endTime === "number" &&
                    Number.isFinite(endTime) &&
                    animation.playState !== "finished"
                );
            });
            if (animations.length === 0) return;
            await Promise.allSettled(animations.map((animation) => animation.finished));
        }
    });
}

/**
 * Waits until the Mantine Collapse or Accordion panel around `content` is fully open. Call it before
 * a click or a geometry read inside a panel that was just opened.
 *
 * While the panel grows, Playwright scrolls its clipped content to reach a control, and the growing
 * height takes that scroll back. The control then moves between aim and click, and the click is lost
 * (f-20261128-20, f-20270101-10). Waiting for transitions is not enough: the growth starts two
 * animation frames after the opening click. Mantine drops the inline height once the panel is open.
 */
export async function expectCollapseOpened(content: Locator) {
    await expect
        .poll(() =>
            content.evaluate(
                (element) =>
                    element.closest<HTMLElement>('[aria-hidden="false"]')?.style.height ??
                    "no open panel",
            ),
        )
        .toBe("");
}

/** MoveCell.module.css's gold current-move fill, resolved by moveBackground. */
export const CURRENT_MOVE_FILL = "color-mix(in srgb, var(--cf-primary) 10%, transparent)";

/** The background an element (a move cell, a notice) has now, and the one `expression` resolves to beside it. */
export async function moveBackground(move: Locator, expression: string) {
    return move
        .evaluate((cell, expression) => {
            const probe = document.createElement("span");
            probe.style.backgroundColor = expression;
            cell.parentElement!.append(probe);
            const expected = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return { actual: getComputedStyle(cell).backgroundColor, expected };
        }, expression)
        .then((result) => {
            // An undefined or misspelt variable resolves to transparent on both sides and would match.
            expect(result.expected, `${expression} resolves to a colour`).not.toBe(
                "rgba(0, 0, 0, 0)",
            );
            return result;
        });
}

export async function splitTextWords(labels: Locator): Promise<string[]> {
    return labels.evaluateAll((elements) =>
        elements.flatMap((element) => {
            if (!element.getBoundingClientRect().width) return [];
            const words: string[] = [];
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
                const node = walker.currentNode;
                for (const match of (node.textContent ?? "").matchAll(/\S+/g)) {
                    const range = document.createRange();
                    range.setStart(node, match.index);
                    range.setEnd(node, match.index + match[0].length);
                    if (range.getClientRects().length > 1) words.push(match[0]);
                }
            }
            return words;
        }),
    );
}

/**
 * `stylePath` for a screenshot whose image must not depend on Mantine's hover scrollbars.
 * A hover scrollbar stays on for `scrollHideDelay` after the pointer leaves, and its element
 * unmounts and remounts while the content's overflow is re-measured. No DOM state therefore
 * shows that it has hidden for good, so a wait on its absence can pass in such a gap and the
 * thumb returns before the capture (f-20261121-03). `visibility` keeps the layout: the
 * scrollbar is absolutely positioned, and `offsetScrollbars` reserves its track either way.
 */
export const scrollbarFreeScreenshot = fileURLToPath(
    new URL("./scrollbar-free-screenshot.css", import.meta.url),
);

/** For an element capture of a dialog: the page behind it never shows at its rounded corners. */
export const dialogScreenshot = fileURLToPath(new URL("./dialog-screenshot.css", import.meta.url));

export async function wheelBoardStackTo(page: Page, target: Locator) {
    // The board tab can mount after the caller's last wait; act only on its settled layout.
    await expect
        .poll(
            async () => {
                const layout = page.locator("[data-board-layout]");
                if ((await layout.count()) !== 1) return false;
                const snapshot = await layout.evaluate((element) => ({
                    width: element.getBoundingClientRect().width,
                    rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
                    attribute: element.getAttribute("data-board-layout"),
                }));
                return (
                    snapshot.attribute ===
                    (needsTwoPaneStack(snapshot.width, snapshot.rootFont) ? "stacked" : "mosaic")
                );
            },
            { message: "board layout reflects its current width and root font" },
        )
        .toBe(true);
    const stack = page.locator('[data-board-layout="stacked"] > div').first();
    if ((await stack.count()) === 0) return;
    // Stay within wheelColumnTo's enclosing 15-second toPass when it calls this helper.
    await expect(async () => {
        const frame = (await stack.boundingBox())!;
        const box = (await target.boundingBox())!;
        const { top, maximum } = await stack.evaluate((element) => ({
            top: element.scrollTop,
            maximum: element.scrollHeight - element.clientHeight,
        }));
        const delta = box.y - frame.y - 8;
        const expected = Math.max(0, Math.min(maximum, top + delta));
        if (Math.abs(top - expected) <= 1) return;
        // The four-pixel tile margin belongs to the outer stack, not an inner scroller.
        await page.mouse.move(frame.x + 1, frame.y + Math.min(frame.height / 2, 100));
        await page.mouse.wheel(0, delta);
        await expect
            .poll(
                () =>
                    stack.evaluate(
                        (element, expected) => Math.abs(element.scrollTop - expected),
                        expected,
                    ),
                { timeout: 1000 },
            )
            .toBeLessThanOrEqual(1);
    }).toPass({ timeout: 10_000, intervals: [100, 250, 500] });
    const frame = (await stack.boundingBox())!;
    await expect
        .poll(
            async () => {
                const current = (await target.boundingBox())!;
                return (
                    current.y < frame.y + frame.height - 20 && current.y + current.height > frame.y
                );
            },
            { message: "user wheel reveals the stacked tile" },
        )
        .toBe(true);
}

export async function wheelColumnTo(page: Page, column: Locator, target: Locator) {
    const targetCentreIsHitTestable = () =>
        target.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const hit = document.elementFromPoint(
                box.left + box.width / 2,
                box.top + box.height / 2,
            );
            return hit !== null && element.contains(hit);
        });

    await expect(async () => {
        if (await targetCentreIsHitTestable()) {
            return;
        }

        const measure = async () => {
            const columnBox = (await column.boundingBox())!;
            const targetBox = (await target.boundingBox())!;
            const stack = page.locator('[data-board-layout="stacked"]');
            const stackBox = (await stack.count())
                ? (await stack.boundingBox())!
                : { y: 0, height: page.viewportSize()!.height };
            const top = Math.max(columnBox.y, stackBox.y, 0);
            const bottom = Math.min(
                columnBox.y + columnBox.height,
                stackBox.y + stackBox.height,
                page.viewportSize()!.height,
            );
            return { columnBox, targetBox, top, bottom };
        };
        let { columnBox, targetBox, top, bottom } = await measure();
        if (bottom - top < Math.max(targetBox.height, 40)) {
            await wheelBoardStackTo(page, column);
            ({ columnBox, targetBox, top, bottom } = await measure());
        }
        await expect(bottom - top).toBeGreaterThanOrEqual(Math.max(targetBox.height, 40));
        const centre = (top + bottom) / 2;
        // The column's left border is outside its nested notation viewport.
        await page.mouse.move(columnBox.x, centre);
        await page.mouse.wheel(0, targetBox.y + targetBox.height / 2 - centre);
        await expect
            .poll(targetCentreIsHitTestable, {
                timeout: 1000,
                message: "target centre is hit-testable after user wheel scrolling",
            })
            .toBe(true);
    }).toPass({ timeout: 15_000, intervals: [100, 250, 500] });
}

type Rgb = [number, number, number];

/** Parses a computed CSS colour (`rgb()`, `rgba()` or `color(srgb …)`) into 0-255 channels and alpha. */
export function parseCssColor(color: string): [number, number, number, number] {
    const rgb = color.match(
        /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/,
    );
    if (rgb) return [+rgb[1], +rgb[2], +rgb[3], rgb[4] === undefined ? 1 : +rgb[4]];
    const srgb = color.match(
        /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/,
    );
    if (srgb) {
        const alpha = srgb[4] === undefined ? 1 : +srgb[4];
        return [+srgb[1] * 255, +srgb[2] * 255, +srgb[3] * 255, alpha];
    }
    throw new Error(`unparsed color ${color}`);
}

function paintOver(color: string, below: Rgb): Rgb {
    const [r, g, b, a] = parseCssColor(color);
    return [r * a + below[0] * (1 - a), g * a + below[1] * (1 - a), b * a + below[2] * (1 - a)];
}

function relativeLuminance([r, g, b]: Rgb): number {
    const channel = (value: number) => {
        const scaled = value / 255;
        return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/**
 * WCAG contrast of `foreground` text against `backgroundLayers`, painted bottom-to-top over white.
 * Pass every translucent ancestor background, or one opaque background.
 */
export function contrastRatio(foreground: string, backgroundLayers: readonly string[]): number {
    const background = backgroundLayers.reduce<Rgb>(
        (below, layer) => paintOver(layer, below),
        [255, 255, 255],
    );
    const [lighter, darker] = [
        relativeLuminance(paintOver(foreground, background)),
        relativeLuminance(background),
    ].sort((a, b) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
}

/**
 * The text colour and opacity of `locator`'s element, and every background from the document root
 * down to it in paint order, ready for `contrastRatio(color, layers)`.
 */
export async function paintedText(locator: Locator) {
    return locator.evaluate((element) => {
        const layers: string[] = [];
        for (let node: Element | null = element; node; node = node.parentElement) {
            layers.unshift(getComputedStyle(node).backgroundColor);
        }
        const style = getComputedStyle(element);
        return { layers, color: style.color, opacity: Number(style.opacity) };
    });
}

/**
 * Puts the keyboard on `control` with real key presses, as a keyboard user does: after a script
 * focus alone WebKit does not match `:focus-visible`.
 */
export async function focusWithTab(page: Page, control: Locator) {
    await control.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
}

/** Opens the app in this colour scheme. Call it before the first navigation. */
export async function chooseColorScheme(page: Page, scheme: "light" | "dark" | "dim") {
    await page.addInitScript((name) => {
        localStorage.setItem("mantine-color-scheme", name === "light" ? "light" : "dark");
        localStorage.setItem("theme-variant", JSON.stringify(name === "dim" ? "dim" : "default"));
    }, scheme);
}

/** The scheme really is on the page, so that a colour read afterwards belongs to it. */
export async function expectColorScheme(page: Page, scheme: "light" | "dark" | "dim") {
    const html = page.locator("html");
    await expect(html).toHaveAttribute(
        "data-mantine-color-scheme",
        scheme === "light" ? "light" : "dark",
    );
    if (scheme === "dim") await expect(html).toHaveAttribute("data-cf-theme-variant", "dim");
}

export async function waitForFontsSettled(page: Page) {
    // One frame lets faces needed by just-rendered text enter loading before the first read, otherwise an empty set already reads as "loaded".
    await page.evaluate(
        () =>
            new Promise<void>((resolve) => {
                requestAnimationFrame(() => resolve());
            }),
    );

    let last: { state: string; family?: string; unicodeRange?: string } = { state: "loading" };
    await expect
        .poll(
            async () => {
                const snapshot = await page.evaluate(() => {
                    // local(Arial) metric faces in src/styles/fonts.css that stay "error" where Arial is absent.
                    const isMetricFallback = (family: string) => family.endsWith(" Fallback");
                    const faces = [...document.fonts];
                    const failed = faces.find(
                        (face) => face.status === "error" && !isMetricFallback(face.family),
                    );
                    if (failed) {
                        return {
                            state: "error" as const,
                            family: failed.family,
                            unicodeRange: failed.unicodeRange,
                        };
                    }
                    if (
                        faces.some((face) => face.status === "loading") ||
                        document.fonts.status !== "loaded"
                    ) {
                        return { state: "loading" as const };
                    }
                    return { state: "settled" as const };
                });
                last = snapshot;
                return snapshot.state;
            },
            { message: "web fonts settle or one fails" },
        )
        .not.toBe("loading");

    if (last.state === "error") {
        throw new Error(`Font face failed to load: ${last.family} (${last.unicodeRange})`);
    }
}

export async function dragMosaicDivider(
    page: Page,
    {
        root,
        split,
        percentage,
        direction,
        release = true,
        crossAxisRatio = 0.5,
    }: {
        root: Locator;
        split: Locator;
        percentage: number;
        direction: "row" | "column";
        release?: boolean;
        crossAxisRatio?: number;
    },
) {
    const box = (await root.boundingBox())!;
    const divider = (await split.boundingBox())!;
    const x =
        direction === "row"
            ? box.x + (box.width * percentage) / 100
            : divider.x + divider.width * crossAxisRatio;
    const y =
        direction === "column"
            ? box.y + (box.height * percentage) / 100
            : divider.y + divider.height * crossAxisRatio;
    await page.mouse.move(
        direction === "row" ? divider.x + divider.width / 2 : x,
        direction === "column" ? divider.y + divider.height / 2 : y,
    );
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 5 });
    if (release) await page.mouse.up();
}

// Chessground 10.1.1 sizes `cg-container` once at mount and afterwards only from its wrap
// ResizeObserver (`render.js` `updateBounds`, `events.js` `bindBoard`). After a layout change that
// shrinks the wrap (`z` widening the stacked evaluation column, or the board's portal target
// moving from the stacked layout into a Mosaic tile) the container keeps its old, wider width
// until that observer runs, a state never painted but visible to a measurement taken in between.
// Poll until every laid-out `#left` board's container has chessground's floored wrap width
// (d-20261117-05). Call it after the layout change has committed, before geometry checks.
export async function waitForBoardSizeSettled(page: Page) {
    await expect
        .poll(() =>
            page.evaluate(() => {
                const wraps = [...document.querySelectorAll("#left .cg-wrap")].filter((wrap) => {
                    const rect = wrap.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0;
                });
                if (wraps.length === 0) return "no laid-out #left .cg-wrap";
                const dpr = window.devicePixelRatio;
                const reports: string[] = [];
                for (const wrap of wraps) {
                    const wrapRect = wrap.getBoundingClientRect();
                    const container = wrap.querySelector("cg-container");
                    if (!(container instanceof HTMLElement)) {
                        return `wrap ${wrapRect.width}px missing cg-container`;
                    }
                    // Chessground's updateBounds rounds the wrap width down to a multiple of
                    // eight device pixels.
                    const expected = (Math.floor((wrapRect.width * dpr) / 8) * 8) / dpr;
                    const actual = parseFloat(container.style.width);
                    // Negated so an unset inline width (NaN) counts as not settled.
                    if (!(Math.abs(actual - expected) < 1 / dpr)) {
                        reports.push(
                            `wrap ${wrapRect.width}px container ${actual}px expected ${expected}px`,
                        );
                    }
                }
                return reports.length === 0 ? "settled" : reports.join("; ");
            }),
        )
        .toBe("settled");
}

// The document-width assertion cannot see content that a container absorbs or cuts away, nor
// anything pushed off the left edge — overflow to the left never adds to `scrollWidth` — so a page
// that clipped its content would pass it. This walks every box instead.
//
// `mode: "clipped"` (the default) is horizontal only and counts every box narrower than its
// content, scroll containers included: the Files columns must fit without their own scroll
// container absorbing content. `mode: "reachable"` is the whole-page rule of
// `d-20260831-16`, on both axes, where only lost content of a visible box counts:
// * a box that clips (`overflow: hidden|clip`) while a descendant box or text passes its edge;
// * a spill onto the page itself: sideways past the viewport, or downwards out of a fixed box, which
//   does not move while the page scrolls. A spill into a container is judged there — a scrolling
//   container keeps it reachable, a clipping one reports itself;
// * a fixed or positioned box past the viewport where nothing scrolls to it.
// Both modes count a box that starts before the content of the container holding it, or before the
// document's origin, because scrolling only ever reaches right and down.
// A window that shows part of something on purpose (the Board settings preview's three ranks)
// carries `data-deliberate-crop`: what it cuts is not counted, while the window itself is still
// judged against its own container.
export async function assertNothingClipped(
    target: Locator,
    { mode = "clipped" }: { mode?: "clipped" | "reachable" } = {},
) {
    const offenders = await target.evaluate((element, reachableMode) => {
        const axes = [
            {
                name: "x",
                scroll: "scrollWidth",
                client: "clientWidth",
                overflow: "overflowX",
                start: "left",
                end: "right",
                clientStart: "clientLeft",
                scrolled: "scrollLeft",
                page: "scrollX",
                viewport: "innerWidth",
            },
            {
                name: "y",
                scroll: "scrollHeight",
                client: "clientHeight",
                overflow: "overflowY",
                start: "top",
                end: "bottom",
                clientStart: "clientTop",
                scrolled: "scrollTop",
                page: "scrollY",
                viewport: "innerHeight",
            },
        ] as const;
        type Axis = (typeof axes)[number];
        const overflowOf = (node: Element, axis: Axis) => getComputedStyle(node)[axis.overflow];
        const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll";
        // Where a node's overflow ends up: its nearest ancestor that does not let it spill further,
        // or null for the page itself.
        const container = (node: Element, axis: Axis) => {
            for (let parent = node.parentElement; parent; parent = parent.parentElement) {
                if (parent === document.body || parent === document.documentElement) return null;
                if (overflowOf(parent, axis) !== "visible") return parent;
            }
            return null;
        };
        // A box nobody can see has no visible content to lose: Mantine keeps a finished Button
        // loader mounted at opacity 0, parked above the button, for its exit transition.
        const invisible = (node: Element) => {
            if (getComputedStyle(node).visibility === "hidden") return true;
            // Screen-reader-only labels intentionally have a zero-area visual clip.
            if (getComputedStyle(node).clip === "rect(0px, 0px, 0px, 0px)") return true;
            for (let box: Element | null = node; box; box = box.parentElement) {
                if (getComputedStyle(box).opacity === "0") return true;
            }
            return false;
        };
        const insideFixed = (node: Element) => {
            for (let box: Element | null = node; box; box = box.parentElement) {
                if (getComputedStyle(box).position === "fixed") return true;
            }
            return false;
        };
        // A box larger than its content on this axis, other than a deliberate, visible truncation:
        // an ellipsis (a game name in the list) truncates inline text, never a vertical cut.
        const overflowing = (node: Element, axis: Axis) =>
            node[axis.scroll] > node[axis.client] + 1 &&
            !(axis.name === "x" && getComputedStyle(node).textOverflow === "ellipsis");
        // `scrollWidth` also counts empty margin and padding (a Mantine Switch track label's 50px
        // margin), so a reported overflow only counts when visible text or a leaf box (an icon, the
        // switch thumb) really passes the edge. An input's value is not in the DOM, so its scroll size is all there is.
        // A text range's rect is the font's content area, which can overhang a tight line box by a
        // pixel or two; on y the extent is the line boxes, so that half-leading overhang is taken
        // off both ends. Whether a Button label's clip cuts that overhang is
        // assertButtonGlyphsUnclipped's question.
        const textExtent = (text: Text, axis: Axis) => {
            const range = document.createRange();
            range.selectNode(text);
            const box = range.getBoundingClientRect();
            if (box.width === 0 || box.height === 0) return null;
            if (axis.name === "x") return { start: box.left, end: box.right };
            const lineHeight = parseFloat(getComputedStyle(text.parentElement!).lineHeight);
            const line = range.getClientRects()[0];
            const overhang =
                Number.isFinite(lineHeight) && line
                    ? Math.max(0, (line.height - lineHeight) / 2)
                    : 0;
            return { start: box.top + overhang, end: box.bottom - overhang };
        };
        const contentPasses = (node: Element, axis: Axis, edge: number): boolean => {
            if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)
                return true;
            for (const child of node.childNodes) {
                if (child instanceof Text) {
                    const extent = textExtent(child, axis);
                    if (extent && extent.end > edge + 1) return true;
                    continue;
                }
                if (!(child instanceof Element) || invisible(child)) continue;
                // What paints is text and leaf boxes; a parent's padding is not content. A nested
                // container that does not let overflow spill is judged on its own, so only its own
                // box counts here, never what it scrolls or cuts.
                const nested = overflowOf(child, axis) !== "visible";
                if (child.childNodes.length > 0 && !nested) {
                    if (contentPasses(child, axis, edge)) return true;
                    continue;
                }
                const box = child.getBoundingClientRect();
                if (box.width > 0 && box.height > 0 && box[axis.end] > edge + 1) return true;
            }
            return false;
        };
        const contentLost = (node: Element, axis: Axis) => {
            if (!reachableMode) return axis.name === "x";
            // Native caret navigation owns a visible text input's private value scroll even when
            // computed overflow clips it. The actual engine Name End/Home journeys prove access.
            if (
                axis.name === "x" &&
                node instanceof HTMLInputElement &&
                node.type === "text" &&
                node.value !== "" &&
                node.clientWidth > 0
            )
                return false;
            const overflow = overflowOf(node, axis);
            // Scrolling reaches what a scroller holds only if it has room to show some of it: one
            // squeezed to nothing (a stacked panel's list) hides its content entirely.
            if (scrolls(overflow)) return node[axis.client] < 1;
            const ownEdge =
                node.getBoundingClientRect()[axis.start] +
                node[axis.clientStart] +
                node[axis.client];
            if (overflow !== "visible") return contentPasses(node, axis, ownEdge);
            // A visible spill into a container is judged by that container.
            if (container(node, axis)) return false;
            // Onto the page: sideways it is lost only past the viewport, since the page never scrolls
            // sideways; downwards it is lost out of a fixed box, which does not move while the page
            // scrolls and whose spill other fixed chrome paints over (the navigation row).
            if (axis.name === "x") return contentPasses(node, axis, window.innerWidth);
            return insideFixed(node) && contentPasses(node, axis, ownEdge);
        };
        // Where content held by `bound` starts, in viewport coordinates: scrolling reaches only right
        // and down from there. The page's origin is the document's, except inside a fixed box.
        const contentOrigin = (bound: Element | null, fixed: boolean, axis: Axis) =>
            bound
                ? bound.getBoundingClientRect()[axis.start] +
                  bound[axis.clientStart] -
                  bound[axis.scrolled]
                : fixed
                  ? 0
                  : -window[axis.page];
        const boxLost = (node: Element, box: DOMRect, axis: Axis) => {
            const bound = container(node, axis);
            const fixed = insideFixed(node);
            const origin = contentOrigin(bound, fixed, axis);
            if (box[axis.start] < origin - 1)
                return `starts at ${Math.round(box[axis.start])}, before ${Math.round(origin)}`;
            // Past the far edge: a container's own scroll size covers what it holds; the page scrolls
            // down but never sideways, and a fixed box never moves.
            if (!reachableMode || bound || (axis.name === "y" && !fixed)) return null;
            return box[axis.end] > window[axis.viewport] + 1
                ? `ends at ${Math.round(box[axis.end])}, past the viewport`
                : null;
        };
        // Text can start before its holder even when its element does not (a negative text-indent):
        // the holder is the element itself if it clips or scrolls, else its container.
        const textBeforeOrigin = (node: Element, axis: Axis) => {
            const holder = overflowOf(node, axis) !== "visible" ? node : container(node, axis);
            const origin = contentOrigin(holder, insideFixed(node), axis);
            for (const child of node.childNodes) {
                if (!(child instanceof Text)) continue;
                const extent = textExtent(child, axis);
                if (extent && extent.start < origin - 1)
                    return `text starts at ${Math.round(extent.start)}, before ${Math.round(origin)}`;
            }
            return null;
        };
        const describe = (node: Element, why: string) =>
            `${node.tagName.toLowerCase()}.${String(node.className)}: ${why}`;
        const found: string[] = [];
        const check = (node: Element, placed: boolean) => {
            if (reachableMode && invisible(node)) return;
            if (node.parentElement?.closest("[data-deliberate-crop]")) return;
            const crops = node.hasAttribute("data-deliberate-crop");
            const box = node.getBoundingClientRect();
            const laidOut = box.width > 1 && box.height > 1;
            // The Files columns keep their horizontal-only check; the page-wide rule adds y.
            for (const axis of reachableMode ? axes : axes.slice(0, 1)) {
                // No layout-box guard: an element without one (an svg child, an inline span)
                // reports 0 for both sizes, while a scroller squeezed to zero width must count.
                if (!crops && overflowing(node, axis) && contentLost(node, axis)) {
                    const size = `${node[axis.scroll]}px > ${node[axis.client]}px`;
                    found.push(describe(node, `${axis.name} ${size}`));
                }
                const lost = placed && laidOut ? boxLost(node, box, axis) : null;
                if (lost) found.push(describe(node, `${axis.name} ${lost}`));
                if (placed) {
                    const text = textBeforeOrigin(node, axis);
                    if (text) found.push(describe(node, `${axis.name} ${text}`));
                }
            }
        };
        for (let node = element.parentElement; node; node = node.parentElement) check(node, false);
        for (const node of [element, ...element.querySelectorAll("*")]) check(node, true);
        return found;
    }, mode === "reachable");
    expect(offenders, `content clipped: ${offenders.join("; ")}`).toEqual([]);
}

// Every button label's glyphs inside its clip boxes on the block axis. Mantine's label clips
// (overflow: hidden) at line-height 1, so Inter's ascenders and descenders can be cut while every
// layout box still fits, which assertNothingClipped cannot see. A text range's client rect is the
// font's ascent-to-descent box for each line, a bound on the ink.
export async function assertButtonGlyphsUnclipped(
    target: Locator,
    { allowNone = false }: { allowNone?: boolean } = {},
) {
    const offenders = await target.evaluate((element, allowNone) => {
        const found: string[] = [];
        // A loading Button slides its label out of the root's clip on purpose, and a label that is
        // not rendered has no glyphs to cut.
        const labels = (
            element.matches(".mantine-Button-label")
                ? [element]
                : [...element.querySelectorAll(".mantine-Button-label")]
        ).filter(
            (label) =>
                label.getClientRects().length > 0 &&
                !label.closest(".mantine-Button-root[data-loading]"),
        );
        if (labels.length === 0 && !allowNone) found.push("no rendered Button label to check");
        const clipOffenders = (clipper: Element, lines: DOMRect[], role: string, text: string) => {
            const style = getComputedStyle(clipper);
            if (style.overflowY === "visible") return;
            const box = clipper.getBoundingClientRect();
            const top = box.top + parseFloat(style.borderTopWidth);
            const bottom = box.bottom - parseFloat(style.borderBottomWidth);
            for (const line of lines) {
                if (line.top < top - 0.01 || line.bottom > bottom + 0.01) {
                    found.push(
                        `"${text}": glyphs ${line.top}-${line.bottom}, ` +
                            `${role} clips at ${top}-${bottom}`,
                    );
                }
            }
        };
        const lineRects = (node: Node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return [...range.getClientRects()].filter((line) => line.height > 0);
        };
        for (const label of labels) {
            const text = label.textContent ?? "";
            const lines = lineRects(label);
            const root = label.closest(".mantine-Button-root");
            for (let node: Element | null = label; node; node = node.parentElement) {
                clipOffenders(node, lines, node === label ? "label" : "button", text);
                if (node === root) break;
            }
            // Nested overflow:hidden (the Coach model-name span) shaves Inter cap
            // height without ink-room; walking only the label and its ancestors
            // misses that clip.
            for (const inner of label.querySelectorAll("*")) {
                clipOffenders(inner, lineRects(inner), "inner", text);
            }
        }
        return found;
    }, allowNone);
    expect(offenders, `button glyphs clipped: ${offenders.join("; ")}`).toEqual([]);
}

// The whole rendered page under the reachable rule, and every Button label's glyphs — the 320px /
// 200% layout contract (d-20260831-16), beside the document-width check that it does not replace.
export async function assertPageNotClipped(page: Page) {
    await assertNothingClipped(page.locator("body"), { mode: "reachable" });
    await assertButtonGlyphsUnclipped(page.locator("body"), { allowNone: true });
}

// Both Files columns with everything in them: the controls and tree, the action row and the card.
export async function assertFilesColumnsNotClipped(page: Page) {
    for (const column of await page.locator(".mantine-SimpleGrid-root > *").all()) {
        await assertNothingClipped(column);
    }
}

/** Read by the per-load init script: when set, the next load keeps storage instead of resetting it. */
const PRESERVE_STORAGE_ONCE_KEY = "__E2E_PRESERVE_STORAGE_ONCE__";

async function preserveStorageForNextLoad(page: Page) {
    await page.evaluate((key) => sessionStorage.setItem(key, "1"), PRESERVE_STORAGE_ONCE_KEY);
}

/** Reloads once without the fixture's per-load storage reset, as a real reload would. */
export async function preserveStorageForReload(page: Page) {
    await preserveStorageForNextLoad(page);
    await page.reload();
}

/** Navigates once without the fixture's per-load storage reset, as in-app navigation would. */
export async function gotoPreservingStorage(page: Page, url: string) {
    await preserveStorageForNextLoad(page);
    await page.goto(url);
}

export async function activeWorkspaceTab(page: Page) {
    const stored = await page.evaluate(() => sessionStorage.getItem("workspace"));
    const workspace = stored && deserializeStorageValue<{ tabs: Tab[]; activeTab: string }>(stored);
    expect(workspace).toBeTruthy();
    return workspace ? workspace.tabs.find((tab) => tab.value === workspace.activeTab)! : undefined;
}

export function applicationMenuButton(page: Page) {
    return page.getByRole("button", { name: /^(Application menu|Anwendungsmenü)$/ });
}

export async function openApplicationMenu(page: Page) {
    await applicationMenuButton(page).click();
}

export async function chooseApplicationMenuItem(page: Page, name: string | RegExp) {
    await openApplicationMenu(page);
    await page.getByRole("menuitem", { name, exact: typeof name === "string" }).click();
}

/** How far the scroll area around the shown tab panel is scrolled. */
export const tabPanelOffset = (page: Page) =>
    page
        .getByRole("tabpanel")
        .evaluate((panel) => panel.closest(".mantine-ScrollArea-viewport")!.scrollTop);

/** Opens the application menu's View or Help list, whose entries only exist while it is open. */
export async function openApplicationSubmenu(page: Page, submenu: string) {
    await openApplicationMenu(page);
    await page.getByRole("menuitem", { name: submenu, exact: true }).hover();
    await expect(page.getByRole("menu", { name: submenu, exact: true })).toBeVisible();
}

export async function chooseApplicationSubmenuItem(
    page: Page,
    submenu: string,
    name: string | RegExp,
) {
    await openApplicationSubmenu(page, submenu);
    await page
        .getByRole("menu", { name: submenu, exact: true })
        .getByRole("menuitem", { name, exact: typeof name === "string" })
        .click();
}

export async function chooseBoardMoreAction(page: Page, name: string | RegExp) {
    const more = page.getByRole("button", { name: "More actions", exact: true });
    const menu = page.getByRole("menu");
    const options = { name, exact: typeof name === "string" };
    // Edit Position is a toggle; the other actions are plain items.
    const item = menu
        .getByRole("menuitem", options)
        .or(menu.getByRole("menuitemcheckbox", options));
    // A board-bar remount can close the menu before the click lands, so the click is retried. On a
    // slow page a click can also land and still time out (f-20261202-09): the page records the
    // click it received, so a retry never repeats an action that already happened.
    await page.evaluate(() => {
        const state = window as { __e2eMenuItemClicked?: boolean; __e2eMenuItemWatch?: true };
        state.__e2eMenuItemClicked = false;
        if (state.__e2eMenuItemWatch) return;
        state.__e2eMenuItemWatch = true;
        document.addEventListener(
            "click",
            (event) => {
                if (
                    event.target instanceof Element &&
                    event.target.closest('[role="menuitem"], [role="menuitemcheckbox"]')
                ) {
                    state.__e2eMenuItemClicked = true;
                }
            },
            true,
        );
    });
    const clickLanded = () =>
        page.evaluate(
            () => (window as { __e2eMenuItemClicked?: boolean }).__e2eMenuItemClicked === true,
        );
    await expect(async () => {
        if (await clickLanded()) return;
        if ((await item.count()) === 0) {
            await more.click();
        }
        // Short, so a click that opened no menu leaves time for further tries.
        await expect(item).toBeVisible({ timeout: 2000 });
        await item.click({ timeout: 2000 });
    }).toPass({ timeout: 10_000, intervals: [100, 250, 500] });
}

export async function toggleNotationViewOption(page: Page, name: string | RegExp) {
    await page.getByRole("button", { name: "View options", exact: true }).click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitemcheckbox", { name, exact: typeof name === "string" }).click();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
}

export type MockLiveGameMove = {
    uci: string;
    san: string;
    clock: number | null;
    whiteTime: number | null;
    blackTime: number | null;
    fenAfter: string;
};

export type MockLiveGameState = {
    session: number;
    revision: number;
    status: "playing" | { finished: { result: unknown } };
    initialFen: string;
    currentFen: string;
    moves: MockLiveGameMove[];
    ply: number;
    turn: "white" | "black";
    whitePlayer: string;
    blackPlayer: string;
    whiteTime: number | null;
    blackTime: number | null;
};

export function createLiveGameState(overrides: Partial<MockLiveGameState> = {}): MockLiveGameState {
    return {
        session: 1,
        revision: 0,
        status: "playing",
        initialFen: INITIAL_FEN,
        currentFen: INITIAL_FEN,
        moves: [],
        ply: 0,
        turn: "white",
        whitePlayer: "Human",
        blackPlayer: "E2E engine",
        whiteTime: null,
        blackTime: null,
        ...overrides,
    };
}

export function libraryLink(page: Page) {
    return page.getByRole("link", { name: /^(Library|Bibliothek)$/, exact: true });
}

/** Opens the ⋯ menu of the Library's detail pane. */
export async function openLibraryDetailMenu(page: Page) {
    await page.locator("[data-library-detail-header]").getByRole("button").click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await waitForTransitionsSettled(page);
    return menu;
}

export async function chooseLibraryDetailAction(page: Page, name: string) {
    const menu = await openLibraryDetailMenu(page);
    await menu.getByRole("menuitem", { name, exact: true }).click();
    await expect(menu).toHaveCount(0);
}

export async function goToLibrary(page: Page) {
    await libraryLink(page).click();
}

/** The route of a database tab; a link to `/databases/<id>` opens a new one there. */
export const DATABASE_TAB_URL = /\/database-tabs\/[0-9a-f-]{36}$/;

/** The navigation row's link to the latest opened database tab. */
export function databaseTabLink(page: Page) {
    return page.locator("nav [data-database-tab] a").last();
}

/** Shows the latest opened database tab again. */
export async function goToDatabaseTab(page: Page) {
    await databaseTabLink(page).click();
}

export async function goToBoards(page: Page) {
    await page.locator("header [role='tablist'] [role='tab']").first().click();
}

export async function goToSettings(page: Page) {
    await chooseApplicationMenuItem(page, /^(Settings|Einstellungen)$/);
}

export async function goToAccounts(page: Page) {
    await chooseApplicationMenuItem(page, /^(Accounts|Konten)$/);
}

export async function goToEngines(page: Page) {
    await chooseApplicationMenuItem(page, /^(Engines)$/);
}

export function newWorkspaceTabButton(page: Page) {
    return page.getByRole("button", { name: /^(New Tab|Neuer Tab)$/ });
}

export function selectedWorkspaceTabClose(page: Page) {
    return page.locator("header [role='tablist'] [role='tab'][aria-selected='true'] + button");
}

export async function closeSelectedWorkspaceTab(page: Page) {
    await selectedWorkspaceTabClose(page).click();
}

export async function openWorkspaceTabActions(page: Page, tab?: Locator) {
    const target =
        tab ?? page.locator("header [role='tablist'] [role='tab'][aria-selected='true']");
    await target.click({ button: "right" });
    return page.getByRole("menu");
}

export function whitePawnSquares(board: Locator) {
    return board
        .locator("piece.white.pawn")
        .evaluateAll((pawns) => pawns.map((pawn) => (pawn as KeyedNode).cgKey).sort());
}

/** What stands on `square`, as chessground names it ("white bishop"), or null for an empty one. */
export function pieceOn(board: Locator, square: string) {
    return board.locator("piece:not(.ghost)").evaluateAll((pieces, key) => {
        const piece = pieces.find((node) => (node as KeyedNode).cgKey === key);
        return piece ? piece.className.split(" ").slice(0, 2).join(" ") : null;
    }, square);
}

export async function assertChooserInsideBoard(board: Locator, chooser: Locator) {
    const boardBox = (await board.boundingBox())!;
    const card = chooser.locator("..");
    const cardBox = (await card.boundingBox())!;
    expect(cardBox.x).toBeGreaterThanOrEqual(boardBox.x);
    expect(cardBox.y).toBeGreaterThanOrEqual(boardBox.y);
    expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(boardBox.x + boardBox.width + 1);
    expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(boardBox.y + boardBox.height + 1);
    expect(cardBox.y - boardBox.y).toBeLessThanOrEqual(8);
    // The frame is centred exactly; Chessground rounds the board size down to a multiple of eight
    // device pixels, so its centre can differ by up to 4 px.
    expect(
        Math.abs(cardBox.x + cardBox.width / 2 - boardBox.x - boardBox.width / 2),
    ).toBeLessThanOrEqual(4);
}

// A trial click waits for visible, stable geometry, but a board that remounts right after a
// navigation can still report no box on the next call; poll until one is measured
// (f-20261030-21).
export async function boardBox(board: Locator) {
    let box: Awaited<ReturnType<Locator["boundingBox"]>> = null;
    await expect
        .poll(async () => {
            await board.click({ trial: true });
            box = await board.boundingBox();
            return box;
        })
        .not.toBeNull();
    return box!;
}

export function squarePosition(square: string, box: { width: number; height: number }) {
    const file = square.charCodeAt(0) - "a".charCodeAt(0);
    const rank = Number(square[1]) - 1;
    return {
        x: ((file + 0.5) * box.width) / 8,
        y: ((7 - rank + 0.5) * box.height) / 8,
    };
}

/** Drags from a square to a square, or to a point given from the board's top left corner. */
export async function dragBoard(
    page: Page,
    board: Locator,
    from: string,
    to: string | { x: number; y: number },
    button: "left" | "right",
) {
    const box = await boardBox(board);
    const start = squarePosition(from, box);
    const end = typeof to === "string" ? squarePosition(to, box) : to;
    await page.mouse.move(box.x + start.x, box.y + start.y);
    await page.mouse.down({ button });
    await page.mouse.move(box.x + end.x, box.y + end.y, { steps: 4 });
    // Chessground resolves gesture endpoints on its animation frame.
    await board.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    await page.mouse.up({ button });
    await page.mouse.move(0, 0);
}

/**
 * Runs a page action that waits for animation frames while the page's clock is paused: steps the
 * clock one frame at a time until the action settles, however long the action takes to reach its
 * frame wait. A fixed number of steps could end first and leave the action waiting on a frozen
 * clock until the test's timeout (f-20261202-04: 37.6 s in one board drag on CI). The stepping is
 * bounded by wall-clock time.
 */
export async function settleWithPausedClock<T>(
    page: Page,
    action: Promise<T>,
    timeoutMs = 10_000,
): Promise<T> {
    let settled = false;
    const tracked = action.finally(() => {
        settled = true;
    });
    // Awaited below; this only keeps an early rejection from being reported as unhandled.
    tracked.catch(() => {});
    const deadline = Date.now() + timeoutMs;
    while (!settled) {
        if (Date.now() > deadline) {
            throw new Error(`action did not settle within ${timeoutMs} ms of stepping the clock`);
        }
        await page.clock.runFor(16);
    }
    return tracked;
}

export async function drawMark(page: Page, board: Locator, from: string, to = from) {
    await dragBoard(page, board, from, to, "right");
}

/**
 * Focuses `locator` the way a keyboard user reaches it. The app hands focus that a pointer
 * action left on a control back to the shown board (src/utils/boardFocus.ts); a Tab keydown
 * first enters its focus-navigation mode, as pressing Tab does, without moving focus.
 */
export async function focusByKeyboard(locator: Locator) {
    await locator.page().evaluate(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    });
    await locator.focus();
}

export async function playBoardMove(page: Page, board: Locator, from: string, to: string) {
    const interactiveBoard = board.and(page.locator(".cg-wrap.manipulable cg-board"));
    for (const square of [from, to]) {
        await expect
            .poll(() => interactiveBoard.count(), {
                message: "The board stayed view-only instead of becoming interactive",
            })
            .toBe(1);
        const box = await boardBox(interactiveBoard);
        await interactiveBoard.click({
            position: squarePosition(square, box),
        });
    }
}

/** `playBoardMove` with squares named from White's side, on a board shown either way up. */
export async function playOrientedBoardMove(page: Page, board: Locator, from: string, to: string) {
    const flipped = await board.evaluate((element) =>
        element.closest(".cg-wrap")?.classList.contains("orientation-black"),
    );
    const square = (value: string) =>
        flipped
            ? `${String.fromCharCode(104 - (value.charCodeAt(0) - 97))}${9 - Number(value[1])}`
            : value;
    await playBoardMove(page, board, square(from), square(to));
}

// Selects a Files tree row by its name. Once a row wraps at a narrow width its centre can be one of
// its icon buttons, so a plain row click would not select; the name always does.
export async function selectFilesTreeRow(page: Page, name: string): Promise<Locator> {
    const row = page.getByRole("treeitem", { name, exact: true });
    await row.getByText(name, { exact: true }).click();
    await expect(row).toHaveAttribute("aria-selected", "true");
    return row;
}

/** Native answers for selecting `pgnFile`: the card and its game list read and lex the one game. */
export const pgnFileCommands: NonNullable<MockScenario["commands"]> = {
    read_games: { result: [stampedPgnGame] },
    read_game: { result: stampedPgnGame },
    set_game_orientation: {
        result: { stamp: pgnGameStamp, revision: pgnGameRevision },
    },
    set_games_orientation: { result: null },
    file_revision: { result: pgnGameRevision },
    lex_pgn: {
        result: [
            { type: "Header", value: { tag: "Event", value: "E2E" } },
            { type: "Header", value: { tag: "White", value: "Weiss" } },
            { type: "Header", value: { tag: "Black", value: "Schwarz" } },
            { type: "Header", value: { tag: "Result", value: "*" } },
            { type: "San", value: "e4" },
            { type: "San", value: "c5" },
            { type: "Outcome", value: "*" },
        ],
    },
};

/**
 * A repertoire file of one Black game, 1. e4 c5, whose stored deck holds its one card, reviewed
 * and due since 2020: due counts and runs offer only cards the file asks.
 */
export const dueRepertoireCommands: NonNullable<MockScenario["commands"]> = {
    ...pgnFileCommands,
    count_pgn_games: { result: 1 },
    lex_pgn: {
        result: [
            { type: "Header", value: { tag: "Orientation", value: "black" } },
            ...(pgnFileCommands.lex_pgn.result as unknown[]),
        ],
    },
    load_practice_deck: {
        result: {
            epoch: "e2e-practice-epoch",
            deck: {
                positionsDocument: JSON.stringify({
                    positions: [
                        {
                            fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                            answer: "c5",
                            card: { ...createEmptyCard(), reps: 1, due: new Date("2020-01-01") },
                        },
                    ],
                }),
                revision: 1,
                generation: 0,
                migrated: true,
                unappliedReviews: 0,
                orphansAcknowledged: true,
            },
        },
    },
};

export const gameOpeningFixture = {
    databaseId: "game-opening-db",
    databaseTitle: "Opening fixture database",
    file: { ...filesWorkspaceFixture.pgnFile, name: "Two distinct games", gameCount: 2 },
    games: [
        {
            id: 101,
            stamp: "a".repeat(64),
            fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            white: "First White",
            white_id: 1,
            black: "First Black",
            black_id: 2,
            event: "First event",
            event_id: 1,
            site: "?",
            site_id: 1,
            date: "2026.10.01",
            round: "1",
            result: "*",
            white_elo: 1500,
            black_elo: 1400,
            ply_count: 2,
            moves: "1. e4 e5 *",
        },
        {
            id: 202,
            stamp: "b".repeat(64),
            fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            white: "Second White",
            white_id: 3,
            black: "Second Black",
            black_id: 4,
            event: "Second event",
            event_id: 2,
            site: "?",
            site_id: 1,
            date: "2026.10.02",
            round: "2",
            result: "*",
            white_elo: 1600,
            black_elo: 1550,
            ply_count: 2,
            moves: "1. d4 d5 *",
        },
    ] satisfies NormalizedGame[],
};
const openingPgnGames = gameOpeningFixture.games.map((game, index) => ({
    pgn: `[Event "${game.event}"]\n[White "${game.white}"]\n[Black "${game.black}"]\n[Result "*"]\n\n${game.moves}`,
    stamp: String(index + 1).repeat(64),
    revision: "opening-fixture-revision",
    present: true,
}));
const openingTokens = Object.fromEntries(
    gameOpeningFixture.games.flatMap((game, index) => {
        const tokens = [
            ...["Event", "White", "Black"].map((tag) => ({
                type: "Header",
                value: { tag, value: game[tag.toLowerCase() as "event" | "white" | "black"] },
            })),
            { type: "San", value: index === 0 ? "e4" : "d4" },
            { type: "San", value: index === 0 ? "e5" : "d5" },
            { type: "Outcome", value: "*" },
        ];
        return [
            [game.moves, tokens],
            [openingPgnGames[index].pgn, tokens],
        ];
    }),
);
export const gameOpeningCommands: NonNullable<MockScenario["commands"]> = {
    ...databaseCommands(gameOpeningFixture.databaseId, "opening.db3", {
        title: gameOpeningFixture.databaseTitle,
        description: "Two distinct games",
        game_count: 2,
        player_count: 4,
        event_count: 2,
        storage_size: "4096",
        indexed: false,
    }),
    get_games: { result: { data: gameOpeningFixture.games, count: 2 } },
    get_db_game: { databaseGames: gameOpeningFixture.games },
    get_players: { result: { data: [], count: 0 } },
    get_tournaments: { result: { data: [], count: 0 } },
    read_games: { pgnGames: openingPgnGames },
    read_game: { pgnGames: openingPgnGames },
    file_revision: { result: "opening-fixture-revision" },
    lex_pgn: { pgnTokens: openingTokens },
};

/** Last-games Overview list for player id 1, newest first, distinct from the Games table. */
export const playerOverviewLastGames = [
    {
        id: 303,
        stamp: "c".repeat(64),
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        white: "Latest Opponent",
        white_id: 5,
        black: "First White",
        black_id: 1,
        event: "Latest event",
        event_id: 3,
        site: "?",
        site_id: 1,
        date: "2026.10.03",
        round: "3",
        result: "0-1",
        white_elo: 1480,
        black_elo: 1500,
        ply_count: 2,
        moves: "1. c4 e5 *",
        eco: "A20",
    },
    {
        ...gameOpeningFixture.games[0],
        result: "1-0",
        eco: "C50",
    },
] satisfies NormalizedGame[];

/** Populated split-layout coverage without changing the opening journeys' empty tab replies. */
export const databaseLayoutCommands: NonNullable<MockScenario["commands"]> = {
    ...gameOpeningCommands,
    get_games: {
        result: { data: gameOpeningFixture.games, count: 2 },
        lastGames: { data: playerOverviewLastGames, count: playerOverviewLastGames.length },
    },
    get_players: {
        result: { data: [{ id: 1, name: "First White", elo: 1500, game_count: 1 }], count: 1 },
    },
    get_tournaments: {
        result: {
            data: [
                {
                    id: 1,
                    name: "First event",
                    start_date: "2026.10.01",
                    end_date: "2026.10.03",
                    site: "Berlin International Chess Centre, Germany",
                    player_count: 4,
                    game_count: 2,
                    avg_elo: 1750,
                    year: 2026,
                },
            ],
            count: 1,
        },
    },
    get_players_game_info: {
        result: {
            fide_id: null,
            site_stats_data: [
                {
                    site: "?",
                    player: "First White",
                    daily: [
                        {
                            date: "2026.10.01",
                            time_control: "600",
                            won: 1,
                            drawn: 0,
                            lost: 0,
                            max_player_elo: 1500,
                            event_classes: [],
                            online: false,
                        },
                    ],
                    openings: [
                        {
                            time_control: "600",
                            is_player_white: true,
                            opening: "Italian Game",
                            won: 1,
                            drawn: 0,
                            lost: 0,
                        },
                    ],
                    colors: [
                        {
                            time_control: "600",
                            is_player_white: true,
                            won: 1,
                            drawn: 0,
                            lost: 0,
                            rated_won: 1,
                            rated_drawn: 0,
                            rated_lost: 0,
                            opponent_elo_sum: 1400,
                            event_classes: [],
                            online: false,
                        },
                    ],
                    latest: [
                        {
                            time_control: "600",
                            date: "2026.10.01",
                            time: null,
                            game_id: 101,
                            player_elo: 1500,
                            event_classes: [],
                            online: false,
                        },
                    ],
                },
            ],
        },
    },
};

/** Listing and metadata answers for one available database, in their IPC wire shapes. */
export function databaseCommands(
    id: string,
    filename: string,
    info: Omit<DatabaseInfo, "filename">,
): NonNullable<MockScenario["commands"]> {
    return {
        list_workspace_databases: {
            result: {
                entries: [
                    {
                        handle: { id: { id }, kind: "database" },
                        filename,
                        availability: "available",
                        parent: null,
                    },
                ],
                folders: [],
                unread: [],
            },
        },
        get_db_info: { result: { status: "ready", filename, ...info } },
    };
}

/** One installed puzzle database without themes. */
export function puzzleDatabaseCommands(
    id: string,
    name: string,
    puzzleCount = 1,
): NonNullable<MockScenario["commands"]> {
    return {
        list_puzzle_databases: {
            result: {
                databases: [
                    {
                        title: `${name}.db3`,
                        description: name,
                        puzzleCount,
                        storageSize: "1024",
                        path: { id },
                    },
                ],
                unusable: [],
            },
        },
        get_puzzle_themes: { result: [] },
        get_themes_for_puzzle: { result: [] },
    };
}

export function filesWorkspaceCommands(
    listResults: unknown[],
    overrides: NonNullable<MockScenario["commands"]> = {},
): NonNullable<MockScenario["commands"]> {
    return {
        issue_file_workspace: {
            result: {
                handle: filesWorkspaceFixture.workspace,
                displayName: "E2E collection",
                availability: "available",
            },
        },
        get_default_file_workspace: {
            result: {
                handle: filesWorkspaceFixture.defaultWorkspace,
                displayName: "PGN",
                availability: "available",
            },
        },
        list_file_workspace: { results: listResults.map((entries) => ({ entries, unread: [] })) },
        list_workspace_trash: { result: { items: [], olderCount: 0, cursor: null } },
        ...overrides,
    };
}

type TauriEvent = { event: string; payload: unknown };

const fontScaleByProject: Record<string, number> = {
    "guide-scaled": 200,
    "chessbase-guide-scaled": 200,
    "first-engine-install-scaled": 200,
    "update-notice-scaled": 200,
    "game-report-scaled": 200,
    "workspace-tabs": 100,
    "board-keyboard": 100,
    "database-files": 200,
    "accounts-puzzles-engines": 200,
    "settings-responsive": 200,
    "font-scaled-breakpoints": 200,
    "async-errors": 200,
    "security-consent": 200,
    "file-freshness": 100,
    "files-preview": 100,
    "tree-recovery": 100,
    "notation-hierarchy-scaled": 200,
    "library-sync-narrow": 200,
    "coach-page-scaled": 200,
    "coach-board-scaled": 200,
};

const localeByProject: Record<string, string> = {
    "async-errors": "de-DE",
};

const tauriBootstrap = (defaultFileWorkspace: typeof filesWorkspaceFixture.defaultWorkspace) => {
    type Response = MockCommand;
    type Listener = { event: string; callback: number };
    type Actor = {
        owner: unknown;
        pending: { reject: (error: ErrorPayload) => void } | null;
    };
    const callbacks = new Map<number, (payload: unknown) => void>();
    const listeners: Listener[] = [];
    // Model only successfully started searches and their warm actors, not prepared reservations.
    const actors = new Map<string, Actor>();
    const actorKey = (engine: unknown, tab: unknown) => `${String(engine)}\u0000${String(tab)}`;
    const cancelSearch = (actor: Actor) => {
        actor.pending?.reject({
            tag: "backend-error",
            category: "cancellation",
            message: "Cancellation",
        });
        actor.pending = null;
    };
    let nextCallback = 1;
    let nextNativeTicket = 1;

    const defaultCommands: Record<string, Response> = {
        close_splashscreen: { result: null },
        // The game list's pattern presets, a few per category (`db::game_patterns`).
        list_game_patterns: {
            result: [
                {
                    id: "whiteIqp",
                    category: "pawnStructure",
                    pattern: {
                        whitePawns: {
                            required: ["d4"],
                            forbidden: ["c2", "c3", "c4", "c5", "c6", "c7", "e2", "e3", "e4"],
                        },
                        blackPawns: { required: [], forbidden: ["c7", "c6", "d7", "d6"] },
                        white: {},
                        black: {},
                        pawnsOnBothWings: false,
                        minPlies: 10,
                    },
                },
                { id: "whiteIqpBreakVsE6", category: "pawnStructure" },
                {
                    id: "carlsbad",
                    category: "pawnStructure",
                    pattern: {
                        whitePawns: { required: ["d4", "e3"], forbidden: ["c2", "c3"] },
                        blackPawns: { required: ["c6", "d5"], forbidden: ["e7", "e6"] },
                        white: {},
                        black: {},
                        pawnsOnBothWings: false,
                        minPlies: 10,
                    },
                },
                {
                    id: "rookEnding",
                    category: "endgame",
                    pattern: {
                        whitePawns: { required: [], forbidden: [] },
                        blackPawns: { required: [], forbidden: [] },
                        white: {
                            queens: { min: 0, max: 0 },
                            rooks: { min: 1, max: 1 },
                            bishops: { min: 0, max: 0 },
                            knights: { min: 0, max: 0 },
                        },
                        black: {
                            queens: { min: 0, max: 0 },
                            rooks: { min: 1, max: 1 },
                            bishops: { min: 0, max: 0 },
                            knights: { min: 0, max: 0 },
                        },
                        pawnsOnBothWings: false,
                        minPlies: 6,
                    },
                },
                { id: "knightVsBishop", category: "endgame" },
                { id: "checkmate", category: "gameEvent" },
                { id: "smotheredMate", category: "gameEvent" },
                { id: "oppositeSideCastling", category: "castling" },
            ],
        },
        index_game_patterns: { result: { indexed: 0, status: "nothing" } },
        review_cache_reconcile_source: {
            result: { pending: [], counts: { reviewed: 0, failed: 0 } },
        },
        review_cache_prune_sources: { result: { reviewed: 0, failed: 0 } },
        review_cache_get_analysis: { result: null },
        review_cache_put_analysis: { result: null },
        review_cache_put_game_summary: { result: { reviewed: 0, failed: 0 } },
        review_cache_report_invalid: { result: null },
        review_cache_query_reviewed_window: { result: { rows: [], cut: false } },
        review_cache_lookup_by_analysis_key: { result: { rows: [], cut: false } },
        notebook_list_entries: {
            result: {
                entries: [],
                total: 0,
                counts: {
                    principles: 0,
                    lessons: 0,
                    notes: 0,
                    coachNotes: 0,
                    gameNotes: 0,
                    procedures: 0,
                },
                focusCount: 0,
                groups: [],
                latestBackupDate: null,
            },
        },
        notebook_create_entry: {
            result: {
                id: "entry-created",
                kind: "principle",
                writer: "user",
                title: "New entry",
                body: "",
                group: null,
                source: null,
                inFocus: false,
                archived: false,
                positionFen: null,
                orientation: null,
                lineSan: [],
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_update_entry: {
            result: {
                id: "entry-updated",
                kind: "principle",
                writer: "user",
                title: "Updated entry",
                body: "",
                group: null,
                source: null,
                inFocus: false,
                archived: false,
                positionFen: null,
                orientation: null,
                lineSan: [],
                createdAt: 1700000000000,
                updatedAt: 1700000001000,
            },
        },
        notebook_set_entry_archived: {
            result: {
                id: "entry-archived",
                kind: "principle",
                writer: "user",
                title: "Archived entry",
                body: "",
                group: null,
                source: null,
                inFocus: false,
                archived: true,
                positionFen: null,
                orientation: null,
                lineSan: [],
                createdAt: 1700000000000,
                updatedAt: 1700000001000,
            },
        },
        notebook_set_principle_focus: {
            result: {
                id: "entry-focus",
                kind: "principle",
                writer: "user",
                title: "Focused entry",
                body: "",
                group: null,
                source: null,
                inFocus: true,
                archived: false,
                positionFen: null,
                orientation: null,
                lineSan: [],
                createdAt: 1700000000000,
                updatedAt: 1700000001000,
            },
        },
        notebook_delete_entry: { result: null },
        notebook_export_markdown: { result: null },
        notebook_damaged_status: { result: { restorableBackupDate: null } },
        notebook_restore_backup: { result: null },
        notebook_start_empty: { result: null },
        notebook_list_mistake_categories: {
            result: [
                { id: "cat-1", name: "Own candidate move missed", sortOrder: 0 },
                { id: "cat-2", name: "Opponent's candidate move missed", sortOrder: 1 },
                { id: "cat-3", name: "Calculation error", sortOrder: 2 },
                { id: "cat-4", name: "Evaluation error", sortOrder: 3 },
            ],
        },
        notebook_create_mistake_category: {
            result: { id: "cat-new", name: "Time trouble", sortOrder: 4 },
        },
        notebook_rename_mistake_category: {
            result: { id: "cat-1", name: "Renamed category", sortOrder: 0 },
        },
        notebook_reorder_mistake_categories: {
            result: [
                { id: "cat-1", name: "Own candidate move missed", sortOrder: 0 },
                { id: "cat-2", name: "Opponent's candidate move missed", sortOrder: 1 },
                { id: "cat-3", name: "Calculation error", sortOrder: 2 },
                { id: "cat-4", name: "Evaluation error", sortOrder: 3 },
            ],
        },
        notebook_delete_mistake_category: { result: null },
        notebook_get_game_note: { result: null },
        notebook_save_game_note: {
            result: {
                analysisKey: "0000000000000000000000000000000000000000000000000000000000000000",
                white: "?",
                black: "?",
                date: "",
                dateKey: null,
                result: "*",
                event: "",
                mainlinePlies: 1,
                startFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                orientation: "white",
                mainlineSan: ["e4"],
                conclusion: "Saved note",
                principleMarks: [],
                takeaways: [],
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_delete_game_note: { result: null },
        notebook_list_game_notes: {
            result: {
                notes: [],
                total: 0,
                counts: {
                    principles: 0,
                    lessons: 0,
                    notes: 0,
                    coachNotes: 0,
                    gameNotes: 0,
                    procedures: 0,
                },
                categories: [
                    { id: "cat-1", name: "Own candidate move missed", sortOrder: 0 },
                    { id: "cat-2", name: "Opponent's candidate move missed", sortOrder: 1 },
                    { id: "cat-3", name: "Calculation error", sortOrder: 2 },
                    { id: "cat-4", name: "Evaluation error", sortOrder: 3 },
                ],
                latestBackupDate: null,
            },
        },
        notebook_mistake_tally: {
            result: {
                window: "last10",
                timeClasses: [],
                totalNotesInWindow: 0,
                categories: [
                    { id: "cat-1", name: "Own candidate move missed", sortOrder: 0 },
                    { id: "cat-2", name: "Opponent's candidate move missed", sortOrder: 1 },
                    { id: "cat-3", name: "Calculation error", sortOrder: 2 },
                    { id: "cat-4", name: "Evaluation error", sortOrder: 3 },
                ],
                categoryTotals: [0, 0, 0, 0],
                uncategorizedTotal: 0,
                rows: [],
            },
        },
        notebook_principle_counts: { result: [] },
        notebook_get_training_plan: { result: { plan: null, setupDismissed: false } },
        notebook_dismiss_training_setup: { result: null },
        notebook_save_training_plan: {
            result: {
                goal: "",
                note: "",
                firstWeekday: 1,
                areas: [],
                weeklyQuestions: [],
                monthlyQuestions: [],
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_list_materials: {
            result: {
                materials: [],
                total: 0,
                kinds: [],
                areas: [],
                files: [],
                filesUnavailable: false,
            },
        },
        notebook_create_material: {
            result: {
                id: "mat-new",
                title: "Material",
                kind: null,
                areaId: null,
                location: null,
                note: "",
                source: null,
                series: null,
                status: null,
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_update_material: {
            result: {
                id: "mat-1",
                title: "Material",
                kind: null,
                areaId: null,
                location: null,
                note: "",
                source: null,
                series: null,
                status: null,
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_set_material_status: {
            result: {
                id: "mat-1",
                title: "Material",
                kind: null,
                areaId: null,
                location: null,
                note: "",
                source: null,
                series: null,
                status: "completed",
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_delete_material: { result: null },
        notebook_list_session_notes: { result: { notes: [], total: 0 } },
        notebook_create_session_note: {
            result: {
                id: "sn-new",
                date: "2026-11-29",
                minutes: 30,
                areaId: null,
                areaName: null,
                materialId: null,
                materialTitle: null,
                text: "",
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_update_session_note: {
            result: {
                id: "sn-1",
                date: "2026-11-29",
                minutes: 30,
                areaId: null,
                areaName: null,
                materialId: null,
                materialTitle: null,
                text: "",
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_delete_session_note: { result: null },
        notebook_training_minutes_summary: {
            result: {
                byArea: [],
                withoutAreaMinutes: 0,
                totalMinutes: 0,
                sessionCount: 0,
                doneTaskCount: 0,
            },
        },
        notebook_list_calendar: {
            result: { events: [], occurrences: [], tasks: [], trained: [], truncated: false },
        },
        // The automatic training log (#21): on, and nothing new to log when the page opens.
        notebook_get_auto_log: { result: { on: true, fastGames: false } },
        notebook_set_auto_log: { result: { on: false, fastGames: false } },
        notebook_log_pending_sessions: { result: { written: 0, complete: true } },
        // No online games are read and no time on own games is kept.
        notebook_played_games_since: { result: null },
        notebook_record_analysis_time: { result: 0 },
        notebook_log_account_training: { result: { written: 0, complete: true } },
        notebook_lesson_training_items: { result: { items: [], groups: [] } },
        notebook_create_tasks: {
            result: [
                {
                    id: "task-1",
                    date: "2026-11-29",
                    title: "Tactics",
                    minutes: null,
                    areaId: null,
                    areaName: null,
                    materialId: null,
                    materialTitle: null,
                    done: false,
                    comment: "",
                    seriesId: null,
                    createdAt: 1700000000000,
                    updatedAt: 1700000000000,
                },
            ],
        },
        notebook_update_task: {
            result: {
                id: "task-1",
                date: "2026-11-29",
                title: "Tactics",
                minutes: null,
                areaId: null,
                areaName: null,
                materialId: null,
                materialTitle: null,
                done: false,
                comment: "",
                seriesId: null,
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_set_task_done: {
            result: {
                id: "task-1",
                date: "2026-11-29",
                title: "Tactics",
                minutes: null,
                areaId: null,
                areaName: null,
                materialId: null,
                materialTitle: null,
                done: false,
                comment: "",
                seriesId: null,
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_set_task_comment: {
            result: {
                id: "task-1",
                date: "2026-11-29",
                title: "Tactics",
                minutes: null,
                areaId: null,
                areaName: null,
                materialId: null,
                materialTitle: null,
                done: false,
                comment: "",
                seriesId: null,
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_delete_task: { result: null },
        notebook_create_event: {
            result: {
                id: "event-1",
                kind: "tournament",
                title: "Open",
                startDate: "2026-11-29",
                endDate: "2026-11-29",
                startTime: null,
                endTime: null,
                location: "",
                note: "",
                repeatWeekly: false,
                repeatUntil: null,
                skippedDays: [],
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_update_event: {
            result: {
                id: "event-1",
                kind: "tournament",
                title: "Open",
                startDate: "2026-11-29",
                endDate: "2026-11-29",
                startTime: null,
                endTime: null,
                location: "",
                note: "",
                repeatWeekly: false,
                repeatUntil: null,
                skippedDays: [],
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_skip_event_day: { result: null },
        notebook_delete_event: { result: null },
        notebook_export_calendar: { result: null },
        notebook_training_review_offer_facts: {
            result: {
                planExists: false,
                firstWeekday: 1,
                newestWeeklyEndDate: null,
                newestMonthlyEndDate: null,
                hasWeekSessionNote: false,
                hasMonthSessionNote: false,
            },
        },
        notebook_create_training_review: {
            result: {
                id: "rev-1",
                periodKind: "week",
                startDate: "2026-11-16",
                endDate: "2026-11-22",
                answers: [],
                ratings: [],
                factsJson: null,
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_skip_training_review: { result: null },
        notebook_update_training_review: {
            result: {
                id: "rev-1",
                periodKind: "week",
                startDate: "2026-11-16",
                endDate: "2026-11-22",
                answers: [],
                ratings: [],
                factsJson: null,
                createdAt: 1700000000000,
                updatedAt: 1700000000000,
            },
        },
        notebook_delete_training_review: { result: null },
        notebook_list_training_reviews: { result: { reviews: [], total: 0 } },
        notebook_get_training_review: { error: "notFound" },
        notebook_earlier_monthly_ratings: { result: [] },
        notebook_game_note_facts_summary: {
            result: {
                noteCount: 0,
                takeawaysByCategory: [],
                principlesKept: 0,
                principlesBroken: 0,
            },
        },
        notebook_list_coach_changes: { result: [] },
        notebook_undo_coach_change: { result: null },
        revoke_legacy_lichess_token: { result: "revoked" },
        cancel_native_read: { result: null },
        reconcile_startup_path_owners: { result: null },
        reconcile_engine_attachments: { result: null },
        pending_engine_completions: { result: [] },
        acknowledge_engine_completion: { result: null },
        pending_account_completions: { result: [] },
        acknowledge_account_completion: { result: null },
        admit_engine_binary: { result: null },
        retire_engine_completion: { result: null },
        list_lichess_accounts: { result: [] },
        chessriddle_account: { error: "unavailable" },
        waiting_chessriddle_sign_in: { result: null },
        cancel_sign_in: { result: null },
        chessriddle_training_available: { result: false },
        chessriddle_training_settings: { error: "updateRequired" },
        chessriddle_training_motifs: { result: [] },
        chessriddle_open_page: { result: null },
        open_external_url: { result: null },
        print_webview: { result: null },
        set_spell_check: { result: "applied" },
        close_settled_window: { result: null },
        library_sync_snapshot: {
            result: {
                workspace: { id: { id: "files-workspace" }, kind: "fileWorkspace" },
                revision: 1,
                available: false,
                active: false,
                state: { status: "off" },
                files: [],
                remoteFiles: [],
            },
        },
        library_sync_turn_on: {
            result: {
                workspace: { id: { id: "files-workspace" }, kind: "fileWorkspace" },
                revision: 2,
                available: true,
                active: true,
                state: { status: "syncing", done: 0, total: 0 },
                files: [],
                remoteFiles: [],
            },
        },
        library_sync_turn_off: {
            result: {
                workspace: { id: { id: "files-workspace" }, kind: "fileWorkspace" },
                revision: 3,
                available: false,
                active: false,
                state: { status: "off" },
                files: [],
                remoteFiles: [],
            },
        },
        library_sync_set_file_selected: {
            result: {
                workspace: { id: { id: "files-workspace" }, kind: "fileWorkspace" },
                revision: 4,
                available: true,
                active: true,
                state: { status: "synced" },
                files: [],
                remoteFiles: [],
            },
        },
        library_sync_now: {
            result: {
                workspace: { id: { id: "files-workspace" }, kind: "fileWorkspace" },
                revision: 5,
                available: true,
                active: true,
                state: { status: "synced" },
                files: [],
                remoteFiles: [],
            },
        },
        get_puzzle_workspace: {
            result: {
                root: { id: { id: "puzzle-root" }, kind: "puzzleRoot" },
                displayName: "E2E puzzles",
            },
        },
        load_practice_deck: { result: { epoch: "e2e-practice-epoch", deck: null } },
        practice_epoch: { result: { epoch: "e2e-practice-epoch", legacySuperseded: false } },
        record_practice_review: { result: 1 },
        sync_practice_positions: { result: 1 },
        reset_practice_deck: { result: 1 },
        load_practice_reviews: { result: { entries: [], nextCursor: null } },
        acknowledge_practice_orphans: { result: null },
        repair_practice_deck: { result: null },
        create_practice_file_deck: {
            result: { status: "created", epoch: "e2e-practice-file-epoch" },
        },
        list_practice_decks: { result: { decks: [], fileDecks: [], anomalies: [] } },
        list_unsaved_games: { result: { records: [], skipped: [], omitted: 0 } },
        remove_unsaved_game: { result: null },
        clear_unsaved_games: { result: [] },
        write_workspace_session_leaf: { result: null },
        read_workspace_session_fixed: {
            result: { workspace: { kind: "absent" }, pageTabs: { kind: "absent" } },
        },
        read_workspace_session_leaves: { result: [] },
        list_workspace_session_names: { result: { names: [], omitted: 0 } },
        remove_workspace_session_leaf: { result: null },
        quarantine_workspace_session_leaves: { result: { bucket: null, moved: [], failed: [] } },
        clear_workspace_session: { result: [] },
        get_database_workspace: {
            result: {
                root: { id: { id: "database-root" }, kind: "databaseRoot" },
                displayName: "Databases",
            },
        },
        get_database_folder_status: {
            result: { displayName: "Databases", isDefault: true },
        },
        issue_database_workspace: {
            result: {
                status: "activated",
                descriptor: {
                    root: { id: { id: "database-root" }, kind: "databaseRoot" },
                    displayName: "Databases",
                },
            },
        },
        restore_database_workspace: {
            result: {
                status: "activated",
                descriptor: {
                    root: { id: { id: "database-root" }, kind: "databaseRoot" },
                    displayName: "Databases",
                },
            },
        },
        get_engine_workspace: {
            result: {
                root: { id: { id: "engine-root" }, kind: "engineRoot" },
                displayName: "Engines",
            },
        },
        get_engine_folder_status: {
            result: { displayName: "Engines", isDefault: true },
        },
        issue_engine_workspace: {
            result: {
                status: "activated",
                descriptor: {
                    root: { id: { id: "engine-root" }, kind: "engineRoot" },
                    displayName: "Engines",
                },
            },
        },
        restore_engine_workspace: {
            result: {
                status: "activated",
                descriptor: {
                    root: { id: { id: "engine-root" }, kind: "engineRoot" },
                    displayName: "Engines",
                },
            },
        },
        get_puzzle_folder_status: {
            result: { displayName: "E2E puzzles", isDefault: true },
        },
        issue_puzzle_workspace: {
            result: {
                status: "activated",
                descriptor: {
                    root: { id: { id: "puzzle-root" }, kind: "puzzleRoot" },
                    displayName: "Puzzles",
                },
            },
        },
        restore_puzzle_workspace: {
            result: {
                status: "activated",
                descriptor: {
                    root: { id: { id: "puzzle-root" }, kind: "puzzleRoot" },
                    displayName: "Puzzles",
                },
            },
        },
        apply_folder_switch: {
            result: { displayName: "Databases", isDefault: true },
        },
        cancel_folder_switch: { result: null },
        get_file_folder_status: {
            result: { displayName: "PGN", isDefault: true },
        },
        get_default_file_workspace: {
            result: {
                handle: defaultFileWorkspace,
                displayName: "PGN",
                availability: "available",
            },
        },
        list_file_workspace: { result: { entries: [], unread: [] } },
        list_workspace_trash: { result: { items: [], olderCount: 0, cursor: null } },
        open_database_workspace: { result: null },
        open_engine_workspace: { result: null },
        open_puzzle_workspace: { result: null },
        open_file_workspace: { result: null },
        list_workspace_databases: { result: { entries: [], folders: [], unread: [] } },
        linked_collections_supported: { result: false },
        collection_for_database: { result: null },
        linked_games_newest_first: { result: null },
        resolve_linked_game: { result: null },
        infer_game_orientation: { result: null },
        cancel_conversion: { result: true },
        release_conversion: { result: null },
        // As the command answers a line without a named position: `Error::NoOpeningFound`. Written
        // inline: the bootstrap runs in the page and cannot reach module-scope values.
        get_opening_from_fens: {
            error: {
                tag: "backend-error",
                category: "missing-resource",
                message: "No opening found",
            },
        },
        search_positions_stats: { result: [] },
        search_positions_counts: { result: [] },
        list_puzzle_databases: { result: { databases: [], unusable: [] } },
        kill_engines: { result: null },
        kill_engine: { result: null },
        // The Coach is off unless a scenario turns it on. Release builds have it since 2026-11-24;
        // the default stays off so the snapshots of every other scenario stay without it.
        coach_available: { result: false },
        coach_connection_handles: { result: [] },
        coach_conversations_list: { result: [] },
        coach_conversation_read: { error: "notFound" },
        coach_conversation_save: { result: null },
        coach_conversation_rename: { result: null },
        coach_conversation_delete: { result: true },
        // The Coach voice: nothing installed, so an answer's speaker button offers the downloads.
        speech_installed: { result: [] },
        speech_detect_language: { result: null },
        speech_playback_control: { result: false },
        voice_input_start: { result: null },
        voice_input_stop: { result: false },
        voice_input_cancel: { result: false },
        personal_turn: { result: { type: "completed", text: "", segments: [] } },
        scoresheet_pick_photos: { result: { photos: [], skipped: 0, failed: 0 } },
        scoresheet_paste_photo: { error: "clipboardEmpty" },
        read_clipboard_game: { result: { kind: "empty" } },
        scoresheet_take_dropped_photos: { error: "notFound" },
        scoresheet_read: { error: "scoresheetUnreadable" },
        // Notes import (Coach 5a): a closed picker, unless a scenario scripts a document.
        coach_pick_document: { error: "cancelled" },
        coach_attach_material_file: { error: "cancelled" },
        coach_choose_material_file: { error: "cancelled" },
        coach_attach_chosen_material_file: { error: "notFound" },
        coach_discard_chosen_material_file: { result: null },
        coach_remove_material_file: { result: null },
        coach_read_material_file: { error: "notFound" },
        coach_save_material_text: { error: "notFound" },
        coach_import_part: { error: "unavailable" },
        coach_import_compare: { error: "unavailable" },
        notebook_import_check: { error: "unavailable" },
        notebook_import_save: { error: "unavailable" },
        // Game notes from annotated games (Coach 5b): unavailable unless a scenario scripts them.
        coach_read_game_note: { error: "unavailable" },
        notebook_game_notes_exist: { error: "unavailable" },
        notebook_save_game_notes: { error: "unavailable" },
        get_engine_config: { result: { name: "E2E Stockfish", options: [] } },
        stop_engine: { result: false },
        release_engine_search: { result: null },
        abort_game: { result: null },
        "plugin:app|version": { result: "0.0.0-e2e" },
        "plugin:app|tauri_version": { result: "2.10.0" },
        "plugin:cli|cli_matches": { result: { args: { file: { occurrences: 0, value: null } } } },
        "plugin:fs|exists": { result: true },
        "plugin:log|log": { result: null },
        "plugin:event|listen": { result: 1 },
        "plugin:event|unlisten": { result: null },
        "plugin:menu|new": { result: [1, "e2e-menu"] },
        "plugin:menu|set_as_app_menu": { result: null },
        "plugin:window|set_decorations": { result: null },
        "plugin:window|is_maximized": { result: false },
        "plugin:window|is_fullscreen": { result: false },
        // Production pair: close emits `tauri://close-requested` when a JS listener exists;
        // destroy is recorded and does not re-emit the close request. This Linux page quits through
        // `close_settled_window` and only falls back to destroy.
        "plugin:window|close": { result: null },
        "plugin:window|destroy": { result: null },
    };

    const state = {
        commands: {} as Record<string, Response>,
        invocations: [] as { command: string; args: Record<string, unknown> }[],
        settledSearches: [] as MockEngineSearchState["settled"],
        stops: [] as MockEngineSearchState["stops"],
    };

    // The games of each listed file: what `count_pgn_games` answers unless the scenario scripts it.
    // A later scenario without a listing leaves the files as they were listed.
    const listedGameCounts = new Map<string, number>();
    type ListedFile = { handle?: unknown; gameCount?: number | null; children?: ListedFile[] };
    const rememberListedGames = (listing: unknown) => {
        const listed = (listing as { entries?: ListedFile[] } | null | undefined)?.entries;
        if (!listed) return;
        listedGameCounts.clear();
        const remember = (files: ListedFile[]) => {
            for (const file of files) {
                if (typeof file.gameCount === "number")
                    listedGameCounts.set(JSON.stringify(file.handle), file.gameCount);
                remember(file.children ?? []);
            }
        };
        remember(listed);
    };

    // The window asks for the engines' results (`src/platform/bestMoves.ts`); a test sends one as
    // it sends an event. The newest request is the page's, and results wait for it.
    const engineResults: unknown[] = [];
    let answerEngineResults: ((results: unknown[]) => void) | null = null;
    const handOutEngineResults = () => {
        if (!answerEngineResults || engineResults.length === 0) return;
        answerEngineResults(engineResults.splice(0));
        answerEngineResults = null;
    };

    const emit = (event: string, payload: unknown) => {
        if (event === "best-moves-payload") {
            engineResults.push(payload);
            handOutEngineResults();
            return;
        }
        for (const listener of listeners.filter((entry) => entry.event === event)) {
            callbacks.get(listener.callback)?.({ event, id: 1, payload });
        }
    };

    // This is fixture-native state, kept apart from all three product owner values. A page
    // reload exercises real renderer startup and receipt application without reseeding it.
    const completionKey = "__E2E_ENGINE_COMPLETIONS__";
    const readCompletions = (): EngineCompletion[] =>
        JSON.parse(sessionStorage.getItem(completionKey) ?? "[]");
    const writeCompletions = (records: EngineCompletion[]) =>
        sessionStorage.setItem(completionKey, JSON.stringify(records));
    // Delayed workflow replies belong to their prepared download ticket until settlement.
    const pendingInstalls = new Map<string, () => void>();
    // Held calls by command, oldest first: several calls of one command can wait at a time.
    const pendingHolds = new Map<string, (() => void)[]>();
    const accountCompletionKey = "__E2E_ACCOUNT_COMPLETIONS__";
    const readAccountCompletions = (): AccountCompletion[] =>
        JSON.parse(sessionStorage.getItem(accountCompletionKey) ?? "[]");
    const writeAccountCompletions = (records: AccountCompletion[]) =>
        sessionStorage.setItem(accountCompletionKey, JSON.stringify(records));
    const scoresheetPhotoStoreKey = "__E2E_SCORESHEET_PHOTOS__";
    const readStoredPhotosMap = (): Record<string, string> =>
        JSON.parse(sessionStorage.getItem(scoresheetPhotoStoreKey) ?? "{}");
    const writeStoredPhotosMap = (map: Record<string, string>) =>
        sessionStorage.setItem(scoresheetPhotoStoreKey, JSON.stringify(map));
    const hashPhotoDataUrl = (value: string): string => {
        let h1 = 0xdeadbeef;
        let h2 = 0x41c6ce57;
        for (let i = 0; i < value.length; i += 1) {
            const ch = value.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 2654435761);
            h2 = Math.imul(h2 ^ ch, 1597334677);
        }
        const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
        const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
        const lenHex = (value.length >>> 0).toString(16).padStart(8, "0");
        return (part1 + part2 + lenHex).repeat(3).slice(0, 64);
    };

    const invoke = async (command: string, args: Record<string, unknown> = {}) => {
        state.invocations.push({ command, args });
        if (command === "prepare_native_read") return `e2e-native-read-${nextNativeTicket++}`;
        if (command === "prepare_conversion" && !state.commands[command])
            return `e2e-conversion-${nextNativeTicket++}`;
        if (command === "prepare_engine_search") return `e2e-engine-search-${nextNativeTicket++}`;
        if (command === "scoresheet_store_photos" && !state.commands[command]) {
            const photos = Array.isArray(args.photos) ? (args.photos as string[]) : [];
            const stored = readStoredPhotosMap();
            const ids = photos.map((dataUrl) => {
                const id = hashPhotoDataUrl(String(dataUrl));
                stored[id] = String(dataUrl);
                return id;
            });
            writeStoredPhotosMap(stored);
            return ids;
        }
        if (command === "scoresheet_read_photos" && !state.commands[command]) {
            const ids = Array.isArray(args.ids) ? (args.ids as string[]) : [];
            const stored = readStoredPhotosMap();
            return ids.map((id) => {
                const dataUrl = stored[String(id)];
                return dataUrl ? { status: "ok", dataUrl } : { status: "missing" };
            });
        }
        if (command === "plugin:event|listen") {
            const callback = args.handler;
            if (typeof callback === "number")
                listeners.push({ event: String(args.event), callback });
        }

        // Native searches stay pending for their lifetime; scenarios can still script a response.
        if (command === "get_best_moves" && !state.commands[command]) {
            return new Promise<null>((_resolve, reject) => {
                const key = actorKey(args.id, args.tab);
                const predecessor = actors.get(key);
                if (predecessor) cancelSearch(predecessor);
                actors.set(key, { owner: args.generation, pending: { reject } });
            }).catch((error: ErrorPayload) => {
                state.settledSearches.push({
                    generation: args.generation,
                    outcome: error.category === "cancellation" ? "cancelled" : "failed",
                    error,
                });
                throw error;
            });
        }

        if (command === "next_best_moves") {
            return new Promise((resolve) => {
                answerEngineResults = resolve;
                handOutEngineResults();
            });
        }

        if (command === "count_pgn_games" && !state.commands[command]) {
            const count = listedGameCounts.get(JSON.stringify(args.file));
            if (count !== undefined) return count;
        }

        const response = state.commands[command] ?? defaultCommands[command];
        if (!response) {
            throw new Error(`Unexpected Tauri IPC command: ${command}`);
        }
        if (response.hold) {
            await new Promise<void>((resolve) => {
                pendingHolds.set(command, [...(pendingHolds.get(command) ?? []), resolve]);
            });
        } else if (response.delay) {
            if (command === "install_engine_workflow") {
                const ticket = String(args.jobId);
                try {
                    await new Promise<void>((resolve, reject) => {
                        const timer = window.setTimeout(resolve, response.delay);
                        pendingInstalls.set(ticket, () => {
                            window.clearTimeout(timer);
                            reject({
                                tag: "backend-error",
                                category: "cancellation",
                                message: "Cancellation",
                            });
                        });
                    });
                } finally {
                    pendingInstalls.delete(ticket);
                }
            } else {
                await new Promise((resolve) => window.setTimeout(resolve, response.delay));
            }
        }
        const outcome = response.outcomes?.shift();
        const failure = outcome
            ? "error" in outcome
                ? outcome
                : undefined
            : "error" in response
              ? response
              : undefined;
        if (failure) {
            if (typeof failure.error === "string") throw new Error(failure.error);
            throw failure.error;
        }
        if (outcome && !("error" in outcome)) {
            if (command === "list_file_workspace") rememberListedGames(outcome.result);
            return outcome.result;
        }
        if (response.gameList && (command === "get_games" || command === "get_game_position")) {
            const options =
                (
                    args.query as {
                        options?: {
                            sort?: string;
                            direction?: string;
                            page?: number | null;
                            pageSize?: number | null;
                            skipCount?: boolean;
                        };
                    } | null
                )?.options ?? {};
            const sort = options.sort ?? "id";
            const sign = (options.direction ?? "desc") === "asc" ? 1 : -1;
            const key = (game: NormalizedGame) =>
                sort === "date"
                    ? (game.date ?? "")
                    : sort === "white"
                      ? game.white
                      : sort === "event"
                        ? (game.event ?? "")
                        : game.id;
            const rows = [...response.gameList].sort((left, right) => {
                const a = key(left);
                const b = key(right);
                return sign * ((a < b ? -1 : a > b ? 1 : 0) || left.id - right.id);
            });
            if (command === "get_game_position") {
                const index = rows.findIndex((game) => game.id === args.gameId);
                return index < 0 ? null : index + 1;
            }
            // Without a page size the native list answers every game.
            const size = options.pageSize ?? rows.length;
            const page = options.page ?? 1;
            return {
                data: rows.slice((page - 1) * size, page * size),
                count: options.skipCount ? null : rows.length,
            };
        }
        if (command === "delete_db_game") {
            for (const entry of Object.values(state.commands)) {
                if (entry.gameList) {
                    entry.gameList = entry.gameList.filter((game) => game.id !== args.gameId);
                }
            }
        }
        if (command === "write_db_game_headers") {
            // The saved event and date show in every list of the game.
            const headers = args.headers as { event?: string | null; date?: string | null };
            for (const entry of Object.values(state.commands)) {
                for (const game of entry.gameList ?? []) {
                    if (game.id !== args.gameId) continue;
                    if (headers.event != null) game.event = headers.event;
                    if (headers.date != null) game.date = headers.date;
                }
            }
        }
        if (command === "get_games" && response.lastGames) {
            const query = args.query as {
                player1?: unknown;
                sides?: unknown;
                options?: { sort?: unknown; direction?: unknown; pageSize?: unknown };
            } | null;
            if (
                query != null &&
                query.player1 != null &&
                query.sides === "Any" &&
                query.options?.sort === "newest" &&
                query.options?.direction === "desc" &&
                query.options?.pageSize === 10
            ) {
                return response.lastGames;
            }
        }
        if (response.byDatabase) {
            const database = (args.file as { id?: { id?: string } } | undefined)?.id?.id;
            if (database !== undefined && database in response.byDatabase) {
                return response.byDatabase[database];
            }
        }
        if (command === "get_tournaments") {
            // The native `id` filter: a stored tournament filter asks for its one edition.
            const id = (args.query as { id?: unknown } | null)?.id;
            const reply = response.result as { data?: { id: number }[] } | undefined;
            if (typeof id === "number" && Array.isArray(reply?.data)) {
                const data = reply.data.filter((event) => event.id === id);
                return { data, count: data.length };
            }
        }
        if (command === "get_public_lichess_json" && response.byRequestKind) {
            const kind = (args.request as { kind?: unknown } | null)?.kind;
            if (typeof kind === "string" && kind in response.byRequestKind)
                return response.byRequestKind[kind];
        }
        if (command === "get_db_game" && response.databaseGames) {
            const game = response.databaseGames.find((row) => row.id === args.gameId);
            return game ? { kind: "found", game } : { kind: "missing" };
        }
        if (command === "write_db_game") {
            const game = state.commands.get_db_game?.databaseGames?.find(
                (row) => row.id === args.gameId,
            );
            if (game) {
                const orientation = /\[Orientation "(white|black)"\]/.exec(String(args.pgn))?.[1];
                game.orientation = orientation as "white" | "black" | undefined;
                game.stamp = response.result as string;
            }
        }
        if (response.gameState)
            return {
                ...response.gameState,
                gameId: args.gameId,
                session: args.expectedSession ?? response.gameState.session,
            };
        if (response.pgnGames) {
            if (command === "read_games")
                return response.pgnGames.slice(Number(args.start), Number(args.end) + 1);
            if (command === "read_game") return response.pgnGames[Number(args.n)];
        }
        if (response.calendar) {
            const { startDate, endDate } = args.query as CalendarRangeQuery;
            const asked = ({ date }: { date: string }) => date >= startDate && date <= endDate;
            return {
                ...response.calendar,
                tasks: response.calendar.tasks.filter(asked),
                trained: response.calendar.trained.filter(asked),
            };
        }
        if (response.pgnTokens || response.lexUnknown) {
            const known = response.pgnTokens?.[String(args.pgn)];
            if (known || !response.lexUnknown) return known;
            const text = String(args.pgn);
            const tokens: unknown[] = [];
            let at = 0;
            while (at < text.length) {
                const rest = text.slice(at);
                const space = /^\s+/.exec(rest);
                if (space) {
                    at += space[0].length;
                    continue;
                }
                const header = /^\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]/.exec(rest);
                if (header) {
                    const value = header[2].replace(/\\(.)/g, "$1");
                    tokens.push({ type: "Header", value: { tag: header[1], value } });
                    at += header[0].length;
                    continue;
                }
                if (rest[0] === "{") {
                    // An unclosed comment runs to the end of the text.
                    const close = rest.indexOf("}");
                    const end = close === -1 ? rest.length : close;
                    tokens.push({ type: "Comment", value: rest.slice(1, end).trim() });
                    at += end + 1;
                    continue;
                }
                if (rest[0] === "(" || rest[0] === ")") {
                    tokens.push({ type: rest[0] === "(" ? "ParenOpen" : "ParenClose" });
                    at += 1;
                    continue;
                }
                if (rest[0] === "}") {
                    // A stray closing brace is no token.
                    at += 1;
                    continue;
                }
                const word = /^[^\s(){}]+/.exec(rest)![0];
                at += word.length;
                if (/^\$\d+$/.test(word)) tokens.push({ type: "Nag", value: word });
                else if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(word))
                    tokens.push({ type: "Outcome", value: word });
                else {
                    const san = word.replace(/^\d+\.(\.\.)?/, "");
                    if (san) tokens.push({ type: "San", value: san });
                }
            }
            return tokens;
        }
        let retainedSearch = false;
        if (command === "kill_engines") {
            for (const [key, actor] of actors) {
                if (!key.endsWith(`\u0000${String(args.tab)}`)) continue;
                cancelSearch(actor);
                actors.delete(key);
            }
        } else {
            const key = actorKey(args.engine, args.tab);
            const actor = actors.get(key);
            if (
                actor &&
                (command === "kill_engine" ||
                    (command === "release_engine_search" && args.generation === actor.owner))
            ) {
                cancelSearch(actor);
                actors.delete(key);
            } else if (actor && command === "stop_engine" && args.generation === actor.owner) {
                retainedSearch = true;
                cancelSearch(actor);
            }
        }
        const result =
            command === "stop_engine" && !state.commands[command]
                ? retainedSearch
                : response.results?.length
                  ? response.results.shift()
                  : response.result;
        if (command === "list_file_workspace") rememberListedGames(result);
        if (command === "cancel_download" && result === true) {
            pendingInstalls.get(String(args.id))?.();
        }
        if (command === "pending_engine_completions" && !state.commands[command])
            return readCompletions();
        if (command === "pending_account_completions" && !state.commands[command])
            return readAccountCompletions();
        if (
            command === "import_account_games" &&
            result &&
            typeof result === "object" &&
            "id" in result
        ) {
            const retained = readAccountCompletions();
            if (!retained.some((entry) => entry?.id === result.id))
                writeAccountCompletions([...retained, result as AccountCompletion]);
        }
        if (command === "acknowledge_account_completion" && !state.commands[command]) {
            writeAccountCompletions(
                readAccountCompletions().filter(
                    (entry) => entry.id !== args.id || entry.deletionPending,
                ),
            );
        }
        if (command === "install_engine_workflow" && response.engineInstall) {
            const records = readCompletions();
            const existing = records.find((record) => record.id === args.id);
            if (existing) return existing;
            const completion: EngineCompletion = {
                id: String(args.id),
                request: args.request as EngineInstallRequest,
                outcome: { state: "succeeded", result: result as InstalledEngineResult },
                retired: false,
            };
            writeCompletions([...records, completion]);
            return completion;
        }
        if (command === "acknowledge_engine_completion")
            writeCompletions(readCompletions().filter((record) => record.id !== args.id));
        if (command === "retire_engine_completion")
            writeCompletions(
                readCompletions().map((record) =>
                    record.id === args.id ? { ...record, retired: true } : record,
                ),
            );
        if (command === "stop_engine") {
            state.stops.push({
                engine: args.engine,
                tab: args.tab,
                generation: args.generation,
                result,
            });
        }
        if (command === "plugin:window|close") emit("tauri://close-requested", null);
        // Profile mounts Coach notes and Procedures together; a static list of one kind
        // must not paint into the other. Rewrite total only when rows were dropped so a
        // `{ entries: [], total: 1 }` "has notes" probe stays a probe.
        if (
            command === "notebook_list_entries" &&
            result &&
            typeof result === "object" &&
            "entries" in result &&
            Array.isArray((result as { entries: unknown }).entries)
        ) {
            const listed = result as { entries: unknown[]; total?: unknown };
            const kind = (args.query as { kind?: unknown } | undefined)?.kind;
            if (
                typeof kind === "string" &&
                listed.entries.length > 0 &&
                listed.entries.every(
                    (entry) =>
                        entry != null &&
                        typeof entry === "object" &&
                        typeof (entry as { kind?: unknown }).kind === "string",
                )
            ) {
                const entries = listed.entries.filter(
                    (entry) => (entry as { kind: string }).kind === kind,
                );
                if (entries.length !== listed.entries.length) {
                    return { ...listed, entries, total: entries.length };
                }
            }
        }
        return result;
    };

    Object.assign(window, {
        __E2E_TAURI__: {
            configure(scenario: MockScenario) {
                state.commands = scenario.commands ?? {};
                const listing = state.commands.list_file_workspace;
                const first = listing?.outcomes?.[0] ?? { result: listing?.results?.[0] };
                rememberListedGames(("result" in first && first.result) || listing?.result);
            },
            /** Releases the held call `index` of `command` (by default the oldest). */
            release(command: string, index = 0) {
                const held = pendingHolds.get(command) ?? [];
                const resolve = held[index];
                if (!resolve) return false;
                held.splice(index, 1);
                if (held.length === 0) pendingHolds.delete(command);
                resolve();
                return true;
            },
            emit,
            failEngineSearch(engine: string, tab: string, generation: string, error: ErrorPayload) {
                const key = actorKey(engine, tab);
                const actor = actors.get(key);
                if (actor?.owner !== generation || !actor.pending) return false;
                actors.delete(key);
                actor.pending.reject(error);
                return true;
            },
            invocations: () => [...state.invocations],
            retainAccountCompletion(record: AccountCompletion) {
                const retained = readAccountCompletions();
                writeAccountCompletions([
                    ...retained.filter((entry) => entry.id !== record.id),
                    record,
                ]);
            },
            engineSearchState: (): MockEngineSearchState => ({
                pending: [...actors.values()]
                    .filter(({ pending }) => pending)
                    .map(({ owner }) => owner),
                settled: [...state.settledSearches],
                stops: [...state.stops],
            }),
        },
        __TAURI_OS_PLUGIN_INTERNALS__: {
            arch: "x86_64",
            eol: "\n",
            exe_extension: "",
            family: "unix",
            os_type: "linux",
            platform: "linux",
            version: "e2e",
        },
        __TAURI_EVENT_PLUGIN_INTERNALS__: {
            unregisterListener(event: string, callback: number) {
                const index = listeners.findIndex(
                    (entry) => entry.event === event && entry.callback === callback,
                );
                if (index >= 0) listeners.splice(index, 1);
            },
        },
        __TAURI_INTERNALS__: {
            metadata: {
                currentWindow: { label: "main" },
                currentWebview: { windowLabel: "main", label: "main" },
            },
            invoke,
            transformCallback(callback: (payload: unknown) => void, once = false) {
                const id = nextCallback++;
                callbacks.set(id, (payload) => {
                    callback(payload);
                    if (once) callbacks.delete(id);
                });
                return id;
            },
            unregisterCallback(id: number) {
                callbacks.delete(id);
            },
        },
    });
};

export const test = base.extend<{
    appLocale: string | undefined;
    /**
     * `false` (default): every fresh load starts all analysis tab kinds on the plain default
     * arrangement, so the shipped presets (data Felix tunes) never move unrelated specs.
     * `true`: seed no layout, so the app starts as on a real install (shipped presets, or the
     * carry-over from legacy keys a spec seeds), for specs that test exactly that.
     */
    shippedBoardLayouts: boolean;
    assertNoHorizontalOverflow: () => Promise<void>;
    /** Axe over the page; `exclude` names selectors a filed finding owns, never a blanket skip. */
    assertAccessible: (options?: { exclude?: string[] }) => Promise<void>;
    capture: (name: string) => Promise<void>;
    emitTauriEvent: (event: TauriEvent) => Promise<void>;
    mockScenario: (scenario: MockScenario) => Promise<void>;
}>({
    appLocale: [undefined, { option: true }],
    shippedBoardLayouts: [false, { option: true }],
    page: async ({ page, appLocale, shippedBoardLayouts }, use, testInfo) => {
        const failures: string[] = [];
        const allowedOrigin = new URL(
            (testInfo.project.use.baseURL as string | undefined) ?? "http://127.0.0.1:4173",
        ).origin;
        const fontScale = fontScaleByProject[testInfo.project.name] ?? 100;
        const colorScheme = testInfo.project.use.colorScheme ?? "light";
        const locale = appLocale ?? localeByProject[testInfo.project.name] ?? "en-US";

        await page.addInitScript(tauriBootstrap, filesWorkspaceFixture.defaultWorkspace);
        await page.addInitScript(
            ({ scale, scheme, locale, preserveKey, defaultLayout }) => {
                const preserveStorageOnce = sessionStorage.getItem(preserveKey) === "1";
                sessionStorage.removeItem(preserveKey);
                if (!preserveStorageOnce) {
                    localStorage.clear();
                    sessionStorage.clear();
                    localStorage.setItem("i18nextLng", locale);
                    localStorage.setItem("font-size", JSON.stringify(scale));
                    localStorage.setItem("mantine-color-scheme", scheme);
                    (window as { __e2eFreshStorage?: boolean }).__e2eFreshStorage = true;
                    if (defaultLayout !== null) {
                        const layout = { arrangement: defaultLayout, tabsHidden: false };
                        localStorage.setItem(
                            "analysis-board-layouts",
                            JSON.stringify({
                                version: 1,
                                kinds: { repertoire: layout, game: layout, preparation: layout },
                                saved: [],
                            }),
                        );
                    }
                }
                // Mantine slides a modal 30px into place. On a starved runner Playwright can
                // judge the sliding button stable, then press and release on different targets,
                // so the click is lost (CI run 44870465215). Modals appear in place instead, without
                // the slide and without the frames before it, which Mantine draws 30px too high
                // (CI run 53099936952).
                const instantModals = document.createElement("style");
                instantModals.textContent =
                    ".mantine-Modal-content { transition-duration: 0s !important; transform: translateY(0) !important; }";
                document.addEventListener(
                    "DOMContentLoaded",
                    () => document.head.append(instantModals),
                    { once: true },
                );
            },
            {
                scale: fontScale,
                scheme: colorScheme,
                locale,
                preserveKey: PRESERVE_STORAGE_ONCE_KEY,
                defaultLayout: shippedBoardLayouts ? null : DEFAULT_BOARD_ARRANGEMENT,
            },
        );
        await page.context().route("**/*", async (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== allowedOrigin) {
                failures.push(`Unexpected network request: ${url.href}`);
                await route.abort("blockedbyclient");
                return;
            }
            await route.continue();
        });
        page.on("console", (message) => {
            if (message.type() === "error") failures.push(`Console error: ${message.text()}`);
        });
        page.on("pageerror", (error) => failures.push(`Unhandled error: ${error.message}`));
        page.on("requestfailed", (request) => {
            const failure = localRequestFailure(request, allowedOrigin);
            if (failure !== null) failures.push(failure);
        });

        await use(page);

        if (failures.length > 0) {
            throw new Error(`Browser failures:\n${failures.join("\n")}`);
        }
    },

    mockScenario: async ({ page }, use) => {
        await use(async (scenario) => {
            await page.addInitScript((nextScenario) => {
                window.__E2E_TAURI__.configure(nextScenario);
            }, scenario);
        });
    },

    emitTauriEvent: async ({ page }, use) => {
        await use(async ({ event, payload }) => {
            await page.evaluate(
                ({ event: eventName, payload: eventPayload }) => {
                    window.__E2E_TAURI__.emit(eventName, eventPayload);
                },
                { event, payload },
            );
        });
    },

    assertNoHorizontalOverflow: async ({ page }, use) => {
        await use(async () => {
            const dimensions = await page.evaluate(() => ({
                width: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
                viewport: window.innerWidth,
            }));
            expect(
                dimensions.width,
                `horizontal overflow: ${dimensions.width}px > ${dimensions.viewport}px`,
            ).toBeLessThanOrEqual(dimensions.viewport);
        });
    },

    assertAccessible: async ({ page }, use) => {
        await use(async (options) => {
            // Axe samples computed colours, so a running background transition is read mid-way.
            await waitForTransitionsSettled(page);
            let builder = new AxeBuilder({ page })
                // The app owns these semantic/layout checks; no generic third-party exception is hidden.
                .withTags(["wcag2a", "wcag2aa", "wcag21aa"]);
            for (const selector of options?.exclude ?? []) builder = builder.exclude(selector);
            const results = await builder.analyze();
            expect(
                results.violations,
                results.violations
                    .map(
                        (violation) =>
                            `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
                    )
                    .join("\n"),
            ).toEqual([]);
        });
    },

    capture: async ({ page }, use, testInfo) => {
        await use(async (name) => {
            await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
        });
    },
});

export { expect };

declare global {
    interface Window {
        __TAURI_INTERNALS__: {
            invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
        __E2E_TAURI__: {
            configure(scenario: MockScenario): void;
            release(command: string, index?: number): boolean;
            emit(event: string, payload: unknown): void;
            invocations(): { command: string; args: Record<string, unknown> }[];
            retainAccountCompletion(record: AccountCompletion): void;
            engineSearchState(): MockEngineSearchState;
            failEngineSearch(
                engine: string,
                tab: string,
                generation: string,
                error: ErrorPayload,
            ): boolean;
        };
    }
}

/** A native game report as `analyze_game` returns it; IPC serializes the bigint counters as numbers. */
export type GameReportFixture = {
    positions: {
        best: {
            depth: number;
            multipv: number;
            nodes: number;
            nps: number;
            score: { value: { type: "cp" | "mate"; value: number }; wdl: null };
            sanMoves: string[];
            uciMoves: string[];
        }[];
        terminal: "checkmate" | "draw" | null;
        isSacrifice: boolean;
    }[];
    novelty:
        | { kind: "notRequested" | "notFound" | "unavailable" }
        | { kind: "found"; position: number };
};

/** The three native commands one game report needs: reservation, analysis, progress lookup. */
export function gameReportCommands(
    result: GameReportFixture,
): NonNullable<MockScenario["commands"]> {
    return {
        prepare_analysis: { result: "report_e2e-tab_operation" },
        analyze_game: { result },
        get_progress: { result: null },
    };
}

/** State-specific mock builders for the Library sync native commands. */
export function librarySyncCommands(overrides: {
    snapshot?: MockCommand;
    turnOn?: MockCommand;
    turnOff?: MockCommand;
    setFileSelected?: MockCommand;
    syncNow?: MockCommand;
    getRemote?: MockCommand;
    resolveConflict?: MockCommand;
    answerDatabaseFolder?: MockCommand;
}): NonNullable<MockScenario["commands"]> {
    return {
        ...(overrides.snapshot ? { library_sync_snapshot: overrides.snapshot } : {}),
        ...(overrides.turnOn ? { library_sync_turn_on: overrides.turnOn } : {}),
        ...(overrides.turnOff ? { library_sync_turn_off: overrides.turnOff } : {}),
        ...(overrides.setFileSelected
            ? { library_sync_set_file_selected: overrides.setFileSelected }
            : {}),
        ...(overrides.syncNow ? { library_sync_now: overrides.syncNow } : {}),
        ...(overrides.getRemote ? { library_sync_get_remote: overrides.getRemote } : {}),
        ...(overrides.resolveConflict
            ? { library_sync_resolve_conflict: overrides.resolveConflict }
            : {}),
        ...(overrides.answerDatabaseFolder
            ? { library_sync_answer_database_folder: overrides.answerDatabaseFolder }
            : {}),
    };
}

/**
 * A database game's content identifier as the app computes it (`computeGameContentId`): SHA-256
 * over its eight identifying fields.
 */
export async function gameContentId(game: {
    white: string;
    black: string;
    date: string | null;
    time: string | null;
    result: string;
    time_control: string | null;
    fen: string;
    moves: string;
}): Promise<string> {
    const crypto = await import("node:crypto");
    const payload = JSON.stringify([
        game.white,
        game.black,
        game.date,
        game.time,
        game.result,
        game.time_control,
        game.fen,
        game.moves,
    ]);
    return crypto.createHash("sha256").update(payload).digest("hex");
}

/** The training panels' narrow layout starts at 22rem, at the default 16px root font. */
const NARROW_TRAINING_PANEL_PX = 22 * 16;

/** Room above and below a move in a puzzle's running notation text (GameNotation.module.css). */
const PUZZLE_MOVE_ROOM_REM = 0.1875;

/**
 * The current move's fill or ring in a puzzle's running notation text keeps its room above and below
 * the move, clear of its piece symbol, the list's edge does not cut it off, and its row is no taller
 * than without that room, at small and large text sizes alike. A row with a bin (the training tree
 * while solving) cannot show the latter: the bin is taller than the line.
 */
export async function expectCurrentMoveFrameFits(notation: Locator) {
    const frames = await notation.locator('button[aria-current="true"]').evaluate((cell) => {
        const root = document.documentElement;
        const row = cell.closest<HTMLElement>("[data-notation-text]")!;
        const viewport = cell.closest(".mantine-ScrollArea-viewport")!;
        const rootFontSize = root.style.fontSize;
        const measured = ["50%", "90%", "100%", "200%"].map((textSize) => {
            root.style.fontSize = textSize;
            const box = cell.getBoundingClientRect();
            const text = cell.querySelector("span")!.getBoundingClientRect();
            const rowHeight = row.getBoundingClientRect().height;
            row.style.setProperty("--notation-move-padding", "0 4px");
            row.style.setProperty("--notation-move-margin", "0 0 0 -4px");
            const rowHeightWithoutRoom = row.getBoundingClientRect().height;
            row.style.removeProperty("--notation-move-padding");
            row.style.removeProperty("--notation-move-margin");
            return {
                textSize,
                above: text.top - box.top,
                below: box.bottom - text.bottom,
                belowViewportTop: box.top - viewport.getBoundingClientRect().top,
                growth: rowHeight - rowHeightWithoutRoom,
                rem: parseFloat(getComputedStyle(root).fontSize),
            };
        });
        root.style.fontSize = rootFontSize;
        return measured;
    });
    for (const frame of frames) {
        const detail = JSON.stringify(frame);
        expect(Math.abs(frame.above - PUZZLE_MOVE_ROOM_REM * frame.rem), detail).toBeLessThan(0.1);
        expect(Math.abs(frame.below - PUZZLE_MOVE_ROOM_REM * frame.rem), detail).toBeLessThan(0.1);
        expect(frame.belowViewportTop, detail).toBeGreaterThanOrEqual(0);
        expect(frame.growth, detail).toBeLessThan(0.1);
    }
}

/**
 * Narrows the window until the training panel is below its narrow limit while the board still
 * stands beside it, so the whole board area is wider than that limit.
 */
export async function narrowTrainingPanelBesideBoard(page: Page, panel: Locator) {
    await page.setViewportSize({ width: 700, height: 900 });
    const layout = page.locator('[data-board-layout="mosaic"]');
    await expect(layout).toBeVisible();
    const width = (locator: Locator) =>
        locator.evaluate((node) => node.getBoundingClientRect().width);
    await expect.poll(() => width(panel)).toBeLessThan(NARROW_TRAINING_PANEL_PX);
    expect(await width(layout)).toBeGreaterThan(NARROW_TRAINING_PANEL_PX);
}

/**
 * Stands in for a busy application: from now on, zero-delay timers do not run within the test, so
 * the focus check that follows a click (`src/utils/boardFocus.ts`) stays pending.
 */
export async function holdZeroDelayTimers(page: Page): Promise<void> {
    await page.evaluate(() => {
        const setTimer = window.setTimeout.bind(window);
        const patched = (run: TimerHandler, delay = 0, ...args: unknown[]) =>
            setTimer(run, delay === 0 ? 600_000 : delay, ...args);
        window.setTimeout = patched as typeof window.setTimeout;
    });
}

/** Narrows `container` to each width and checks that `button` stays inside it, its label whole. */
export async function expectButtonUncut(
    container: Locator,
    button: Locator,
    widths: readonly number[],
): Promise<void> {
    for (const width of widths) {
        await container.evaluate((element, px) => (element.style.width = `${px}px`), width);
        await assertButtonGlyphsUnclipped(button);
        const label = button.locator(".mantine-Button-label");
        expect(await label.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
        const [outer, inner] = [await container.boundingBox(), await button.boundingBox()];
        expect(inner!.x).toBeGreaterThanOrEqual(outer!.x);
        expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width);
    }
    await container.evaluate((element) => element.style.removeProperty("width"));
}

/**
 * Records what the open page copies, and returns a reader of the texts. The headless Chromium
 * refuses every clipboard write. Call it after the page has loaded.
 */
export async function recordClipboardWrites(page: Page): Promise<() => Promise<string[]>> {
    const copied = await page.evaluateHandle(() => {
        const texts: string[] = [];
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: { writeText: async (text: string) => void texts.push(text) },
        });
        return texts;
    });
    return () => copied.jsonValue();
}

/** Headless browsers report the focus for both windows at once; this says if the second has it. */
export async function setSecondWindowFocused(second: Page, focused: boolean) {
    await second.evaluate((value) => {
        document.hasFocus = () => value;
    }, focused);
}
