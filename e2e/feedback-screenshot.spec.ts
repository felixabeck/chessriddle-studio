import type { Page } from "@playwright/test";
import {
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    goToLibrary,
    pgnFileCommands,
    test,
    waitForFontsSettled,
} from "./fixtures";

type Box = { x: number; y: number; width: number; height: number };

/**
 * What the feedback picture shows inside `box` (page coordinates): the most frequent
 * brightness, and the share of pixels that differ clearly from it, which is 0 for an empty area.
 * Reads the picture's own bytes: drawing the shown <img> once gave an empty canvas in WebKit
 * although the picture was complete (CI run 52974067415).
 */
async function pictureArea(page: Page, box: Box) {
    return page.getByTestId("feedback-image").evaluate(async (thumbnail, area) => {
        const base64 = thumbnail.querySelector("img")!.src.split(",")[1]!;
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const canvas = document.createElement("canvas");
        const scale = image.width / document.body.clientWidth;
        canvas.width = Math.floor(area.width * scale);
        canvas.height = Math.floor(area.height * scale);
        const context = canvas.getContext("2d")!;
        context.drawImage(image, -Math.floor(area.x * scale), -Math.floor(area.y * scale));
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        const counts = new Map<number, number>();
        for (let index = 0; index < data.length; index += 4) {
            if (data[index + 3] !== 255) throw new Error("the picture has transparent pixels");
            const grey = Math.round((data[index]! + data[index + 1]! + data[index + 2]!) / 3);
            counts.set(grey, (counts.get(grey) ?? 0) + 1);
        }
        const pixels = data.length / 4;
        const [background] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
        let drawn = 0;
        for (const [grey, count] of counts) if (Math.abs(grey - background) > 40) drawn += count;
        return { background, drawn: drawn / pixels };
    }, box);
}

test("a screenshot shows the Library as it is: bright, with the open tabs and the file list", async ({
    page,
    mockScenario,
}, testInfo) => {
    await mockScenario({
        commands: filesWorkspaceCommands(
            [[filesWorkspaceFixture.pgnFile], [filesWorkspaceFixture.pgnFile]],
            pgnFileCommands,
        ),
    });
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const tab = page.getByRole("tab").first();
    await goToLibrary(page);
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    const file = page.getByRole("treeitem", { name: /Najdorf/ });
    await expect(file).toBeVisible();
    await waitForFontsSettled(page);
    const tabBox = (await tab.boundingBox())!;
    const fileBox = (await file.boundingBox())!;

    await page.getByRole("button", { name: "Feedback", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Send feedback" });
    await dialog.getByRole("button", { name: "Take screenshot", exact: true }).click();
    const thumbnail = page.getByTestId("feedback-image");
    await expect(thumbnail).toBeVisible({ timeout: 20_000 });

    for (const [name, box] of [
        ["tab", tabBox],
        ["file row", fileBox],
    ] as const) {
        const area = await pictureArea(page, box);
        expect(area.background, `${name}: no backdrop over the page`).toBeGreaterThan(225);
        expect(area.drawn, `${name}: its text is drawn`).toBeGreaterThan(0.005);
    }

    await thumbnail.click();
    const large = page.getByTestId("feedback-image-large");
    await expect(large).toBeVisible();
    expect((await large.boundingBox())!.height).toBeGreaterThan(300);
    await page.screenshot({ path: testInfo.outputPath("feedback-picture-large.png") });
    await page.keyboard.press("Escape");
    await expect(large).toHaveCount(0);

    // The picture alone is something to lose, so the next Escape asks.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("feedback-discard-keep")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("feedback-discard-question.png") });
    await page.getByTestId("feedback-discard-keep").click();
    await expect(thumbnail).toBeVisible();
    // Else "Discard" below is found in this question while it still fades out.
    await expect(page.getByTestId("feedback-discard-keep")).toHaveCount(0);

    // A click beside the dialog asks as well. The outermost pixels belong to the window's resize
    // handles, so it lands well inside.
    await page.mouse.click(200, 450);
    await page.getByTestId("feedback-discard-confirm").click();
    await expect(dialog).toHaveCount(0);
});
