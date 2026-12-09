import { expect, test } from "vitest";
import { pageKindOf } from "./pageKind";

test("a database tab is a Library page for the Assistant and the Coach", () => {
    expect(pageKindOf("/database-tabs/0b0b0b0b-0000-4000-8000-000000000001")).toBe("library");
    expect(pageKindOf("/library")).toBe("library");
    expect(pageKindOf("/databases/games.db3")).toBe("library");
    expect(pageKindOf("/database-tabsX")).toBe("other");
});
