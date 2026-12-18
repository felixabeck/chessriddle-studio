import { expect, test } from "./fixtures";

test("board-drawing-color-hint: the dot shows the colour the right-click then draws", async ({
    page,
}) => {
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const board = page.locator("cg-board").first();
    await expect(board).toBeVisible();
    const box = (await board.boundingBox())!;
    const square = box.width / 8;
    // e4 from White's side.
    const x = box.x + 4.5 * square;
    const y = box.y + 4.5 * square;
    const dot = page.locator("[data-drawing-color-hint]");

    await page.mouse.move(x, y);
    await expect(dot).toHaveCount(0);

    for (const [keys, color, rgb] of [
        [["Shift"], "red", "rgb(136, 32, 32)"],
        [["Alt"], "blue", "rgb(0, 48, 136)"],
        [["Shift", "Alt"], "yellow", "rgb(232, 197, 0)"],
        [["Control"], "orange", "rgb(255, 102, 0)"],
        [["Control", "Alt"], "cyan", "rgb(0, 188, 212)"],
    ] as const) {
        for (const key of keys) await page.keyboard.down(key);
        await expect(dot).toHaveAttribute("data-drawing-color-hint", color);
        await expect(dot).toHaveCSS("background-color", rgb);
        await expect(dot).toHaveCSS("border", "2px solid rgb(255, 255, 255)");
        await expect(dot).toHaveCSS("border-radius", "50%");
        // Beside the pointer, never under it, so it hides neither the square nor the click.
        const dotBox = (await dot.boundingBox())!;
        expect(dotBox.x).toBeGreaterThan(x);
        expect(dotBox.y).toBeGreaterThan(y);

        await page.mouse.down({ button: "right" });
        await expect(dot).toHaveCount(0);
        // Chessground takes the square on the next frame; a release before it draws nothing.
        const squareMark = page.locator("svg.cg-shapes rect.cg-square-mark").last();
        await expect(squareMark).toHaveCSS("stroke", rgb);
        await page.mouse.up({ button: "right" });
        await expect(dot).toHaveAttribute("data-drawing-color-hint", color);
        await expect(page.locator("svg.cg-shapes rect.cg-square-mark")).toHaveCount(1);
        await expect(squareMark).toHaveCSS("stroke", rgb);

        for (const key of keys) await page.keyboard.up(key);
        await expect(dot).toHaveCount(0);
    }

    await page.keyboard.down("Shift");
    await expect(dot).toHaveCount(1);
    await page.mouse.move(box.x - 5, y);
    await expect(dot).toHaveCount(0);
    await page.keyboard.up("Shift");
});
