import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import type { MosaicNode } from "react-mosaic-component";
import { z } from "zod";
import {
    arrangementLeaves,
    type EngineAreaId,
    isEngineArea,
    isPanelArea,
    MAX_ENGINE_AREAS,
    PANEL_AREA_IDS,
    type PanelAreaId,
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

/** Puts `area` last, beside the area that was last, so two areas share the window side by side. */
export function addWindowArea(layout: WindowLayout | null, area: WindowAreaId): WindowLayout {
    if (layout === null) return area;
    if (arrangementLeaves(layout).includes(area)) return layout;
    const insert = (node: WindowLayout, direction: "row" | "column"): WindowLayout =>
        typeof node === "string"
            ? { direction, first: node, second: area }
            : { ...node, second: insert(node.second, node.direction === "row" ? "column" : "row") };
    return insert(layout, "row");
}
