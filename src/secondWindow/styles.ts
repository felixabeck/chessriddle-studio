const SHEETS = 'link[rel="stylesheet"], style';

/**
 * The app's style sheets: those in the head (bundled, and added later with lazy chunks) and those
 * the app shell renders at the top of its root (theme variables, piece set).
 */
function appSheets(appRoot: HTMLElement | null): Element[] {
    return [
        ...document.head.querySelectorAll(SHEETS),
        ...[...(appRoot?.children ?? [])].filter((child) => child.matches(SHEETS)),
    ];
}

function copySheet(source: Element, into: Document): Element {
    const copy = into.importNode(source, true);
    // `about:blank` has no base address of its own to resolve against.
    if (source instanceof HTMLLinkElement) copy.setAttribute("href", source.href);
    return copy;
}

function copyRootAttributes(target: HTMLElement): void {
    const source = document.documentElement;
    for (const name of target.getAttributeNames()) {
        if (!source.hasAttribute(name)) target.removeAttribute(name);
    }
    for (const { name, value } of source.attributes) {
        if (target.getAttribute(name) !== value) target.setAttribute(name, value);
    }
}

/** A sheet that answers neither way must not keep the panels out of the window. */
const SHEET_TIMEOUT_MS = 3000;

function sheetLoaded(link: Element): Promise<void> {
    return new Promise((resolve) => {
        const done = () => {
            window.clearTimeout(timer);
            resolve();
        };
        const timer = window.setTimeout(done, SHEET_TIMEOUT_MS);
        link.addEventListener("load", done, { once: true });
        link.addEventListener("error", done, { once: true });
    });
}

export interface MirroredStyles {
    /** Settles once the sheets present at the start apply, so nothing is drawn without them. */
    ready: Promise<void>;
    end: () => void;
}

/**
 * Gives `target` the main document's look and keeps it: style sheets in their order, and the root
 * attributes that carry theme, text size and language.
 */
export function mirrorAppStyles(target: Document): MirroredStyles {
    const appRoot = document.getElementById("app");
    const copies = new Map<Element, Element>();

    const syncSheets = () => {
        const sources = appSheets(appRoot);
        for (const [source, copy] of copies) {
            if (sources.includes(source)) continue;
            copy.remove();
            copies.delete(source);
        }
        let previous: Element | null = null;
        for (const source of sources) {
            let copy = copies.get(source);
            if (!copy || !copy.isEqualNode(copySheet(source, target))) {
                const next = copySheet(source, target);
                copy?.replaceWith(next);
                copy = next;
                copies.set(source, copy);
            }
            const place: Element | null = previous
                ? previous.nextElementSibling
                : target.head.firstElementChild;
            if (place !== copy) target.head.insertBefore(copy, place);
            previous = copy;
        }
    };
    const syncRoot = () => copyRootAttributes(target.documentElement);

    const sheetObserver = new MutationObserver(() => {
        syncSheets();
        observeSheets();
    });
    const observeSheets = () => {
        sheetObserver.observe(document.head, {
            attributes: true,
            characterData: true,
            childList: true,
            subtree: true,
        });
        if (!appRoot) return;
        sheetObserver.observe(appRoot, { childList: true });
        for (const child of appRoot.children) {
            if (!child.matches(SHEETS)) continue;
            sheetObserver.observe(child, {
                attributes: true,
                characterData: true,
                childList: true,
                subtree: true,
            });
        }
    };
    const rootObserver = new MutationObserver(syncRoot);

    syncSheets();
    const links = [...copies.values()].filter((copy) => copy.matches("link"));
    const ready = Promise.all(links.map(sheetLoaded)).then(() => undefined);
    syncRoot();
    observeSheets();
    rootObserver.observe(document.documentElement, { attributes: true });
    return {
        ready,
        end: () => {
            sheetObserver.disconnect();
            rootObserver.disconnect();
        },
    };
}
