import { expect, test, vi } from "vitest";
import { askChangedForm, hasChangedForm, registerChangedForm } from "./openForms";

test("changed forms are asked from the last one on, each once, before the quit goes on", () => {
    const asked: string[] = [];
    const discarding = (name: string) => (then: () => void) => {
        asked.push(name);
        then();
    };
    registerChangedForm(discarding("entry"));
    registerChangedForm(discarding("its position"));
    const gate = vi.fn();
    const quit = () => {
        if (!askChangedForm(quit)) gate();
    };
    quit();
    expect(asked).toEqual(["its position", "entry"]);
    expect(gate).toHaveBeenCalledOnce();
});

test("a form that keeps its text ends the quit and is asked again by the next one", () => {
    const ask = vi.fn();
    const unregister = registerChangedForm(ask);
    const quit = vi.fn();
    expect(askChangedForm(quit)).toBe(true);
    expect(askChangedForm(quit)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(quit).not.toHaveBeenCalled();
    unregister();
    expect(hasChangedForm()).toBe(false);
    expect(askChangedForm(quit)).toBe(false);
});
