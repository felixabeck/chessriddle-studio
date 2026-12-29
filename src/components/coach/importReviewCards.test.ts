import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { showRefusedField } from "./importReviewCards";

const before = Element.prototype.scrollIntoView;
beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
    Element.prototype.scrollIntoView = before;
    document.body.innerHTML = "";
});

test("the refused field of the editor is shown, not another refused field of the card", () => {
    document.body.innerHTML = `<div id="card" tabindex="-1">
    <input id="position" aria-invalid="true" />
    <div data-review-editor><input id="title" /><input id="group" aria-invalid="true" /></div>
  </div>`;
    showRefusedField("card");
    expect(document.activeElement?.id).toBe("group");
});

test("without a refused field in the editor the card itself is shown", () => {
    document.body.innerHTML = `<div id="card" tabindex="-1">
    <input id="position" aria-invalid="true" />
    <div data-review-editor><input id="title" /></div>
  </div>`;
    showRefusedField("card");
    expect(document.activeElement?.id).toBe("card");
});
