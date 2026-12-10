import type { Token } from "../src/bindings/generated";
import {
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    pgnFileCommands,
    selectFilesTreeRow,
    test,
    waitForFontsSettled,
    scrollbarFreeScreenshot,
} from "./fixtures";

// A game the Coach commented (area 2): its comment beside the player's on 1. e4, its variation
// 1... c5 with a line mark and a comment, and the player's own variation 1... e6 without either.
const tokens: Token[] = [
    { type: "Header", value: { tag: "Result", value: "*" } },
    { type: "San", value: "e4" },
    { type: "Comment", value: "[%crcoach Takes the centre at once.] My usual start." },
    { type: "San", value: "e5" },
    { type: "ParenOpen", value: "(" },
    { type: "San", value: "c5" },
    { type: "Comment", value: "[%crcoachline] [%crcoach The Sicilian is the sharper reply.]" },
    { type: "San", value: "Nf3" },
    { type: "ParenClose", value: ")" },
    { type: "ParenOpen", value: "(" },
    { type: "San", value: "e6" },
    { type: "ParenClose", value: ")" },
    { type: "San", value: "Nf3" },
    { type: "San", value: "Nc6" },
    { type: "Outcome", value: "*" },
];

for (const tableView of [false, true]) {
    test(`notation-coach-marks: the Coach's comment and variation show apart from the player's in ${tableView ? "table" : "inline"} view`, async ({
        page,
        mockScenario,
    }) => {
        await mockScenario({
            commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
                ...pgnFileCommands,
                lex_pgn: { pgnTokens: { [filesWorkspaceFixture.pgnGame]: tokens } },
            }),
        });
        await page.addInitScript((tableView) => {
            localStorage.setItem("mantine-color-scheme", "light");
            localStorage.setItem("letters", JSON.stringify("letters"));
            localStorage.setItem("table-view", JSON.stringify(tableView));
        }, tableView);
        await page.goto("/library");
        await page.getByRole("button", { name: "Choose folder", exact: true }).click();
        await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
        await page.getByRole("button", { name: "Open game", exact: true }).click();
        await expect(page).toHaveURL("/");

        const notation = page.locator("#bottomRight");
        // The marks themselves are never shown as text.
        await expect(notation).not.toContainText("crcoach");
        await expect(notation.locator("[data-notation-coach-comment]").first()).toHaveText(
            "Coach: Takes the centre at once.",
        );
        await expect(notation).toContainText("My usual start.");
        await expect(notation).toContainText("Coach: The Sicilian is the sharper reply.");
        // One tag, on the Coach's variation; the player's 1... e6 has none.
        const tags = notation.locator("[data-notation-coach-line]");
        await expect(tags).toHaveCount(1);
        await expect(tags).toHaveText("Coach");
        await expect(tags).toHaveAttribute("title", "A variation the Coach added");

        // The player's comment comes first.
        const text = (await notation.textContent()) ?? "";
        expect(text.indexOf("My usual start.")).toBeLessThan(
            text.indexOf("Takes the centre at once."),
        );

        await page.mouse.move(0, 0);
        await waitForFontsSettled(page);
        await expect(notation).toHaveScreenshot(
            `notation-coach-marks-${tableView ? "table" : "inline"}.png`,
            { stylePath: scrollbarFreeScreenshot },
        );
        await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(
            0,
        );
    });
}
