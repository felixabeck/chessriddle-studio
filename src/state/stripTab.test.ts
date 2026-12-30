import { createStore, getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { defaultPanelTabAtom, defaultRepertoirePanelTabAtom, tabFamily, tabsAtom } from "./atoms";
import {
    opponentPreparationAtom,
    type StoredOpponentPreparation,
    tabPreparationViewFamily,
} from "./atoms/preparation";
import type { BoardArrangement } from "./boardArrangement";
import { boardLayoutFamily } from "./layoutStorage";
import { secondWindowStateAtom, secondWindowViewAtom } from "./secondWindow";
import { selectStripTab } from "./stripTab";
import type { Tab } from "./workspaceTypes";

vi.mock("@/platform/native", () => ({ warn: vi.fn() }));
const focusSecondWindow = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/platform/tauri", () => ({ tauri: { focusSecondWindow } }));
vi.mock("./persistError", () => ({ reportPersistError: vi.fn() }));

const withDatabaseArea: BoardArrangement = {
    direction: "row",
    first: "left",
    second: {
        direction: "column",
        first: "database",
        second: { direction: "column", first: "topRight", second: "bottomRight" },
    },
};

function makeRepertoireTab(id: string): Tab {
    return {
        value: id,
        name: "Rep",
        type: "analysis",
        gameOrigin: {
            kind: "file",
            gameNumber: 0,
            file: {
                type: "file",
                handle: { kind: "fileWorkspace", id: { id: "rep" } },
                name: "rep.pgn",
                numGames: 1,
                metadata: { type: "repertoire", tags: [] },
                lastModified: 0,
            },
        },
    };
}

function makeGameTab(id: string): Tab {
    return {
        value: id,
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "none" },
    };
}

afterEach(() => {
    localStorage.clear();
    for (const param of Array.from(tabPreparationViewFamily.getParams())) {
        tabPreparationViewFamily.remove(param);
    }
});

describe("selectStripTab", () => {
    let store: ReturnType<typeof createStore>;
    beforeEach(() => {
        store = createStore();
        store.set(tabsAtom, [makeGameTab("game-tab"), makeRepertoireTab("rep-tab")]);
        for (const kind of ["repertoire", "game", "preparation"] as const) {
            store.set(boardLayoutFamily(kind), {
                arrangement: withDatabaseArea,
                tabsHidden: true,
            });
        }
    });

    test("selects a tab that lives in the strip and shows the hidden strip only for that tab's kind", () => {
        selectStripTab(store, "rep-tab", "practice");
        expect(store.get(tabFamily("rep-tab"))).toBe("practice");
        expect(store.get(boardLayoutFamily("repertoire")).tabsHidden).toBe(false);
        expect(store.get(boardLayoutFamily("game")).tabsHidden).toBe(true);
        expect(store.get(boardLayoutFamily("preparation")).tabsHidden).toBe(true);
    });

    test("selects a panel shown as its own area without showing the strip", () => {
        selectStripTab(store, "game-tab", "database");
        expect(store.get(tabFamily("game-tab"))).toBe("database");
        expect(store.get(boardLayoutFamily("game")).tabsHidden).toBe(true);
    });

    test("a panel in the second window brings that window forward and leaves the strip alone", () => {
        store.set(secondWindowStateAtom, { version: 1, layout: "annotate", screen: null });
        store.set(secondWindowViewAtom, {
            window,
            root: document.body,
            portalRoot: document.body,
            slot: () => document.createElement("div"),
        });
        const before = store.get(tabFamily("game-tab"));
        selectStripTab(store, "game-tab", "annotate");
        expect(focusSecondWindow).toHaveBeenCalledTimes(1);
        expect(store.get(tabFamily("game-tab"))).toBe(before);
        expect(store.get(boardLayoutFamily("game")).tabsHidden).toBe(true);
    });

    test("targets the preparation kind when the tab shows the active opponent preparation", () => {
        store.set(opponentPreparationAtom, {
            id: "prep-1",
            identityKey: "k",
            inputs: { repertoireSignature: null, databases: null },
            cardDatabaseKey: "db",
            playerId: 1,
            opponentName: "Opp",
            opponentColor: "white",
            period: null,
            source: "otb",
            minGames: 1,
            scope: "fill",
            requestedPeriod: 3,
            minutes: 30,
            choices: {},
            ticks: { groups: {}, lines: {} },
            reference: { status: "none" },
            views: { gaps: [], lines: [] } as unknown as StoredOpponentPreparation["views"],
            stats: { otb: new Map(), online: null },
            games: { otb: [], online: null },
            files: [],
            partial: false,
            onlineFailed: false,
        });
        store.set(tabPreparationViewFamily("rep-tab"), {
            preparationId: "prep-1",
            landing: null,
            showAllLines: false,
        });

        selectStripTab(store, "rep-tab", "practice");
        expect(store.get(boardLayoutFamily("preparation")).tabsHidden).toBe(false);
        expect(store.get(boardLayoutFamily("repertoire")).tabsHidden).toBe(true);
        expect(store.get(boardLayoutFamily("game")).tabsHidden).toBe(true);
    });
});

describe("the strip tab a board starts on", () => {
    afterEach(() => {
        for (const id of ["start-rep", "start-game", "start-draft", "start-due"])
            tabFamily.remove(id);
    });

    test("a repertoire board starts on its Repertoire panel, also restored or as a new chapter draft", () => {
        const store = createStore();
        const opened = makeRepertoireTab("start-rep");
        const origin = makeRepertoireTab("x").gameOrigin;
        if (origin?.kind !== "file") throw new Error("a repertoire tab opens from a file");
        const draft: Tab = {
            ...makeRepertoireTab("start-draft"),
            gameOrigin: { kind: "fileDraft", file: origin.file },
        };
        // Restored tabs and drafts reach the board without openFile: only the tab list says what
        // they are.
        store.set(tabsAtom, [opened, draft, makeGameTab("start-game")]);
        expect(store.get(tabFamily("start-rep"))).toBe("repertoire");
        expect(store.get(tabFamily("start-draft"))).toBe("repertoire");
        // Another board starts on the default-panel setting.
        expect(store.get(tabFamily("start-game"))).not.toBe("repertoire");
        // A chosen panel stays chosen.
        store.set(tabFamily("start-rep"), "info");
        expect(store.get(tabFamily("start-rep"))).toBe("info");
    });

    test("a repertoire board follows its own default panel, every other board the general one", () => {
        const settings = getDefaultStore();
        settings.set(defaultPanelTabAtom, "coach");
        settings.set(defaultRepertoirePanelTabAtom, "info");
        try {
            const store = createStore();
            store.set(tabsAtom, [makeRepertoireTab("start-rep"), makeGameTab("start-game")]);
            expect(store.get(tabFamily("start-rep"))).toBe("info");
            expect(store.get(tabFamily("start-game"))).toBe("coach");
            // A later change leaves boards that exist where they are.
            settings.set(defaultRepertoirePanelTabAtom, "database");
            expect(store.get(tabFamily("start-rep"))).toBe("info");
        } finally {
            settings.set(defaultPanelTabAtom, "info");
            settings.set(defaultRepertoirePanelTabAtom, "repertoire");
        }
    });

    test("a request to open Practice starts there, and opening a repertoire keeps a hidden strip hidden", () => {
        const store = createStore();
        store.set(tabsAtom, [makeRepertoireTab("start-due")]);
        store.set(boardLayoutFamily("repertoire"), (prev) => ({ ...prev, tabsHidden: true }));
        expect(store.get(tabFamily("start-due"))).toBe("repertoire");
        expect(store.get(boardLayoutFamily("repertoire")).tabsHidden).toBe(true);
        selectStripTab(store, "start-due", "practice");
        expect(store.get(tabFamily("start-due"))).toBe("practice");
    });
});
