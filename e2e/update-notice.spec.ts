import type { Page } from "@playwright/test";
import {
    assertButtonGlyphsUnclipped,
    assertNothingClipped,
    assertPageNotClipped,
    expect,
    invocationArgs,
    test,
    type MockScenario,
} from "./fixtures";

// f-20261230-106: an accepted update shows its progress and never restarts Studio by itself.
const commands = {
    "plugin:updater|check": {
        result: { rid: 1, currentVersion: "1.0.0", version: "9.9.9", rawJson: {} },
    },
    "plugin:dialog|ask": { result: true },
    "plugin:updater|download": { result: 2, hold: true },
    "plugin:updater|install": { result: null },
    "plugin:resources|close": { result: null },
    set_restart_at_exit: { result: null },
} satisfies NonNullable<MockScenario["commands"]>;

const calls = (page: Page, name: string) =>
    page.evaluate(
        (command) =>
            window.__E2E_TAURI__.invocations().filter((entry) => entry.command === command).length,
        name,
    );

/** Sends the plugin's download events through the channel the page handed to the command. */
const sendDownloadEvents = (page: Page, events: unknown[]) =>
    page.evaluate((sent) => {
        const download = window.__E2E_TAURI__
            .invocations()
            .find(({ command }) => command === "plugin:updater|download")!;
        const { onEvent } = download.args as {
            onEvent: { onmessage: (event: unknown) => void };
        };
        for (const event of sent) onEvent.onmessage(event);
    }, events);

test("an accepted update shows its progress and restarts only at Restart now", async ({
    page,
    mockScenario,
    capture,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({ commands });
    await page.goto("/");
    const notice = page.getByRole("status").filter({ hasText: "9.9.9" });
    await expect(notice).toContainText("Downloading version 9.9.9");
    await expect.poll(() => calls(page, "plugin:updater|download")).toBe(1);

    await sendDownloadEvents(page, [
        { event: "Started", data: { contentLength: 1000 } },
        { event: "Progress", data: { chunkLength: 370 } },
    ]);
    await expect(notice.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "37");
    await expect(notice).toContainText("37%");
    await assertPageNotClipped(page);
    await assertNothingClipped(notice);
    await capture("update-downloading");

    await page.evaluate(() => window.__E2E_TAURI__.release("plugin:updater|download"));
    await expect(notice).toContainText("Version 9.9.9 is ready");
    const restart = notice.getByRole("button", { name: "Restart now" });
    await expect(restart).toBeVisible();
    expect(await calls(page, "plugin:updater|install")).toBe(1);
    expect(await calls(page, "set_restart_at_exit")).toBe(0);
    expect(await calls(page, "close_settled_window")).toBe(0);
    await assertPageNotClipped(page);
    await assertNoHorizontalOverflow();
    await assertNothingClipped(notice);
    await assertButtonGlyphsUnclipped(notice);
    await assertAccessible();
    await capture("update-ready");

    await restart.click();
    // Studio restarts by closing like a quit, after it was told to start again.
    await expect.poll(() => calls(page, "close_settled_window")).toBe(1);
    expect(await invocationArgs(page, "set_restart_at_exit")).toEqual([{ wanted: true }]);
});
