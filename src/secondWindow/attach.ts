import { attachedView, type DomView, mirroredListeners, setAttachedView } from "./realm";

// Apart from `realm`, which every start loads: only an opened second window needs this.

const DOM_CLASS = /^(Node|Element|Text|Document|DocumentFragment|(HTML|SVG)\w*Element|\w*Event)$/;
const ordinaryHasInstance = Function.prototype[Symbol.hasInstance];

function domClasses(): [name: string, constructor: object][] {
    return Object.getOwnPropertyNames(window)
        .filter((name) => DOM_CLASS.test(name))
        .flatMap((name) => {
            const constructor: unknown = Reflect.get(window, name);
            return typeof constructor === "function" ? [[name, constructor]] : [];
        });
}

function acceptInstancesOf(view: DomView): void {
    for (const [name, constructor] of domClasses()) {
        const counterpart: unknown = Reflect.get(view, name);
        if (typeof counterpart !== "function") continue;
        Object.defineProperty(constructor, Symbol.hasInstance, {
            configurable: true,
            // A subclass inherits this method, and only the class itself has a counterpart.
            value(this: unknown, candidate: unknown) {
                return (
                    ordinaryHasInstance.call(this as () => void, candidate) ||
                    (this === constructor && ordinaryHasInstance.call(counterpart, candidate))
                );
            },
        });
    }
}

function rejectForeignInstances(): void {
    for (const [, constructor] of domClasses()) {
        if (Object.hasOwn(constructor, Symbol.hasInstance)) {
            Reflect.deleteProperty(constructor, Symbol.hasInstance);
        }
    }
}

/** Connects the second window; returns the disconnection, which is safe on a closed window. */
export function attachRealm(view: Window): () => void {
    const target = view as DomView;
    setAttachedView(target);
    for (const { registrations, counterpart } of mirroredListeners()) {
        for (const { type, run, options } of registrations) {
            counterpart(target).addEventListener(type, run, options);
        }
    }
    acceptInstancesOf(target);
    return () => {
        if (attachedView() !== target) return;
        for (const { registrations, counterpart } of mirroredListeners()) {
            for (const { type, run, capture } of registrations) {
                counterpart(target).removeEventListener(type, run, capture);
            }
        }
        setAttachedView(null);
        rejectForeignInstances();
    };
}
