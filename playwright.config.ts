import { availableParallelism } from "node:os";
import { defineConfig, devices } from "@playwright/test";

const chromium = devices["Desktop Chrome"];

/**
 * Each project owns one high-value journey.  Together they cover the required
 * viewport, colour-scheme, and app-font-scale matrix without multiplying every
 * interaction by all twelve combinations.
 */
export default defineConfig({
    testDir: "./e2e",
    timeout: 45_000,
    expect: { timeout: 8_000 },
    fullyParallel: true, // Five green runs at workers 6 on 2026-09-30 with no snapshot changes.
    forbidOnly: true,
    retries: 0,
    // The container runs outside the agent's memory scope (docker daemon cgroup), so these workers do
    // not consume its budget. Timings under load average 64-90 from other sessions (wall s):
    // 4=[53.79,47.60,52.58,54.28,50.29]; 6=[36.73,44.12,40.86,37.77,39.31,43.78,43.36]; 10=[38.86].
    // Never more workers than CPUs: on the 4-vCPU CI runner six workers stretched every test (shard 2
    // at 4 CPUs: same 6.5-6.7 min wall time, slowest test 30.5 s at 6 workers vs 19.3 s at 4), so
    // long tests crossed the 45 s timeout (f-20261207-01, d-20261207-01).
    workers: Math.min(6, availableParallelism()),
    reporter: [
        ["list"],
        ["html", { outputFolder: "artifacts/frontend-audit/html", open: "never" }],
    ],
    outputDir: "artifacts/frontend-audit/test-results",
    use: {
        baseURL: "http://127.0.0.1:4173",
        trace: "on",
        screenshot: "on",
        video: "off",
    },
    snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}-{projectName}{ext}",
    projects: [
        {
            name: "guide",
            testMatch: /(?:^|\/)guide\.spec\.ts$/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "guide-narrow",
            testMatch: /(?:^|\/)guide\.spec\.ts$/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "guide-scaled",
            testMatch: /(?:^|\/)guide\.spec\.ts$/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "chessbase-guide",
            testMatch: /chessbase-guide\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "chessbase-guide-narrow",
            testMatch: /chessbase-guide\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "chessbase-guide-scaled",
            testMatch: /chessbase-guide\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "chessriddle-training",
            testMatch: /chessriddle-training\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "lesson-training",
            testMatch: /lesson-training\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "endgame-training",
            testMatch: /endgame-training\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "training-sessions",
            testMatch: /training-sessions\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "coordinates-training",
            testMatch: /coordinates-training\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "first-engine-install",
            testMatch: /first-engine-install\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "first-engine-install-narrow",
            testMatch: /first-engine-install\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "first-engine-install-scaled",
            testMatch: /first-engine-install\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "update-notice",
            testMatch: /update-notice\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "update-notice-narrow",
            testMatch: /update-notice\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "update-notice-scaled",
            testMatch: /update-notice\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "feedback-screenshot",
            testMatch: /feedback-screenshot\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK, which draws the captured page in its own way.
            name: "feedback-screenshot-webkit",
            testMatch: /feedback-screenshot\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1440, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "chessriddle-account",
            testMatch: /chessriddle-account\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
        },
        {
            name: "game-report",
            testMatch: /game-report\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "game-report-dark",
            testMatch: /game-report\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
        },
        {
            // The analysis pane at its narrow width beside the board.
            name: "game-report-narrow",
            testMatch: /game-report\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1024, height: 800 }, colorScheme: "light" },
        },
        {
            name: "game-report-320",
            testMatch: /game-report\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "game-report-scaled",
            testMatch: /game-report\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            // Wide viewport giving the Report panel at least 48rem beside the board.
            name: "game-report-wide",
            testMatch: /game-report\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1720, height: 900 }, colorScheme: "light" },
        },
        {
            name: "game-report-dim",
            testMatch: /game-report\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
        },
        {
            name: "game-end",
            testMatch: /game-end\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "notation-diagram",
            testMatch: /notation-diagram\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "notation-coach-marks",
            testMatch: /notation-coach-marks\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "print-game",
            testMatch: /print-game\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            // The desktop app prints from WebKitGTK; the long game asserts geometry only. A fractional
            // display scale is where WebKit's line heights differ between screen and paper.
            name: "print-game-webkit",
            testMatch: /print-game\.spec\.ts/,
            grep: /a long game prints/,
            use: {
                ...devices["Desktop Safari"],
                deviceScaleFactor: 1.7,
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "notation-follow-scroll",
            testMatch: /notation-follow-scroll\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK; the follow scroll asserts geometry only.
            name: "notation-follow-scroll-webkit",
            testMatch: /notation-follow-scroll\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "annotation-comment-before",
            testMatch: /annotation-comment-before\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "notation-evaluations",
            testMatch: /notation-evaluations\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "clock-times",
            testMatch: /clock-times\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "coach",
            testMatch: /coach\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "coach-board",
            testMatch: /coach-board\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            // Felix's desktop app renders in WebKitGTK, where focusing the board unmarked text and
            // a wheel click is an event of its own.
            name: "coach-board-webkit",
            testMatch: /coach-board\.spec\.ts/,
            grep: /wheel click on a repertoire link|stays marked after the release|keeps its end in view|keeps the paragraph in place|way back to its question/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1440, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "coach-board-320",
            testMatch: /coach-board\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "coach-board-dark",
            testMatch: /coach-board\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
        },
        {
            name: "coach-board-scaled",
            testMatch: /coach-board\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "import-photo",
            testMatch: /import-photo\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "game-from-photo",
            testMatch: /game-from-photo\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "book-pdf",
            testMatch: /book-pdf\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "second-window",
            testMatch: /second-window\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK; no screenshots in this test.
            name: "second-window-webkit",
            testMatch: /second-window\.spec\.ts/,
            grep: /hold the keyboard and give it back|comes up where the player works/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1440, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "board-arrange",
            testMatch: /board-arrange\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "saved-layouts",
            testMatch: /saved-layouts\.spec\.ts/,
            grepInvert: /narrow save and manage/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "saved-layouts-narrow",
            testMatch: /saved-layouts\.spec\.ts/,
            grep: /narrow save and manage/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "focus-mode",
            testMatch: /focus-mode\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "coach-help",
            testMatch: /coach-help\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "coach-help-narrow",
            testMatch: /coach-help\.spec\.ts/,
            use: { ...chromium, viewport: { width: 720, height: 720 }, colorScheme: "light" },
        },
        {
            name: "engine-hotkeys",
            testMatch: /engine-hotkeys\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "engine-start",
            testMatch: /engine-start\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "database-conflict",
            testMatch: /database-conflict\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "database-search",
            testMatch: /database-search\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "database-patterns",
            testMatch: /database-patterns\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "player-tournaments",
            testMatch: /player-tournaments\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "official-ratings",
            testMatch: /official-ratings\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "database-puzzle-flow",
            testMatch: /database-puzzle-flow\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "database-selection",
            testMatch: /database-selection\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "database-list-position",
            testMatch: /database-list-position\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "library-list-position",
            testMatch: /library-list-position\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK; the list position asserts geometry only.
            name: "library-list-position-webkit",
            testMatch: /library-list-position\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "database-edit-game-data",
            testMatch: /database-edit-game-data\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "dialog-escape",
            testMatch: /dialog-(escape|focus)\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK; no screenshots here.
            name: "dialog-escape-webkit",
            testMatch: /dialog-(escape|focus)\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "focus-ring",
            testMatch: /focus-ring\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK; no screenshots here.
            name: "focus-ring-webkit",
            testMatch: /focus-ring\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1440, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "choice-controls",
            testMatch: /choice-controls\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK; no screenshots here.
            name: "choice-controls-webkit",
            testMatch: /choice-controls\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1440, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "database-credit",
            testMatch: /database-credit\.spec\.ts/,
            grepInvert: /Library detail pane has no horizontal overflow/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "new-game-to-database",
            testMatch: /new-game-to-database\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK, whose text metrics differ from Chromium's
            // (its `ch` is narrower than Inter's tabular digits). Only metric assertions run here,
            // no screenshots, because the committed snapshots are Chromium's.
            name: "game-info-webkit",
            testMatch: /(new-game-to-database|database-files|database-edit-game-data)\.spec\.ts/,
            grep: /Info date field|a typed partial date is saved|presses in the calendar of the date field|game info fields stay inside the preview|board explorer split view shows notation|settings toggle moves stats and games in one frame/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            // WebKitGTK at the desktop app's default window: the Library detail pane's width.
            name: "database-credit-webkit",
            testMatch: /database-credit\.spec\.ts/,
            grep: /Library detail pane has no horizontal overflow/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 800, height: 696 },
                colorScheme: "light",
            },
        },
        {
            name: "new-game-to-file",
            testMatch: /new-game-to-file\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "game-references",
            testMatch: /game-references\.spec\.ts/,
            use: { ...chromium, viewport: { width: 800, height: 720 }, colorScheme: "light" },
        },
        {
            name: "game-interruption",
            testMatch: /game-interruption\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "engine-gap",
            testMatch: /engine-gap\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "chessdb-engine",
            testMatch: /chessdb-engine\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "workspace-tabs",
            testMatch: /workspace-tabs\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "board-focus",
            testMatch: /board-focus\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            // Felix's desktop app renders in WebKitGTK, where a click also focuses buttons.
            name: "board-focus-webkit",
            testMatch: /board-focus\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1440, height: 900 },
                colorScheme: "light",
            },
        },
        {
            // Felix's desktop app renders in WebKitGTK, so these run there too: the board clock's
            // double-click, the set-up palette's drag and the narrow notation's clock times. It also hands
            // the page Ctrl+T, N and W, which Chromium keeps for itself. No
            // screenshots in these tests.
            name: "board-pointer-webkit",
            testMatch: /(clock-times|board-keyboard)\.spec\.ts/,
            grep: /double-clicking a board clock|from a text field|one compact line|in a narrow preview every move|dragging a palette piece onto the board/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 800, height: 720 },
                colorScheme: "dark",
            },
        },
        {
            name: "board-keyboard",
            testMatch: /board-keyboard\.spec\.ts/,
            use: { ...chromium, viewport: { width: 800, height: 720 }, colorScheme: "dark" },
        },
        {
            name: "database-files",
            testMatch: /database-files\.spec\.ts/,
            use: { ...chromium, viewport: { width: 800, height: 720 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK, whose text metrics differ from Chromium's;
            // no screenshots in this test.
            name: "database-files-webkit",
            testMatch: /database-files\.spec\.ts/,
            grep: /Library database column captions/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1440, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "accounts-puzzles-engines",
            testMatch: /accounts-puzzles-engines\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
        },
        {
            name: "settings-responsive",
            testMatch: /settings-responsive\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK, where focus moves differently; no screenshots.
            name: "settings-shortcut-webkit",
            testMatch: /settings-responsive\.spec\.ts/,
            grep: /a shortcut is recorded, saved and swapped without a mouse|a shortcut is no longer recorded after a click elsewhere/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "font-scaled-breakpoints",
            testMatch: /font-scaled-breakpoints\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1000, height: 720 }, colorScheme: "light" },
        },
        {
            name: "async-errors",
            testMatch: /async-errors\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "dark" },
        },
        {
            name: "quit-gate",
            testMatch: /quit-gate\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "file-menu-save",
            testMatch: /file-menu-save\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "security-consent",
            testMatch: /security-consent\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "dark" },
        },
        {
            name: "file-freshness",
            testMatch: /file-freshness\.spec\.ts/,
            use: { ...chromium, viewport: { width: 800, height: 720 }, colorScheme: "light" },
        },
        {
            name: "files-preview",
            testMatch: /files-preview\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1920, height: 760 }, colorScheme: "light" },
        },
        {
            name: "version-history",
            testMatch: /version-history\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "library-drag",
            testMatch: /library-drag\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "library-drag-320",
            testMatch: /library-drag\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "tree-recovery",
            testMatch: /tree-recovery\.spec\.ts/,
            use: { ...chromium, viewport: { width: 800, height: 720 }, colorScheme: "light" },
        },
        {
            name: "board-wood-texture",
            testMatch: /board-wood-texture\.spec\.ts/,
            // Chromium does not report these.
            grepInvert: /exempts files a WebKit reload cuts off/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            // WebKit reports the files a reload cuts off as failed. No screenshots in this test.
            name: "board-wood-texture-webkit",
            testMatch: /board-wood-texture\.spec\.ts/,
            grep: /exempts files a WebKit reload cuts off/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "board-surround",
            testMatch: /board-surround\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "dark" },
        },
        {
            // The desktop app renders in WebKitGTK. No screenshots in this test.
            name: "board-settings-preview-webkit",
            testMatch: /board-settings-preview\.spec\.ts/,
            grep: /keeps its place/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 800 },
                colorScheme: "light",
            },
        },
        {
            name: "board-settings-preview",
            testMatch: /board-settings-preview\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "board-last-move-highlight",
            testMatch: /board-last-move-highlight\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "board-drawing-color-hint",
            testMatch: /board-drawing-color-hint\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            // Felix's desktop app renders in WebKitGTK, whose key events carry their own modifiers.
            name: "board-drawing-color-hint-webkit",
            testMatch: /board-drawing-color-hint\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "open-variation-tooltip",
            testMatch: /open-variation-tooltip\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "dark" },
        },
        {
            // The desktop app renders in WebKitGTK, which fires its own pointer events.
            name: "open-variation-tooltip-webkit",
            testMatch: /open-variation-tooltip\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "dark",
            },
        },
        {
            name: "board-animation-speed",
            testMatch: /board-animation-speed\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "piece-size",
            testMatch: /piece-size\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "notation-hierarchy",
            testMatch: /notation-hierarchy\.spec\.ts/,
            grepInvert: /overflow-only/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "notation-hierarchy-scaled",
            testMatch: /notation-hierarchy\.spec\.ts/,
            grep: /overflow-only/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            // The desktop app renders in WebKitGTK; the focused notation and its fold rows are
            // recorded there.
            name: "repertoire-focus",
            testMatch: /repertoire-focus\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            // WebKitGTK like the desktop app: the Repertoire panel's lines and several-replies lists.
            name: "repertoire-lists",
            testMatch: /repertoire-lists\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            // WebKitGTK like the desktop app: a single-tree repertoire's Library card and open.
            name: "repertoire-single-tree",
            testMatch: /repertoire-single-tree\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            // WebKitGTK like the desktop app: double replies, Keep both moves and part training.
            name: "repertoire-practice",
            testMatch: /repertoire-practice\.spec\.ts/,
            use: {
                ...devices["Desktop Safari"],
                viewport: { width: 1280, height: 900 },
                colorScheme: "light",
            },
        },
        {
            name: "file-wide-transpositions",
            testMatch: /file-wide-transpositions\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "opponent-preparation",
            testMatch: /opponent-preparation\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "library-sync",
            testMatch: /library-sync\.spec\.ts/,
            grepInvert: /dialog fits narrow/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "library-sync-narrow",
            testMatch: /library-sync\.spec\.ts/,
            grep: /dialog fits narrow/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "dark" },
        },
        {
            name: "online-opponent",
            testMatch: /online-opponent\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "online-opponent-narrow",
            testMatch: /online-opponent\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "repertoire-pgn-import",
            testMatch: /repertoire-pgn-import\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
        },
        {
            name: "new-analysis",
            testMatch: /new-analysis\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "board-pgn-copy-paste",
            testMatch: /board-pgn-copy-paste\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "board-pgn-copy-paste-narrow",
            testMatch: /board-pgn-copy-paste\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "coach-page",
            testMatch: /coach-page\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "coach-page-dark",
            testMatch: /coach-page\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
        },
        {
            name: "coach-page-dim",
            testMatch: /coach-page\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
        },
        {
            name: "coach-page-320",
            testMatch: /coach-page\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "coach-page-scaled",
            testMatch: /coach-page\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "coach-name-suggestion",
            testMatch: /coach-name-suggestion\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "coach-name-suggestion-320",
            testMatch: /coach-name-suggestion\.spec\.ts/,
            use: { ...chromium, viewport: { width: 320, height: 720 }, colorScheme: "light" },
        },
        {
            name: "coach-lesson-line-recording",
            testMatch: /coach-lesson-line-recording\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
        {
            name: "practice-coach-feedback",
            testMatch: /practice-coach-feedback\.spec\.ts/,
            use: { ...chromium, viewport: { width: 1440, height: 900 }, colorScheme: "light" },
        },
    ],
    webServer: {
        // Invoked through node_modules/.bin rather than `pnpm exec`, so the suite runs
        // unchanged inside the pinned Playwright image, which has no pnpm.
        command:
            "node_modules/.bin/vite build && node_modules/.bin/vite preview --host 127.0.0.1 --port 4173 --strictPort",
        url: "http://127.0.0.1:4173",
        reuseExistingServer: false,
        timeout: 120_000,
    },
});
