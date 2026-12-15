import type { Token } from "../src/bindings/generated";
import {
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    pgnFileCommands,
    preserveStorageForReload,
    scrollbarFreeScreenshot,
    selectFilesTreeRow,
    test,
    waitForFontsSettled,
} from "./fixtures";

// A game with saved evaluations and a comment, opened in table view.
const tokens: Token[] = [
    { type: "Header", value: { tag: "White", value: "Anna" } },
    { type: "Header", value: { tag: "Black", value: "Ben" } },
    { type: "Header", value: { tag: "Result", value: "1-0" } },
    { type: "San", value: "e4" },
    { type: "Comment", value: "[%eval 0.3] The most direct start." },
    { type: "San", value: "e5" },
    { type: "Comment", value: "[%eval 0.4]" },
    { type: "San", value: "Nf3" },
    { type: "Comment", value: "[%eval 0.5]" },
    { type: "Outcome", value: "1-0" },
];

test("Show evaluations hides the evaluation numbers in the notation, keeps comments, and is remembered", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
            lex_pgn: { pgnTokens: { [filesWorkspaceFixture.pgnGame]: tokens } },
        }),
    });
    await page.addInitScript(() => {
        localStorage.setItem("table-view", JSON.stringify(true));
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(page).toHaveURL("/");

    const notation = page.locator("#bottomRight");
    const comment = notation.getByText("The most direct start.", { exact: true });
    const evaluation = (text: string) => notation.getByText(text, { exact: true });
    await expect(comment).toBeVisible();
    await expect(evaluation("+0.3")).toBeVisible();
    await expect(evaluation("+0.5")).toBeVisible();

    const viewOptions = notation.getByRole("button", { name: "View options", exact: true });
    const item = page.getByRole("menuitemcheckbox", { name: "Show evaluations", exact: true });
    await viewOptions.click();
    await expect(item).toHaveAttribute("aria-checked", "true");
    await item.click();
    await expect(item).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Escape");

    // The numbers go; the comment and the moves stay.
    await expect(evaluation("+0.3")).toHaveCount(0);
    await expect(evaluation("+0.5")).toHaveCount(0);
    await expect(comment).toBeVisible();
    await expect(notation.getByRole("button", { name: "e5", exact: true })).toBeVisible();
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(notation).toHaveScreenshot("notation-evaluations-off.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Switching comments off and on again does not bring the numbers back.
    const commentsItem = page.getByRole("menuitemcheckbox", { name: "Show comments", exact: true });
    await viewOptions.click();
    await commentsItem.click();
    await expect(commentsItem).toHaveAttribute("aria-checked", "false");
    await expect(comment).toHaveCount(0);
    await expect(evaluation("+0.3")).toHaveCount(0);
    await commentsItem.click();
    await expect(commentsItem).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(comment).toBeVisible();
    await expect(evaluation("+0.3")).toHaveCount(0);

    // A preference: still off after a restart, back on with the switch.
    await preserveStorageForReload(page);
    await expect(page).toHaveURL("/");
    await expect(notation.getByRole("button", { name: "e5", exact: true })).toBeVisible();
    await expect(evaluation("+0.3")).toHaveCount(0);
    await notation.getByRole("button", { name: "View options", exact: true }).click();
    await expect(item).toHaveAttribute("aria-checked", "false");
    await item.click();
    await page.keyboard.press("Escape");
    await expect(evaluation("+0.3")).toBeVisible();
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});
