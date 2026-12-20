/**
 * Lets code that runs in the main window serve elements that live in the second window.
 *
 * The second window has no script of its own: React portals from the main window render into its
 * document. Code and libraries register input listeners on the global `window` and `document`,
 * build observers from the global constructors and test elements with `instanceof`, and all three
 * belong to the main window only. While a second window is attached, this module and `attach`
 * - also registers those listeners on the second window's counterparts, so they get the real
 *   events with their real targets and `preventDefault`,
 * - builds each observer from the constructors of the observed element's own window (WebKit never
 *   reports an element of another document again), and
 * - lets `instanceof` against the main window's DOM classes accept the second window's objects.
 */

import type { DropWindow } from "@/bindings";

/** Input a user gives in a window. Lifecycle events (`pagehide`, `resize`, ...) stay apart. */
const MIRRORED_EVENT = /^(key|pointer|mouse|touch|drag|composition)|^(gotpointer|lostpointer)/;
const MIRRORED_EVENTS = new Set([
    "auxclick",
    "beforeinput",
    "blur",
    "click",
    "contextmenu",
    "copy",
    "cut",
    "dblclick",
    "drop",
    "focus",
    "focusin",
    "focusout",
    "input",
    "paste",
    "selectionchange",
    "wheel",
]);

type Registration = {
    type: string;
    listener: EventListenerOrEventListenerObject;
    /** What is registered: the listener itself, or a wrapper that also ends a `once` listener. */
    run: EventListenerOrEventListenerObject;
    capture: boolean;
    options: AddEventListenerOptions;
};

type MirroredTarget = {
    registrations: Set<Registration>;
    counterpart: (view: Window) => EventTarget;
};

export type DomView = Window & typeof globalThis;

const mirroredTargets: MirroredTarget[] = [];
let attached: DomView | null = null;
let installed = false;

function isMirrored(type: string): boolean {
    return MIRRORED_EVENTS.has(type) || MIRRORED_EVENT.test(type);
}

function mirrorRegistrations(
    target: EventTarget,
    counterpart: MirroredTarget["counterpart"],
): void {
    const nativeAdd = target.addEventListener;
    const nativeRemove = target.removeEventListener;
    const registrations = new Set<Registration>();
    mirroredTargets.push({ registrations, counterpart });

    const end = (registration: Registration) => {
        if (!registrations.delete(registration)) return;
        const { type, run, capture } = registration;
        nativeRemove.call(target, type, run, capture);
        if (attached) counterpart(attached).removeEventListener(type, run, capture);
    };
    const find = (type: string, listener: unknown, capture: boolean) =>
        [...registrations].find(
            (entry) =>
                entry.type === type && entry.listener === listener && entry.capture === capture,
        );

    target.addEventListener = (
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        rawOptions?: boolean | AddEventListenerOptions,
    ) => {
        if (!listener || !isMirrored(type)) {
            nativeAdd.call(target, type, listener, rawOptions);
            return;
        }
        const { signal, ...options } =
            typeof rawOptions === "object" ? rawOptions : { capture: rawOptions === true };
        const capture = options.capture === true;
        if (signal?.aborted || find(type, listener, capture)) return;
        const registration: Registration = { type, listener, run: listener, capture, options };
        if (options.once) {
            registration.run = (event: Event) => {
                end(registration);
                if (typeof listener === "function") listener.call(event.currentTarget, event);
                else listener.handleEvent(event);
            };
        }
        registrations.add(registration);
        nativeAdd.call(target, type, registration.run, options);
        if (attached) counterpart(attached).addEventListener(type, registration.run, options);
        signal?.addEventListener("abort", () => end(registration), { once: true });
    };
    target.removeEventListener = (
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        rawOptions?: boolean | EventListenerOptions,
    ) => {
        const capture = typeof rawOptions === "object" ? rawOptions.capture === true : !!rawOptions;
        const registration = find(type, listener, capture);
        if (registration) end(registration);
        else nativeRemove.call(target, type, listener, rawOptions);
    };
}

function viewOf(node: Node): DomView {
    const view = (node.ownerDocument ?? (node as Document)).defaultView;
    return (view ?? window) as DomView;
}

/** One native observer per window, created from that window's own constructor. */
class PerWindow<Native extends { disconnect(): void }> {
    private readonly observers = new Map<DomView, Native>();

    constructor(private readonly create: (view: DomView) => Native) {}

    for(view: DomView): Native {
        let observer = this.observers.get(view);
        if (!observer) {
            observer = this.create(view);
            this.observers.set(view, observer);
        }
        return observer;
    }

    all(): Native[] {
        return [...this.observers.values()];
    }

    disconnect(): void {
        for (const observer of this.observers.values()) observer.disconnect();
        this.observers.clear();
    }
}

function windowAwareResizeObserver(Native: typeof ResizeObserver): typeof ResizeObserver {
    return class WindowAwareResizeObserver implements ResizeObserver {
        private readonly observers: PerWindow<ResizeObserver>;

        constructor(callback: ResizeObserverCallback) {
            this.observers = new PerWindow((view) => {
                const Constructor = view === window ? Native : view.ResizeObserver;
                return new Constructor((entries) => callback.call(this, entries, this));
            });
        }

        observe(target: Element, options?: ResizeObserverOptions): void {
            this.observers.for(viewOf(target)).observe(target, options);
        }

        unobserve(target: Element): void {
            for (const observer of this.observers.all()) observer.unobserve(target);
        }

        disconnect(): void {
            this.observers.disconnect();
        }
    };
}

function windowAwareIntersectionObserver(
    Native: typeof IntersectionObserver,
): typeof IntersectionObserver {
    return class WindowAwareIntersectionObserver implements IntersectionObserver {
        private readonly observers: PerWindow<IntersectionObserver>;
        private readonly reference: IntersectionObserver;

        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
            const create = (view: DomView) => {
                const Constructor = view === window ? Native : view.IntersectionObserver;
                return new Constructor((entries) => callback.call(this, entries, this), options);
            };
            this.observers = new PerWindow(create);
            // Validates the options now, as the native constructor does, and answers the getters.
            this.reference = this.observers.for(options?.root ? viewOf(options.root) : window);
        }

        get root() {
            return this.reference.root;
        }

        get rootMargin() {
            return this.reference.rootMargin;
        }

        get scrollMargin() {
            return this.reference.scrollMargin;
        }

        get thresholds() {
            return this.reference.thresholds;
        }

        observe(target: Element): void {
            this.observers.for(viewOf(target)).observe(target);
        }

        unobserve(target: Element): void {
            for (const observer of this.observers.all()) observer.unobserve(target);
        }

        disconnect(): void {
            this.observers.disconnect();
        }

        takeRecords(): IntersectionObserverEntry[] {
            return this.observers.all().flatMap((observer) => observer.takeRecords());
        }
    };
}

/** Runs once, before any module registers a global listener. Without a second window it is inert. */
export function installRealmBridge(): void {
    if (installed) return;
    installed = true;
    mirrorRegistrations(window, (view) => view);
    mirrorRegistrations(document, (view) => view.document);
    mirrorRegistrations(document.documentElement, (view) => view.document.documentElement);
    window.ResizeObserver = windowAwareResizeObserver(window.ResizeObserver);
    window.IntersectionObserver = windowAwareIntersectionObserver(window.IntersectionObserver);
}

/** Every target whose listeners reach the second window, for `attach`. */
export function mirroredListeners(): readonly MirroredTarget[] {
    return mirroredTargets;
}

export function attachedView(): DomView | null {
    return attached;
}

export function setAttachedView(view: DomView | null): void {
    attached = view;
}

/** The document the user works in: the second window's while that window has the focus. */
export function focusedDocument(): Document {
    return attached?.document.hasFocus() ? attached.document : document;
}

/** The document of the window an operating-system drag is over; none once that window is gone. */
export function dropDocument(window: DropWindow): Document | undefined {
    return window === "main" ? document : attached?.document;
}

/** Every open document of the app, the main window's first. */
export function openDocuments(): Document[] {
    return attached ? [document, attached.document] : [document];
}
