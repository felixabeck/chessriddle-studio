import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import type { MosaicNode } from "react-mosaic-component";
import { z } from "zod";
import {
    arrangementLeaves,
    type BoardArrangement,
    engineAreaId,
    type EngineAreaId,
    isEngineArea,
    isPanelArea,
    MAX_ENGINE_AREAS,
    PANEL_AREA_IDS,
    type PanelAreaId,
    removeLeaf,
    switchEngineArea,
    validateMosaicTree,
} from "./boardArrangement";
import { createZodStorage } from "./utils";

/** What the second window can show: every area of the analysis board but the board and its tabs. */
export type WindowAreaId = PanelAreaId | EngineAreaId | "bottomRight";
export type WindowLayout = MosaicNode<WindowAreaId>;

const SECOND_WINDOW_KEY = "second-window";
const SECOND_WINDOW_VERSION = 1 as const;

const MAX_WINDOW_AREAS = PANEL_AREA_IDS.length + MAX_ENGINE_AREAS + 1;
const WINDOW_LAYOUT_BOUNDS = {
    maxNodes: 2 * MAX_WINDOW_AREAS - 1,
    maxDepth: MAX_WINDOW_AREAS - 1,
};

function isWindowAreaId(id: string): id is WindowAreaId {
    return id === "bottomRight" || isPanelArea(id) || isEngineArea(id);
}

const windowLayoutSchema = z.custom<WindowLayout>(
    (value) => validateMosaicTree(value, isWindowAreaId, WINDOW_LAYOUT_BOUNDS) !== null,
);

const secondWindowSchema = z.object({
    version: z.literal(SECOND_WINDOW_VERSION),
    layout: windowLayoutSchema.nullable(),
    screen: z
        .object({ name: z.string().nullable(), count: z.number().int().nonnegative() })
        .nullable(),
});

export type SecondWindowState = z.infer<typeof secondWindowSchema>;

const EMPTY_STATE: SecondWindowState = {
    version: SECOND_WINDOW_VERSION,
    layout: null,
    screen: null,
};

/**
 * The areas the user put into the second window and the screen it was on. The layout outlives the
 * window: it is what the next start restores, so it never says by itself where a panel is now.
 * `secondWindowAreasAtom` does.
 */
export const secondWindowStateAtom = atomWithStorage<SecondWindowState>(
    SECOND_WINDOW_KEY,
    EMPTY_STATE,
    createZodStorage(secondWindowSchema, localStorage),
    { getOnInit: true },
);

/** The open second window, as long as its document can be drawn into. */
export interface SecondWindowView {
    window: Window;
    /** Holds the window's layout. */
    root: HTMLElement;
    /** Holds the menus, hints and dialogs of what the window shows. */
    portalRoot: HTMLElement;
    /** Where the board draws an area of the window. */
    slot: (area: WindowAreaId) => HTMLDivElement;
}

export const secondWindowViewAtom = atom<SecondWindowView | null>(null);

const NO_AREAS: ReadonlySet<WindowAreaId> = new Set();

/** The areas that are in the second window now; none while it is closed. */
export const secondWindowAreasAtom = atom<ReadonlySet<WindowAreaId>>((get) => {
    if (get(secondWindowViewAtom) === null) return NO_AREAS;
    const { layout } = get(secondWindowStateAtom);
    return layout === null ? NO_AREAS : new Set(arrangementLeaves(layout));
});

/**
 * The panels the analysis board in the main window does not have, for example Repertoire beside an
 * ordinary game. Empty while no analysis board is shown.
 */
export const boardAbsentPanelsAtom = atom<ReadonlySet<PanelAreaId>>(new Set<PanelAreaId>());

/**
 * Puts `area` last, beside the area that was last, so two areas share the window side by side. A
 * layout kept from an earlier run can already hold the most engines; its first one then makes room.
 */
export function addWindowArea(layout: WindowLayout | null, area: WindowAreaId): WindowLayout {
    if (layout === null) return area;
    const leaves = arrangementLeaves(layout);
    if (leaves.includes(area)) return layout;
    const engines = leaves.filter(isEngineArea);
    if (isEngineArea(area) && engines.length >= MAX_ENGINE_AREAS) {
        return addWindowArea(removeLeaf<WindowAreaId>(layout, engines[0]), area);
    }
    const insert = (node: WindowLayout, direction: "row" | "column"): WindowLayout =>
        typeof node === "string"
            ? { direction, first: node, second: area }
            : { ...node, second: insert(node.second, node.direction === "row" ? "column" : "row") };
    return insert(layout, "row");
}

/** `layout` without the engines that were deleted; those only switched off keep their place. */
export function withoutDeletedEngines(
    layout: WindowLayout,
    engines: readonly { id: string }[],
): WindowLayout | null {
    const known = new Set(engines.map(({ id }) => engineAreaId(id)));
    return arrangementLeaves(layout)
        .filter((area): area is EngineAreaId => isEngineArea(area) && !known.has(area))
        .reduce<WindowLayout | null>((rest, area) => rest && removeLeaf(rest, area), layout);
}

/**
 * Puts the engine `to` in the place of the card of `from`, on the board and in the second window:
 * the two trade places when `to` has a card in either, otherwise `from` goes back to the Engines
 * list. The layouts are returned unchanged when `from` has no card any more.
 */
export function switchEngineCards(
    board: BoardArrangement,
    layout: WindowLayout | null,
    from: EngineAreaId,
    to: EngineAreaId,
    toIsShown: boolean,
): { board: BoardArrangement; layout: WindowLayout | null } {
    const leaves = [...arrangementLeaves(board), ...(layout ? arrangementLeaves(layout) : [])];
    if (from === to || !leaves.includes(from)) return { board, layout };
    return {
        // The board itself is never an engine, so its tree never runs empty.
        board: switchEngineArea(board, from, to, toIsShown) ?? board,
        layout: layout && switchEngineArea(layout, from, to, toIsShown),
    };
}

/** The engines that have a card of their own, on the board or in the second window. */
export function enginesOutsideList(shown: {
    shownEngineAreas: ReadonlySet<EngineAreaId>;
    windowAreas: ReadonlySet<WindowAreaId>;
}): ReadonlySet<EngineAreaId> {
    return new Set([...shown.shownEngineAreas, ...[...shown.windowAreas].filter(isEngineArea)]);
}
