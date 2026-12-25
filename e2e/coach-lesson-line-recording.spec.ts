import {
    dialogScreenshot,
    expect,
    playBoardMove,
    scrollbarFreeScreenshot,
    test,
    waitForFontsSettled,
    waitForTransitionsSettled,
} from "./fixtures";

const BLACK_TO_MOVE = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

test("lesson dialog records a line from a Black-to-move position and Take back removes it", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({});
    await page.goto("/coach?section=notebook&kind=lesson");
    await page.getByTestId("notebook-new-button").click();
    const dialog = page.getByTestId("notebook-entry-dialog");
    await expect(dialog).toBeVisible();

    await dialog.getByTestId("notebook-dialog-position").fill(BLACK_TO_MOVE);
    const preview = dialog.getByTestId("notebook-dialog-board-preview");
    await preview.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await expect(preview.locator(".cg-wrap.manipulable")).toBeVisible();

    const board = preview.locator("cg-board");
    // A board that takes moves shows the hand, so the recording can be found before trying it.
    expect(await board.evaluate((element) => getComputedStyle(element).cursor)).toBe("pointer");
    // The hand follows the wrapper's data-takes-input, not Chessground's `manipulable` alone, which
    // stays on a board that has stopped taking moves.
    expect(
        await board.evaluate((element) => {
            const wrap = element.closest(".cg-wrap.manipulable")!;
            wrap.removeAttribute("data-takes-input");
            const cursor = getComputedStyle(element).cursor;
            wrap.setAttribute("data-takes-input", "true");
            return cursor;
        }),
    ).not.toBe("pointer");
    await playBoardMove(page, board, "e7", "e5");
    await expect(dialog.getByTestId("notebook-dialog-line")).toHaveValue("1... e5");
    await expect(preview.locator("square.last-move:visible")).toHaveCount(2);

    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await waitForTransitionsSettled(page);
    // The whole dialog, not its content, which runs on below the window and shows the page there.
    const modal = page.getByRole("dialog", { name: "New notebook entry", exact: true });
    await expect(modal).toHaveScreenshot("lesson-line-recorded.png", {
        stylePath: [scrollbarFreeScreenshot, dialogScreenshot],
    });

    await dialog.getByTestId("notebook-dialog-take-back").click();
    await expect(dialog.getByTestId("notebook-dialog-line")).toHaveValue("");
    await expect(preview.locator("square.last-move:visible")).toHaveCount(0);

    await playBoardMove(page, board, "g8", "f6");
    await expect(dialog.getByTestId("notebook-dialog-line")).toHaveValue("1... Nf6");
});
