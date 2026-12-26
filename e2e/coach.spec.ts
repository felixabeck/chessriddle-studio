import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { ConnectionSummary, ModelList } from "../src/bindings/generated";
import {
    assertButtonGlyphsUnclipped,
    expect,
    seedAnalysisEngines,
    test,
    waitForTransitionsSettled,
    type MockScenario,
} from "./fixtures";

const connection: ConnectionSummary = {
    handle: "coach-connection",
    kind: "api",
    label: "Local model",
    address: "http://localhost:11434/v1",
    hasKey: false,
    status: "ready",
};
const models: ModelList = {
    models: [
        {
            id: "coach-model",
            name: "Coach model",
            effortLevels: [],
            defaultEffort: null,
            supportsTools: true,
        },
    ],
    truncated: false,
};

const commands: NonNullable<MockScenario["commands"]> = {
    coach_available: { result: true },
    coach_connections: { result: [connection] },
    coach_models: { result: models },
};

test("Settings → AI says ChatGPT needs Plus or Pro, and names it when ChatGPT refuses a sign-in", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    await mockScenario({
        commands: {
            ...commands,
            coach_connections: { result: [] },
            coach_sign_in_chatgpt: { error: "chatGptSignInRefused" },
        },
    });
    await page.goto("/settings");
    await page.getByRole("tab", { name: "AI", exact: true }).click();

    const signIn = page.getByRole("button", { name: "Continue with ChatGPT" });
    const section = page
        .locator("div")
        .filter({ has: signIn })
        .filter({ hasText: "Sign in with a subscription" })
        .last();
    await expect(section).toContainText(
        "Continue with ChatGPT needs a ChatGPT Plus or Pro plan. ChatGPT does not let other apps use a free account.",
    );

    await signIn.click();
    await expect(section.getByRole("alert")).toHaveText(
        "ChatGPT refused the sign-in. ChatGPT lets other apps use only a Plus or Pro plan, not a free account. If you have Plus or Pro, try again.",
    );

    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(section).toHaveScreenshot("settings-ai-chatgpt-plan.png");
});

test("Settings → AI offers the ChatGPT sign-in link to copy while the browser sign-in waits", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
}) => {
    await mockScenario({
        commands: {
            ...commands,
            coach_connections: { result: [] },
            coach_sign_in_chatgpt: { error: "cancelled", hold: true },
            coach_cancel_sign_in: { result: null },
        },
    });
    await page.goto("/settings");
    await page.getByRole("tab", { name: "AI", exact: true }).click();
    await page.getByRole("button", { name: "Continue with ChatGPT" }).click();
    const waiting = page.getByRole("status").filter({ hasText: "Cancel" });
    await expect(waiting).toBeVisible();
    const attempt = await page.evaluate(
        () =>
            (
                window.__E2E_TAURI__
                    .invocations()
                    .find(({ command }) => command === "coach_sign_in_chatgpt")!.args as {
                    attempt: string;
                }
            ).attempt,
    );
    const url =
        "https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_studio" +
        "&state=c3R1ZGlvLXN0YXRl&code_challenge=Q0hBTExFTkdFX0UyRQ&code_challenge_method=S256";
    await emitTauriEvent({ event: "sign-in-link", payload: { attempt, url } });
    await expect(
        waiting.getByText("Browser didn't open? Copy the link and open it yourself.", {
            exact: true,
        }),
    ).toBeVisible();
    await expect(waiting.getByText(url, { exact: true })).toBeVisible();
    await expect(waiting.getByRole("button", { name: "Copy link", exact: true })).toBeVisible();

    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(waiting).toHaveScreenshot("settings-ai-chatgpt-sign-in-link.png");
});

test("Settings → AI holds the model the Coach and the Assistant answer with", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    await mockScenario({ commands });
    await page.goto("/settings");
    await page.getByRole("tab", { name: "AI", exact: true }).click();

    const row = page.locator('[data-setting-id="coach-model"]');
    await expect(row).toContainText("The Coach and the Assistant answer with this model");
    await expect(row.getByRole("textbox", { name: "Connection" })).toHaveValue("Local model");
    await row.getByRole("textbox", { name: "Model" }).click();
    await page.getByRole("option", { name: "Coach model" }).click();
    await expect(row.getByRole("textbox", { name: "Effort" })).toHaveValue("Provider default");

    // The choice is the one the Coach's model button shows.
    expect(
        await page.evaluate(() => JSON.parse(localStorage.getItem("coach-selection") ?? "null")),
    ).toEqual({ connection: "coach-connection", model: "coach-model", effort: null });

    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(row).toHaveScreenshot("settings-ai-model.png");

    // An effort picked from the list is stored with the same choice.
    await row.getByRole("textbox", { name: "Effort" }).click();
    await page.getByRole("option", { name: "High" }).click();
    await expect(row.getByRole("textbox", { name: "Effort" })).toHaveValue("High");
    expect(
        await page.evaluate(() => JSON.parse(localStorage.getItem("coach-selection") ?? "null")),
    ).toEqual({ connection: "coach-connection", model: "coach-model", effort: "high" });
});

/** The model popover and its open list, which reaches below the popover. */
async function popoverWithList(page: Page) {
    const popover = (await page.getByRole("dialog").boundingBox())!;
    const list = (await page.getByRole("listbox").boundingBox())!;
    const x = Math.min(popover.x, list.x);
    const y = Math.min(popover.y, list.y);
    const right = Math.max(popover.x + popover.width, list.x + list.width);
    const bottom = Math.max(popover.y + popover.height, list.y + list.height);
    return { x, y, width: right - x, height: bottom - y };
}

test("a Gemini connection starts at its recommended model and keeps the other models behind a link", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const gemini: ConnectionSummary = {
        handle: "gemini-connection",
        kind: "api",
        label: "Google Gemini",
        address: "https://generativelanguage.googleapis.com/v1beta/openai",
        hasKey: true,
        status: "ready",
    };
    const listed = (id: string, name: string) => ({
        id,
        name,
        effortLevels: [],
        defaultEffort: null,
        supportsTools: null,
    });
    await mockScenario({
        commands: {
            ...commands,
            coach_connections: { result: [gemini] },
            coach_models: {
                result: {
                    models: [
                        listed("models/gemini-2.5-flash", "models/gemini-2.5-flash"),
                        listed("models/gemini-3.8-flash", "models/gemini-3.8-flash"),
                        listed("models/text-embedding-004", "models/text-embedding-004"),
                        listed("models/veo-3.0-generate", "models/veo-3.0-generate"),
                        listed("models/gemini-4-hydrogen", "models/gemini-4-hydrogen"),
                        listed("models/gemini-helium", "models/gemini-helium"),
                    ],
                    truncated: false,
                },
            },
        },
    });
    await seedAnalysisEngines(page, [
        { id: "coach-engine", name: "Coach Stockfish", handleId: "coach-engine-handle" },
    ]);
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await page.getByRole("tab", { name: "Coach", exact: true }).click();

    // Nothing was chosen: the connection starts at Gemini Helium, Medium.
    const modelButton = page.getByRole("button", { name: /^AI model: / });
    await expect(modelButton).toHaveText("models/gemini-helium · Medium");
    await expect(page.getByText("Choose a model to ask a question.")).toHaveCount(0);

    await modelButton.click();
    await page.getByRole("textbox", { name: "Model" }).click();
    const options = page.getByRole("option");
    await expect(options).toHaveText([
        "models/gemini-heliumRecommended, works with a free plan",
        "models/gemini-4-hydrogenFree plan, with its own daily limit",
        "models/gemini-3.8-flashFree plan, with its own daily limit",
        "Show all models (4)",
    ]);
    // The way to the other models is in view without scrolling the list.
    await expect(options.last()).toBeInViewport({ ratio: 1 });
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-model-recommended.png", {
        clip: await popoverWithList(page),
    });

    // The last entry shows every model that can chat, in the open list; embeddings and video
    // models are left out, and nothing is chosen.
    await page.getByRole("option", { name: "Show all models (4)" }).click();
    await expect(options).toHaveText([
        "models/gemini-heliumRecommended, works with a free plan",
        "models/gemini-4-hydrogenFree plan, with its own daily limit",
        "models/gemini-3.8-flashFree plan, with its own daily limit",
        "models/gemini-2.5-flash",
        "Show recommended models only",
    ]);
    await expect(page.getByRole("textbox", { name: "Model" })).toHaveValue("models/gemini-helium");
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("coach-model-all.png", {
        clip: await popoverWithList(page),
    });

    // The label's tall letters and descenders are what the nested overflow span used to shave.
    await page.getByRole("textbox", { name: "Model" }).press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(modelButton).toHaveText("models/gemini-helium · Medium");
    await assertButtonGlyphsUnclipped(modelButton);

    const overflowPx = await modelButton.evaluate((button) => {
        let node: HTMLElement | null = button;
        while (node) {
            if (getComputedStyle(node).containerType === "inline-size") {
                node.style.width = "16rem";
                break;
            }
            node = node.parentElement;
        }
        const label = button.querySelector(".mantine-Button-label");
        if (!(label instanceof HTMLElement)) throw new Error("model button has no label");
        return label.scrollWidth - label.clientWidth;
    });
    expect(overflowPx).toBeGreaterThan(1);
    await assertButtonGlyphsUnclipped(modelButton);
    await waitForTransitionsSettled(page);
    await expect(modelButton).toHaveScreenshot("coach-model-button-narrow.png");
});

test("Send with a model list that cannot be read names the reason above the question and in the model menu", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    await mockScenario({ commands: { ...commands, coach_models: { error: "network" } } });
    await seedAnalysisEngines(page, [
        { id: "coach-engine", name: "Coach Stockfish", handleId: "coach-engine-handle" },
    ]);
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await page.getByRole("tab", { name: "Coach", exact: true }).click();
    const composer = page.locator("form").filter({ has: page.getByRole("textbox") });
    const problem = composer.getByRole("alert");
    await expect(problem).toContainText("Retry");
    await composer.getByRole("textbox").fill("What is the plan here?");
    await composer.getByRole("button", { name: "Send", exact: true }).click();

    await expect(problem).toBeVisible();
    await expect(composer.getByRole("textbox")).toHaveValue("What is the plan here?");
    await page.mouse.move(0, 0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(composer).toHaveScreenshot("coach-connection-problem.png");

    await page.getByRole("button", { name: /^AI model: / }).click();
    const menu = page.getByRole("dialog").filter({ hasText: "Effort" });
    await expect(menu.getByRole("alert")).toContainText("Retry");
    // The message wraps: it does not widen the menu.
    expect((await menu.boundingBox())!.width).toBeLessThan(400);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(menu).toHaveScreenshot("coach-connection-problem-menu.png");
});

test("Settings → AI offers the download of a picked Coach voice and keeps the present one until then", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const catalog = JSON.parse(readFileSync("src/catalogs/speech.json", "utf8")) as {
        id: string;
        sha256: string;
    }[];
    await mockScenario({
        commands: {
            ...commands,
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
            speech_installed: {
                result: catalog
                    .filter(({ id }) => id === "voice-en-us-norman")
                    .map(({ id, sha256 }) => ({ id, sha256 })),
            },
        },
    });
    await page.goto("/settings");
    await page.getByRole("tab", { name: "AI", exact: true }).click();

    const row = page.locator('[data-setting-id="coach-voice"]');
    const voice = row.getByRole("textbox", { name: "Coach voice: English" });
    await expect(voice).toHaveValue("Norman, male");
    await voice.click();
    await page.getByRole("option", { name: /^Joe, male · \d+ MB$/ }).click();
    const offer = row.getByTestId("coach-voice-offer");
    await expect(offer).toContainText("Joe, male: this voice needs a download first");
    await expect(voice).toHaveValue("Norman, male");
    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(row).toHaveScreenshot("settings-coach-voice-offer.png");

    await offer.getByRole("button", { name: "Keep Norman" }).click();
    await expect(offer).toHaveCount(0);
    await expect(voice).toHaveValue("Norman, male");
    expect(await page.evaluate(() => localStorage.getItem("coach-voices"))).toBeNull();

    // One line per download; the voices that are not installed show on request.
    const downloads = page.locator('[data-setting-id="coach-voice-downloads"]');
    await expect(downloads.getByTestId("speech-entry-row")).toHaveCount(3);
    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await expect(downloads).toHaveScreenshot("settings-coach-voice-downloads.png");
    await downloads.getByRole("button", { name: /^More voices/ }).click();
    await expect(
        downloads.locator('[data-speech-entry="voice-en-us-joe"]').getByRole("button"),
    ).toHaveText("Install");
    await waitForTransitionsSettled(page);
    await assertAccessible();
});
