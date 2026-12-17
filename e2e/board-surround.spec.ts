import type { Page } from "@playwright/test";
import { expect, goToSettings, test, waitForTransitionsSettled } from "./fixtures";

const STRIP_PX = 16;

async function openBoard(
    page: Page,
    { border, coordinates }: { border: boolean; coordinates: "no" | "outside" },
) {
    await page.addInitScript(
        (stored) => {
            localStorage.setItem("board-border", String(stored.border));
            localStorage.setItem("show-coordinates-v2", JSON.stringify(stored.coordinates));
            localStorage.setItem("board-animation-speed", JSON.stringify("off"));
        },
        { border, coordinates },
    );
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await expect(page.locator("#left cg-board")).toBeVisible();
}

/** How far the surround reaches past the painted squares, and how far each label is off its square. */
async function geometry(page: Page) {
    return page.locator("#left [data-board-surround]").evaluate((surround) => {
        const board = document.querySelector("#left cg-container")!.getBoundingClientRect();
        const outer = surround.getBoundingClientRect();
        const square = board.width / 8;
        const offsets = (name: string, axis: "x" | "y") =>
            [...surround.querySelectorAll(`[data-outside-${name}] > span`)].map((label, index) => {
                const box = label.getBoundingClientRect();
                const centre =
                    axis === "x"
                        ? box.left + box.width / 2 - board.left
                        : box.top + box.height / 2 - board.top;
                return Math.abs(centre - (index + 0.5) * square);
            });
        return {
            left: board.left - outer.left,
            top: board.top - outer.top,
            right: outer.right - board.right,
            bottom: outer.bottom - board.bottom,
            aspect: board.width - board.height,
            labelOffsets: [...offsets("files", "x"), ...offsets("ranks", "y")],
        };
    });
}

for (const { name, border, coordinates, right, top } of [
    { name: "border", border: true, coordinates: "no", right: STRIP_PX, top: STRIP_PX },
    { name: "outside", border: false, coordinates: "outside", right: 0, top: 0 },
    {
        name: "border-outside",
        border: true,
        coordinates: "outside",
        right: STRIP_PX,
        top: STRIP_PX,
    },
] as const) {
    test(`board-surround: ${name} fits the squares, stays in view and leaves the board playable`, async ({
        page,
        assertNoHorizontalOverflow,
    }) => {
        await openBoard(page, { border, coordinates });
        await expect.poll(async () => (await geometry(page)).left).toBeCloseTo(STRIP_PX, 0);
        const measured = await geometry(page);
        expect(measured.bottom).toBeCloseTo(STRIP_PX, 0);
        expect(measured.right).toBeCloseTo(right, 0);
        expect(measured.top).toBeCloseTo(top, 0);
        expect(measured.aspect).toBeCloseTo(0, 0);
        expect(measured.labelOffsets).toHaveLength(coordinates === "outside" ? 16 : 0);
        for (const offset of measured.labelOffsets) expect(offset).toBeLessThan(1);
        await expect(page.locator("#left coords")).toHaveCount(0);

        // The whole surround lies inside its column.
        const [outer, column] = await Promise.all([
            page.locator("#left [data-board-surround]").boundingBox(),
            page.locator("#left").boundingBox(),
        ]);
        expect(outer!.x).toBeGreaterThanOrEqual(column!.x);
        expect(outer!.y + outer!.height).toBeLessThanOrEqual(column!.y + column!.height);
        expect(outer!.x + outer!.width).toBeLessThanOrEqual(column!.x + column!.width);
        await assertNoHorizontalOverflow();

        // Moves still land on the squares under the pointer.
        const board = (await page.locator("#left cg-board").boundingBox())!;
        const click = (file: number, rank: number) =>
            page.mouse.click(
                board.x + ((file + 0.5) * board.width) / 8,
                board.y + ((7.5 - rank) * board.height) / 8,
            );
        await click(4, 1);
        await click(4, 3);
        await expect(page.locator("#left cg-board square.last-move:visible")).toHaveCount(2);

        await page.mouse.move(0, 0);
        await waitForTransitionsSettled(page);
        await expect(page.locator("#left")).toHaveScreenshot(`board-surround-${name}.png`);
    });
}

test("board-surround: the settings drive the preview, which keeps showing three ranks", async ({
    page,
}) => {
    await page.goto("/");
    await goToSettings(page);
    await page.getByRole("tab", { name: "Board", exact: true }).click();
    const preview = page.getByTestId("board-settings-preview");
    await expect(preview.locator("cg-board")).toBeVisible();
    await expect(preview.locator("[data-board-surround]")).toHaveCount(0);

    await page.getByRole("textbox", { name: "Coordinates", exact: true }).click();
    await page.getByRole("option", { name: "Outside the board", exact: true }).click();
    await page.getByRole("switch", { name: "Board Border", exact: true }).check();
    const surround = preview.locator("[data-board-surround='border']");
    await expect(surround.locator("[data-outside-files] > span")).toHaveCount(8);

    const sizes = () =>
        preview.evaluate((element) => ({
            window: element.getBoundingClientRect().height,
            box: element.querySelector(".cg-wrap")!.getBoundingClientRect().height,
            board: element.querySelector("cg-container")!.getBoundingClientRect().height,
        }));
    const expectThreeRanks = async () => {
        const { window, board } = await sizes();
        expect(window).toBeCloseTo((board * 3) / 8 + STRIP_PX, 0);
    };
    await expectThreeRanks();
    // Also where Chessground paints the board smaller than its box: 453px less two strips leaves
    // 421px, painted as 416px (the next multiple of 8). The default 480px leaves 448px, unrounded.
    await preview.evaluate((element) => (element.style.width = "453px"));
    await expect.poll(async () => (await sizes()).board).toBe(416);
    expect((await sizes()).box).toBeCloseTo(421, 0);
    await expectThreeRanks();
    await preview.evaluate((element) => (element.style.width = ""));
    await expect.poll(async () => (await sizes()).board).toBe(448);
    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await expect(preview).toHaveScreenshot("board-surround-settings-preview.png");

    const color = page.getByRole("textbox", { name: "Border Color", exact: true });
    await color.fill("#2E7D32");
    await expect(surround).toHaveCSS("background-color", "rgb(46, 125, 50)");
    await page.getByRole("switch", { name: "Board Border", exact: true }).uncheck();
    await expect(color).toHaveCount(0);
    await expect(preview.locator("[data-board-surround='coordinates']")).toHaveCount(1);
});
