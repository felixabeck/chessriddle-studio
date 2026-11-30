import { expect, test } from "vitest";
import type { ErrorPayload } from "@/bindings";
import { confirmationErrorMessage } from "@/components/common/ConfirmModal";
import { filesMutationErrorMessage } from "@/components/files/workspaceError";
import { databaseTreeRefusalMessage } from "./databaseTreeErrors";

const t = ((key: string, options?: { defaultValue?: string }) =>
    options?.defaultValue ?? key) as never;
const conflict = (flags: Partial<ErrorPayload>): ErrorPayload => ({
    tag: "backend-error",
    category: "conflict",
    message: "refused",
    ...flags,
});

test.each([
    [{ folderNotEmpty: true }, "The folder is not empty"],
    [{ crossDevice: true }, "within the same drive"],
    [{ databaseBusy: true }, "is in use"],
] as const)("a %o refusal names its cause in every Library surface", (flags, text) => {
    const error = conflict(flags);
    expect(databaseTreeRefusalMessage(error, t)).toContain(text);
    // The dialogs' formatter checks it before the generic "collection changed" conflict text.
    expect(filesMutationErrorMessage(error, "fallback", t)).toContain(text);
    expect(confirmationErrorMessage(error, t)).toContain(text);
});

test("other errors keep their existing wording", () => {
    expect(databaseTreeRefusalMessage(conflict({}), t)).toBeNull();
    expect(filesMutationErrorMessage(conflict({}), "fallback", t)).toContain("collection state");
    expect(
        confirmationErrorMessage({ ...conflict({}), category: "operation-and-cleanup" }, t),
    ).toContain("cleanup could not finish");
});
