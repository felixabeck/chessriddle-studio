/**
 * The board tab panels on screen, and the work that waits until one of them has left it.
 *
 * A closed tab's panel stays on screen until React has drawn the next tab. Until then its panel
 * still reads the tab's stored tree, file freshness and sessions, so giving those back earlier
 * shows an error or a "checking" message in place of the board.
 */

/** Per shown panel, the work to do once it is gone. An entry ends with its panel. */
const shownPanels = new Map<string, Array<() => void>>();

/** Marks the tab's panel as shown, until the returned release. One panel per tab. */
export function holdTabPanel(tabId: string): () => void {
    const waiting: Array<() => void> = [];
    shownPanels.set(tabId, waiting);
    return () => {
        shownPanels.delete(tabId);
        for (const work of waiting.splice(0)) work();
    };
}

/** Runs `work` once the tab's panel is off screen: at once for a tab that is not shown. */
export function afterTabPanelGone(tabId: string, work: () => void): void {
    const waiting = shownPanels.get(tabId);
    if (waiting) waiting.push(work);
    else work();
}
