import { afterEach, beforeEach, expect, test } from "vitest";
import { type MirroredStyles, mirrorAppStyles } from "./styles";

let app: HTMLElement;
let target: Document;
let styles: MirroredStyles;

function style(text: string) {
    const element = document.createElement("style");
    element.textContent = text;
    return element;
}

const shown = () => [...target.head.children].map((sheet) => sheet.textContent);
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    document.head.replaceChildren(style("a{}"));
    app = document.createElement("div");
    app.id = "app";
    app.append(style("vars{}"), document.createElement("main"));
    document.body.append(app);
    document.documentElement.setAttribute("data-mantine-color-scheme", "dark");
    target = document.implementation.createHTMLDocument("");
    target.head.replaceChildren();
    styles = mirrorAppStyles(target);
});

afterEach(() => {
    styles.end();
    app.remove();
    document.head.replaceChildren();
    document.documentElement.removeAttribute("data-mantine-color-scheme");
});

test("copies the head's and the shell's sheets in order, and the root attributes", () => {
    expect(shown()).toEqual(["a{}", "vars{}"]);
    expect(target.documentElement.getAttribute("data-mantine-color-scheme")).toBe("dark");
});

test("follows added, changed and removed sheets and the theme", async () => {
    document.head.append(style("lazy{}"));
    app.querySelector("style")!.textContent = "vars2{}";
    document.documentElement.setAttribute("data-mantine-color-scheme", "light");
    document.documentElement.style.fontSize = "120%";
    await settled();
    expect(shown()).toEqual(["a{}", "lazy{}", "vars2{}"]);
    expect(target.documentElement.getAttribute("data-mantine-color-scheme")).toBe("light");
    expect(target.documentElement.style.fontSize).toBe("120%");

    document.head.firstElementChild!.remove();
    document.documentElement.removeAttribute("style");
    await settled();
    expect(shown()).toEqual(["lazy{}", "vars2{}"]);
    expect(target.documentElement.hasAttribute("style")).toBe(false);
});

test("a linked sheet gets its full address, since the second window has no base of its own", async () => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.setAttribute("href", "/pieces/staunty.css");
    app.prepend(link);
    await settled();
    expect(target.head.querySelector("link")!.getAttribute("href")).toBe(
        new URL("/pieces/staunty.css", document.baseURI).href,
    );
});

test("stops following at its end", async () => {
    styles.end();
    document.head.append(style("late{}"));
    await settled();
    expect(shown()).toEqual(["a{}", "vars{}"]);
});

test("is ready only once every linked sheet has answered", async () => {
    for (const name of ["one", "two"]) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = `/${name}.css`;
        document.head.append(link);
    }
    const page = document.implementation.createHTMLDocument("");
    const mirrored = mirrorAppStyles(page);
    let ready = false;
    void mirrored.ready.then(() => {
        ready = true;
    });
    const [one, two] = page.head.querySelectorAll("link");
    one.dispatchEvent(new Event("load"));
    await settled();
    expect(ready).toBe(false);
    two.dispatchEvent(new Event("error"));
    await settled();
    expect(ready).toBe(true);
    mirrored.end();
});
