// jsdom has no scrollIntoView. Mantine calls it while it moves the active option of an open
// list, so a test that opens one installs this for as long as it needs it. The returned function
// puts back what was there. Pass a function to see the calls.
export function stubScrollIntoView(
    scroll: (this: Element, options?: boolean | ScrollIntoViewOptions) => void = () => {},
): () => void {
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Element.prototype.scrollIntoView = scroll;
    return () => {
        if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
        else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    };
}
