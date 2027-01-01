import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { ConnectionSummary, ModelList, PersonalTurnUpdate } from "../src/bindings/generated";
import {
    expect,
    openApplicationSubmenu,
    preserveStorageForReload,
    test,
    waitForTransitionsSettled,
    type MockScenario,
} from "./fixtures";

const connection: ConnectionSummary = {
    handle: "conn-1",
    kind: "api",
    label: "Local model",
    address: "http://localhost:11434/v1",
    hasKey: false,
    account: null,
    status: "ready",
};

const models: ModelList = {
    models: [{ id: "help-model", name: "Help model", effortLevels: [], defaultEffort: null }],
    truncated: false,
};

const commands: NonNullable<MockScenario["commands"]> = {
    coach_available: { result: true },
    coach_connection_handles: { result: ["conn-1"] },
    coach_connections: { result: [connection] },
    coach_models: { result: models },
};

const COMPOSER = "Ask your Coach about your training, games or plan";
const CARD_TEXT = "Please add a keyboard shortcut to open the Coach.";
const FEEDBACK_MESSAGE = `Suggested by the Coach\n\n${CARD_TEXT}\n\nAdded by Studio:\nAI model: help-model`;

/** What the turn command answers. */
const answer: PersonalTurnUpdate = {
    type: "completed",
    text: "You can adjust text scaling under Font Size.\n\nIf something is missing, open Send feedback to send a note.",
    segments: [
        { type: "text", text: "You can adjust text scaling under " },
        { type: "studio", link: { target: "setting:font-size", label: "Font Size" } },
        { type: "text", text: ".\n\nIf something is missing, open " },
        { type: "studio", link: { target: "feedback", label: "Send feedback" } },
        { type: "text", text: " to send a note." },
    ],
    feedback: { feedbackType: "suggestion", text: CARD_TEXT, message: FEEDBACK_MESSAGE },
};

/** A Coach set up before: its notice accepted, its connection and model chosen. */
async function rememberCoach(page: Page) {
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "help-model", effort: null }),
        );
    });
}

type SentTurn = { id: string; turn: { question: string; pictures?: string[] | null } };

async function sentTurn(page: Page): Promise<SentTurn> {
    let sent: SentTurn | undefined;
    await expect
        .poll(async () => {
            sent = await page.evaluate(
                () =>
                    window.__E2E_TAURI__
                        .invocations()
                        .find(({ command }) => command === "personal_turn")?.args as
                        | SentTurn
                        | undefined,
            );
            return sent?.id;
        })
        .toBeTruthy();
    return sent!;
}

test("ask the Coach how Studio works, follow a setting link, and send the message it prepared", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
}, testInfo) => {
    const isNarrow = testInfo.project.name === "coach-help-narrow";
    await rememberCoach(page);
    await mockScenario({
        commands: {
            ...commands,
            personal_turn: { result: answer, delay: 1500 },
            submit_feedback: { result: "sent" },
        },
    });
    await page.goto("/");

    // One button and one menu entry: no second chat.
    await expect(page.getByRole("button", { name: "Assistant", exact: true })).toHaveCount(0);
    await openApplicationSubmenu(page, "Help");
    await page.getByRole("menuitem", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    await expect(panel).toBeVisible();
    if (isNarrow) await expect(panel).toHaveAttribute("data-overlay", "true");
    else await expect(panel).not.toHaveAttribute("data-overlay", "true");
    await expect(panel.getByRole("tab")).toHaveCount(0);
    await expect(panel.getByTestId("personal-coach-empty")).toContainText(
        "You can also ask how Studio works.",
    );

    const composer = panel.getByRole("textbox", { name: COMPOSER });
    await composer.fill("Where can I change the font size?");
    await composer.press("Enter");
    const sent = await sentTurn(page);
    expect(sent.turn.question).toBe("Where can I change the font size?");
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: { turn: sent.id, update: { type: "activity", source: "readingHelp", text: null } },
    });
    await expect(panel).toContainText("Reading help topics…");

    const sentMessages = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__.invocations().filter(({ command }) => /feedback/i.test(command)),
        );
    const shown = panel.getByTestId("personal-coach-answer");
    const links = shown.getByTestId("help-target-link");
    await expect(links).toHaveCount(2);
    await expect(links.nth(0)).toHaveText("Font Size");
    await expect(links.nth(1)).toHaveText("Send feedback");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-help-answer.png");

    // Clicking the setting link opens Settings on General with Font Size marked. A dock that covers
    // the page makes way for it.
    await links.nth(0).click();
    if (isNarrow) await expect(panel).toHaveCount(0);
    const markedRow = page.locator('[data-setting-id="font-size"]');
    await expect(markedRow).toBeVisible();
    await expect(markedRow).toHaveAttribute("data-highlighted", "true");
    if (isNarrow) {
        await expect(markedRow).toBeInViewport();
        // The conversation is still there when the Coach is opened again; the form opens above it.
        await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
        await expect(links).toHaveCount(2);
        await links.nth(1).click();
        const emptyForm = page.getByRole("dialog", { name: "Send feedback" });
        await expect(emptyForm.getByRole("textbox", { name: "Message" })).toHaveValue("");
        await expect(panel).toHaveCount(1);
        await emptyForm.getByRole("button", { name: "Close dialog" }).click();
        await expect(emptyForm).toHaveCount(0);
        // A no leaves one line and sends nothing.
        await shown.getByRole("button", { name: "No", exact: true }).click();
        await expect(shown.getByTestId("personal-coach-feedback")).toHaveCount(0);
        await expect(shown.getByRole("status")).toHaveText("Not sent to Felix.");
        expect(await sentMessages()).toEqual([]);
        await waitForTransitionsSettled(page);
        await assertAccessible();
        return;
    }

    await expect(panel).toBeVisible();
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-help-settings-link.png");

    // "Change" opens the form with the message; nothing is sent by itself.
    const card = shown.getByTestId("personal-coach-feedback");
    await card.getByRole("button", { name: "Change", exact: true }).click();
    const feedbackDialog = page.getByRole("dialog", { name: "Send feedback" });
    await expect(feedbackDialog.getByRole("radio", { name: "Suggestion" })).toBeChecked();
    await expect(feedbackDialog.getByRole("textbox", { name: "Message" })).toHaveValue(
        FEEDBACK_MESSAGE,
    );
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(feedbackDialog).toHaveScreenshot("coach-help-feedback-prefilled.png");
    expect(await sentMessages()).toEqual([]);
    await feedbackDialog.getByRole("button", { name: "Close dialog" }).click();
    await expect(feedbackDialog).toHaveCount(0);

    // The card shows all of the message, and one click sends exactly that.
    await card.getByRole("button", { name: "Show the whole message" }).click();
    await expect(card).toContainText("AI model: help-model");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(card).toHaveScreenshot("coach-help-feedback-card.png");
    await card.getByRole("button", { name: "Send to Felix" }).click();
    await expect(shown.getByRole("status")).toHaveText("Thank you, your feedback was sent.");
    await expect(card).toHaveCount(0);
    const messages = await sentMessages();
    expect(messages).toHaveLength(1);
    expect(messages[0].args).toMatchObject({
        feedbackType: "suggestion",
        message: FEEDBACK_MESSAGE,
        contactEmail: null,
        idempotencyKey: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
        image: null,
    });
});

test("Help → Ask the Coach at an analysis board shows the board's Coach panel, and stays", async ({
    page,
    mockScenario,
}, testInfo) => {
    test.skip(testInfo.project.name === "coach-help-narrow", "The menu's target is the same.");
    await rememberCoach(page);
    await mockScenario({ commands });
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await expect(page.locator("cg-board")).toBeVisible();
    for (let time = 0; time < 2; time++) {
        await openApplicationSubmenu(page, "Help");
        await page.getByRole("menuitem", { name: "Ask the Coach", exact: true }).click();
        await expect(page.getByRole("tab", { name: "Coach", exact: true })).toHaveAttribute(
            "aria-selected",
            "true",
        );
        await expect(page.getByTestId("coach-dock")).toHaveCount(0);
    }
});

test("resize the Coach dock by mouse and keyboard, clamp limits, reset, persist, and omit handle in overlay", async ({
    page,
    mockScenario,
    assertAccessible,
}, testInfo) => {
    const isNarrow = testInfo.project.name === "coach-help-narrow";

    await rememberCoach(page);
    await mockScenario({ commands });

    if (isNarrow) {
        await page.addInitScript(() => {
            window.localStorage.setItem("assistant-dock-width", "34");
        });
        await page.goto("/");

        await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
        const panel = page.getByTestId("coach-dock");
        await expect(panel).toBeVisible();
        await expect(panel).toHaveAttribute("data-overlay", "true");
        await expect(panel.getByRole("separator")).toHaveCount(0);

        const panelBox = await panel.boundingBox();
        const viewport = page.viewportSize()!;
        expect(panelBox).not.toBeNull();
        expect(Math.abs(panelBox!.width - viewport.width)).toBeLessThanOrEqual(2);
        expect(await page.evaluate(() => window.localStorage.getItem("assistant-dock-width"))).toBe(
            "34",
        );
        return;
    }

    await page.goto("/");
    const openCoach = async () => {
        await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
        const panel = page.getByTestId("coach-dock");
        await expect(panel).toBeVisible();
        return panel;
    };

    const panel = await openCoach();
    const handle = panel.getByRole("separator", { name: "Resize Coach" });
    await expect(handle).toBeVisible();

    const widthOf = async () => (await panel.boundingBox())!.width;
    const viewportWidth = page.viewportSize()!.width;
    const maxPx = viewportWidth * 0.42;
    const minPx = 20 * 16;
    const defaultPx = 24 * 16;

    expect(Math.abs((await widthOf()) - defaultPx)).toBeLessThanOrEqual(2);

    const dragBy = async (deltaX: number) => {
        const box = (await handle.boundingBox())!;
        const startX = box.x + box.width / 2;
        const startY = box.y + box.height / 2;
        await page.mouse.move(startX, startY);
        await page.mouse.down();
        await page.mouse.move(startX + deltaX, startY, { steps: 6 });
        await page.mouse.up();
    };

    // Drag left by 160px (10rem) -> 34rem (544px).
    await dragBy(-160);
    const widened = await widthOf();
    expect(Math.abs(widened - (defaultPx + 160))).toBeLessThanOrEqual(3);
    const storedAfterDrag = Number(
        await page.evaluate(() => window.localStorage.getItem("assistant-dock-width")),
    );
    expect(Math.abs(storedAfterDrag - 34)).toBeLessThanOrEqual(0.25);

    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-help-resized-dock.png");

    // Reload keeps the remembered width.
    await preserveStorageForReload(page);
    await openCoach();
    expect(Math.abs((await widthOf()) - widened)).toBeLessThanOrEqual(2);

    // Drag past the upper limit (42vw) and lower limit (20rem), asserting stored values are clamped too.
    await dragBy(-500);
    expect(Math.abs((await widthOf()) - maxPx)).toBeLessThanOrEqual(2);
    const storedAtMax = Number(
        await page.evaluate(() => window.localStorage.getItem("assistant-dock-width")),
    );
    expect(storedAtMax).toBeLessThanOrEqual(Math.round((maxPx / 16) * 100) / 100);
    expect(storedAtMax).toBeGreaterThanOrEqual(Math.round((maxPx / 16) * 100) / 100 - 0.1);

    await dragBy(600);
    expect(Math.abs((await widthOf()) - minPx)).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => window.localStorage.getItem("assistant-dock-width"))).toBe(
        "20",
    );

    // At the 20rem floor the composer's toolbar keeps the model button, New conversation, the paperclip and Send
    // on one line, in that order, inside the panel.
    const toolbarBoxes = await Promise.all(
        [
            panel.getByRole("button", { name: /^AI model: / }),
            panel.getByRole("button", { name: "New conversation", exact: true }),
            panel.getByRole("button", { name: "Attach pictures", exact: true }),
            panel.getByRole("button", { name: "Send", exact: true }),
        ].map(async (control) => (await control.boundingBox())!),
    );
    const panelRight = (await panel.boundingBox())!.x + minPx;
    const centreY = (box: { y: number; height: number }) => box.y + box.height / 2;
    for (const [index, box] of toolbarBoxes.entries()) {
        expect(Math.abs(centreY(box) - centreY(toolbarBoxes[0]))).toBeLessThanOrEqual(2);
        expect(box.x + box.width).toBeLessThanOrEqual(panelRight);
        if (index > 0) {
            const previous = toolbarBoxes[index - 1];
            expect(previous.x + previous.width).toBeLessThanOrEqual(box.x);
        }
    }

    // Keyboard resize from the floor: ArrowRight stays clamped at 20rem; two ArrowLeft widen by 3rem (48px), one ArrowRight narrows by 1.5rem (24px).
    await handle.focus();
    await handle.press("ArrowRight");
    expect(await page.evaluate(() => window.localStorage.getItem("assistant-dock-width"))).toBe(
        "20",
    );
    await handle.press("ArrowLeft");
    await handle.press("ArrowLeft");
    expect(Math.abs((await widthOf()) - (minPx + 48))).toBeLessThanOrEqual(2);
    await handle.press("ArrowRight");
    expect(Math.abs((await widthOf()) - (minPx + 24))).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => window.localStorage.getItem("assistant-dock-width"))).toBe(
        "21.5",
    );

    // Double-click resets to 24rem.
    await handle.dblclick();
    expect(Math.abs((await widthOf()) - defaultPx)).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => window.localStorage.getItem("assistant-dock-width"))).toBe(
        "24",
    );

    // Out-of-range stored values are clamped visually and left untouched in storage.
    await page.evaluate(() => window.localStorage.setItem("assistant-dock-width", "10"));
    await preserveStorageForReload(page);
    await openCoach();
    expect(Math.abs((await widthOf()) - minPx)).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => window.localStorage.getItem("assistant-dock-width"))).toBe(
        "10",
    );

    await page.evaluate(() => window.localStorage.setItem("assistant-dock-width", "90"));
    await preserveStorageForReload(page);
    await openCoach();
    expect(Math.abs((await widthOf()) - maxPx)).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => window.localStorage.getItem("assistant-dock-width"))).toBe(
        "90",
    );
});

const PAGE_PICTURE = `data:image/jpeg;base64,${readFileSync(
    new URL("./book-page.jpg", import.meta.url),
).toString("base64")}`;

test("a picture dropped on the conversation is sent without words, and its position can be read", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
}, testInfo) => {
    const text = "This is a page of a chess book. What is your question?";
    await rememberCoach(page);
    await mockScenario({
        commands: {
            ...commands,
            coach_chat_take_dropped_pictures: {
                result: { photos: [{ dataUrl: PAGE_PICTURE }], skipped: 0, failed: 0 },
            },
            personal_turn: {
                result: { type: "completed", text, segments: [{ type: "text", text }] },
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    const send = panel.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeDisabled();

    // Over the empty conversation, well above the composer; outside it nothing is offered.
    const box = (await panel.boundingBox())!;
    const position = { window: "main", x: box.x + box.width / 2, y: box.y + box.height / 3 };
    const hint = panel.getByTestId("chat-drop-hint");
    await emitTauriEvent({
        event: "pgn-file-drag",
        payload: {
            kind: "enter",
            carriesPgn: false,
            carriesPictures: true,
            position: { window: "main", x: 1, y: 1 },
        },
    });
    await expect(hint).toHaveCount(0);
    await emitTauriEvent({ event: "pgn-file-drag", payload: { kind: "over", position } });
    await expect(hint).toHaveText("Drop pictures here");
    await emitTauriEvent({ event: "pgn-file-drag", payload: { kind: "leave" } });
    await emitTauriEvent({
        event: "scoresheet-photos-dropped",
        payload: { drop: "drop-1", position },
    });
    await expect(hint).toHaveCount(0);
    await expect(panel.getByTestId("ai-composer-picture")).toHaveCount(1);
    await expect(send).toBeEnabled();
    await send.click();

    const sent = await sentTurn(page);
    expect(sent.turn.question).toBe("");
    expect(sent.turn.pictures).toEqual([PAGE_PICTURE]);
    await expect(panel.getByTestId("personal-coach-answer")).toContainText(text);
    await expect(panel.getByTestId("chat-question-picture")).toHaveCount(1);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(panel).toHaveScreenshot("coach-help-picture-alone.png");

    // "Read the position" opens the confirmation dialog: the picture beside an empty board.
    await panel.getByRole("button", { name: "Read the position" }).click();
    const dialog = page.getByRole("dialog", { name: "Position from the picture" });
    await expect(dialog.getByTestId("chat-picture-position-picture")).toBeVisible();
    await expect(dialog.getByTestId("chat-picture-position-analyse")).toBeDisabled();
    if (testInfo.project.name === "coach-help") {
        await waitForTransitionsSettled(page);
        await expect(dialog).toHaveScreenshot("coach-help-picture-position.png");
    }
});
