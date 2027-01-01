import { WorkspaceTabScope } from "@/state/tabScope";
import { parseUci } from "chessops";
import { createInstance } from "i18next";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import {
  cacheStoredScoresheetPhotos,
  clearAllScoresheetPhotosForTests,
  getCachedScoresheetPhoto,
  getUnsavedScoresheetPhotos,
  MAX_CACHED_SCORESHEET_PHOTOS,
  scoresheetCopyBlankTimesAtom,
  scoresheetTimeControlPickAtom,
  setUnsavedScoresheetPhotos,
} from "@/state/scoresheetPhotos";
import { CoachCommandError } from "@/platform/coach";
import { closeTreeStore, createTreeStore, type TreeStore } from "@/state/store/tree";
import {
  findScoresheetCell,
  SCORESHEET_PHOTOS_TAG,
  withScoresheetPhotoIds,
} from "@/utils/scoresheet";
import { defaultTree, getNodeAtPath, type ScoresheetReviewLayout } from "@/utils/treeReducer";
import ScoresheetPhotoPanel, {
  adjacentUnsurePath,
  formatScoresheetRemainingTokens,
} from "./ScoresheetPhotoPanel";

const catalogues = import.meta.glob<{ translation: Record<string, string> }>(
  "../../../translation/*.json",
  { eager: true, import: "default" },
);

const i18nState = vi.hoisted(() => ({ language: "en-US" }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: i18nState.language },
    t: (key: string, options?: Record<string, unknown>) => {
      if (!options) return key;
      const parts = Object.entries(options)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(",");
      return `${key}(${parts})`;
    },
  }),
}));

const mocks = vi.hoisted(() => ({
  scoresheetPickPhotos: vi.fn(),
  scoresheetStorePhotos: vi.fn(),
  scoresheetReadPhotos: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    scoresheetPickPhotos: mocks.scoresheetPickPhotos,
    scoresheetStorePhotos: (photos: string[]) => mocks.scoresheetStorePhotos(photos),
    scoresheetReadPhotos: (ids: string[], opts?: { signal?: AbortSignal }) =>
      mocks.scoresheetReadPhotos(ids, opts),
  },
}));

vi.mock("lucide-react", async (importOriginal) => {
  const Icon = () => null;
  return {
    ...(await importOriginal<typeof import("lucide-react")>()),
    Check: Icon,
    ChevronLeft: Icon,
    ChevronRight: Icon,
    ImagePlus: Icon,
    Maximize2: Icon,
    Minimize2: Icon,
  };
});

vi.mock("@/components/common/IconAction", () => ({
  default: ({ children, label, pressed, ...props }: any) => (
    <button type="button" aria-label={label} aria-pressed={pressed} {...props}>
      {children}
    </button>
  ),
}));

// Info's time-control editor is tested with GameInfo; here it only has to show and write headers.
const panelPick = vi.hoisted(() => ({ next: "3600+30" as string | undefined }));
vi.mock("@/components/common/GameInfo", () => ({
  TimeControlField: ({ headers, setHeaders, documentId }: any) => (
    <button
      type="button"
      data-time-control-field={headers.time_control ?? "none"}
      data-document-id={String(documentId)}
      onClick={() => setHeaders({ ...headers, time_control: panelPick.next })}
    />
  ),
}));

// The FIDE dialog is tested in FideInfo.test.tsx; here it records what the panel hands it.
const fideDialogs = vi.hoisted(() => ({ last: undefined as any }));
vi.mock("@/components/common/FidePlayerDialogs", () => ({
  FidePlayerDialogs: (props: any) => {
    fideDialogs.last = props;
    return props.openColor ? (
      <div data-fide-dialog={props.openColor} data-name={props.names[props.openColor]} />
    ) : null;
  },
}));

vi.mock("@mantine/core", () => ({
  Button: ({ children, leftSection, ...props }: any) => (
    <button type="button" {...props}>
      {leftSection}
      {children}
    </button>
  ),
  Group: ({ children, ...props }: any) => <div {...props}>{children}</div>,
  Text: ({ children, ...props }: any) => <div {...props}>{children}</div>,
  Switch: ({ label, size: _size, ...props }: any) => (
    <label>
      <input type="checkbox" role="switch" {...props} />
      {label}
    </label>
  ),
  Tooltip: ({ children }: any) => children,
  TextInput: ({ size: _size, ...props }: any) => <input {...props} />,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const PHOTO_1 = "data:image/jpeg;base64,AAAA";
const PHOTO_2 = "data:image/jpeg;base64,BBBB";

let host: HTMLDivElement;
let root: Root;
const createdTabs: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  clearAllScoresheetPhotosForTests();
  mocks.scoresheetStorePhotos.mockImplementation(async (photos: string[]) =>
    photos.map((_, idx) => (idx + 1).toString(16).repeat(64)),
  );
  mocks.scoresheetReadPhotos.mockResolvedValue([]);
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  for (const id of createdTabs.splice(0)) closeTreeStore(id);
  clearAllScoresheetPhotosForTests();
  sessionStorage.clear();
});

function buildReviewStore(
  tabId: string,
  options?: {
    moves?: string[];
    unsurePlies?: number[];
    variationUnsure?: boolean;
    stopped?: { ply: number; tokens: string[] };
  },
): TreeStore {
  const scratch = createTreeStore(undefined, {
    ...defaultTree(),
    scoresheetReview: options?.stopped ? { stopped: options.stopped } : {},
  });
  for (const uci of options?.moves ?? ["e2e4", "e7e5", "g1f3", "b8c6"]) {
    scratch.getState().makeMove({ payload: parseUci(uci)! });
  }
  if (options?.variationUnsure) {
    scratch.getState().goToMove([0]);
    scratch.getState().makeMove({ payload: parseUci("c7c5")! });
  }
  const clonedRoot = structuredClone(scratch.getState().root);
  for (const ply of options?.unsurePlies ?? []) {
    getNodeAtPath(clonedRoot, Array<number>(ply).fill(0)).unsure = true;
  }
  if (options?.variationUnsure) {
    getNodeAtPath(clonedRoot, [0, 1]).unsure = true;
  }
  createdTabs.push(tabId);
  return createTreeStore(tabId, {
    ...defaultTree(),
    root: clonedRoot,
    position: [],
    dirty: false,
    scoresheetReview: options?.stopped ? { stopped: options.stopped } : {},
  });
}

async function renderPanel(store: TreeStore, tabId = "tab-1") {
  await act(async () => {
    root.render(
      <WorkspaceTabScope tabId={tabId}>
        <TreeStateContext.Provider value={store}>
          <ScoresheetPhotoPanel />
        </TreeStateContext.Provider>
      </WorkspaceTabScope>,
    );
  });
}

test("shows the photo with overlay controls (enlarge top-right, page overlay only for multiple photos) and no toolbar row above", async () => {
  setUnsavedScoresheetPhotos("tab-1", [PHOTO_1]);
  const store = buildReviewStore("tab-1", { unsurePlies: [1] });
  await renderPanel(store, "tab-1");

  const img = () => host.querySelector<HTMLImageElement>("img")!;
  expect(img().src).toBe(PHOTO_1);
  expect(
    host.querySelector("[data-scoresheet-photo-size]")?.getAttribute("data-scoresheet-photo-size"),
  ).toBe("fit");
  expect(host.querySelector("[data-scoresheet-enlarge-overlay]")).not.toBeNull();
  // Single photo hides the bottom page overlay.
  expect(host.querySelector("[data-scoresheet-page-overlay]")).toBeNull();
  expect(host.querySelector("[data-scoresheet-page]")).toBeNull();

  // Multiple photos show the page overlay and switch pages; clicking enlarge toggles full size.
  await act(async () => setUnsavedScoresheetPhotos("tab-1", [PHOTO_1, PHOTO_2]));
  expect(host.querySelector("[data-scoresheet-page-overlay]")).not.toBeNull();
  expect(host.querySelector("[data-scoresheet-page]")?.textContent).toBe(
    "Scoresheet.PageOf(current=1,total=2)",
  );

  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="Scoresheet.NextPage"]')!.click();
  });
  expect(img().src).toBe(PHOTO_2);
  expect(host.querySelector("[data-scoresheet-page]")?.textContent).toBe(
    "Scoresheet.PageOf(current=2,total=2)",
  );

  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="Scoresheet.FullSize"]')!.click();
  });
  expect(
    host.querySelector("[data-scoresheet-photo-size]")?.getAttribute("data-scoresheet-photo-size"),
  ).toBe("full");
  expect(host.querySelector('[aria-label="Scoresheet.FitToPanel"]')).not.toBeNull();
  // Enlarge and page overlays stay present in full-size mode.
  expect(host.querySelector("[data-scoresheet-enlarge-overlay]")).not.toBeNull();
  expect(host.querySelector("[data-scoresheet-page-overlay]")).not.toBeNull();
});

function layoutBlock(page: number, firstMove: number, rows: number) {
  return {
    page,
    firstMove,
    rows,
    topLeft: [100, 200] as [number, number],
    topRight: [300, 200] as [number, number],
    bottomLeft: [100, 800] as [number, number],
    bottomRight: [300, 800] as [number, number],
  };
}

/** Moves 1–2 on the first photo, moves 3–22 on the second. */
function twoPageLayout(photoIds: string[] | null): ScoresheetReviewLayout {
  return { photoIds, blocks: [layoutBlock(0, 1, 2), layoutBlock(1, 3, 20)] };
}

const SIX_PLIES = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"];

function withLayout(store: TreeStore, layout: ScoresheetReviewLayout): TreeStore {
  store.setState({ scoresheetReview: { ...store.getState().scoresheetReview, layout } });
  return store;
}

const marker = () => host.querySelector("[data-scoresheet-cell-marker]");
const markerPoints = () => marker()?.querySelector("polygon")?.getAttribute("points");
const pageLabel = () => host.querySelector("[data-scoresheet-page]")?.textContent;

function expectedPoints(store: TreeStore, position: number[]): string {
  const state = store.getState();
  const cell = findScoresheetCell(state.scoresheetReview?.layout, state.root, position)!;
  return cell.quad.map(([x, y]) => `${x},${y}`).join(" ");
}

test("marks the selected move's cell, shows its page on every selection change, and leaves the page arrows free until the next one", async () => {
  setUnsavedScoresheetPhotos("tab-cell", [PHOTO_1, PHOTO_2]);
  const store = withLayout(
    buildReviewStore("tab-cell", { moves: SIX_PLIES, variationUnsure: true }),
    twoPageLayout(null),
  );
  await renderPanel(store, "tab-cell");

  // Start position: no cell, first page.
  expect(marker()).toBeNull();
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=1,total=2)");

  await act(async () => store.getState().goToMove([0]));
  expect(marker()?.getAttribute("aria-hidden")).toBe("true");
  expect(markerPoints()).toBe(expectedPoints(store, [0]));
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=1,total=2)");

  // Move 3 White sits on the second photo: the panel turns the page.
  await act(async () => store.getState().goToMove([0, 0, 0, 0, 0]));
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=2,total=2)");
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_2);
  expect(markerPoints()).toBe(expectedPoints(store, [0, 0, 0, 0, 0]));

  // A manual page turn stays, without a marker on a page that does not hold the move.
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="Scoresheet.PreviousPage"]')!.click();
  });
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=1,total=2)");
  expect(marker()).toBeNull();
  await act(async () => store.getState().setHeaders({ ...store.getState().headers, round: "4" }));
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=1,total=2)");

  // The next selection change turns the page again.
  await act(async () => store.getState().goToMove([0, 0, 0, 0, 0, 0]));
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=2,total=2)");
  expect(markerPoints()).toBe(expectedPoints(store, [0, 0, 0, 0, 0, 0]));

  // A variation move takes the cell of its ply (move 1 Black, first photo).
  await act(async () => store.getState().goToMove([0, 1]));
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=1,total=2)");
  expect(markerPoints()).toBe(expectedPoints(store, [0, 0]));

  // Full size keeps the marker.
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="Scoresheet.FullSize"]')!.click();
  });
  expect(markerPoints()).toBe(expectedPoints(store, [0, 0]));

  // Back to the start: no marker, the page stays.
  await act(async () => store.getState().goToMove([]));
  expect(marker()).toBeNull();
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=1,total=2)");
});

test("switching to a tab whose selected move is on a later photo shows that photo", async () => {
  setUnsavedScoresheetPhotos("tab-switch-a", [PHOTO_1, PHOTO_2]);
  setUnsavedScoresheetPhotos("tab-switch-b", [PHOTO_1, PHOTO_2]);
  const first = withLayout(
    buildReviewStore("tab-switch-a", { moves: SIX_PLIES }),
    twoPageLayout(null),
  );
  const second = withLayout(
    buildReviewStore("tab-switch-b", { moves: SIX_PLIES }),
    twoPageLayout(null),
  );
  // Both tabs select the same move, so only the tab differs between them.
  first.getState().goToMove([0, 0, 0, 0, 0]);
  second.getState().goToMove([0, 0, 0, 0, 0]);
  await renderPanel(first, "tab-switch-a");
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=2,total=2)");
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="Scoresheet.PreviousPage"]')!.click();
  });
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=1,total=2)");

  await renderPanel(second, "tab-switch-b");
  expect(pageLabel()).toBe("Scoresheet.PageOf(current=2,total=2)");
  expect(markerPoints()).toBe(expectedPoints(second, [0, 0, 0, 0, 0]));
});

test("a Load photo again that is overtaken by a tab switch keeps the layout", async () => {
  const loadButton = () =>
    Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Scoresheet.LoadPhotoAgain"),
    )!;
  const stale = withLayout(
    buildReviewStore("tab-stale-reload", { moves: SIX_PLIES }),
    twoPageLayout(null),
  );
  const other = buildReviewStore("tab-stale-other", { moves: SIX_PLIES });
  let finishStore: (ids: string[]) => void = () => {};
  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [{ dataUrl: PHOTO_2 }],
    skipped: 0,
    failed: 0,
  });
  mocks.scoresheetStorePhotos.mockImplementationOnce(
    () => new Promise<string[]>((resolve) => (finishStore = resolve)),
  );
  await renderPanel(stale, "tab-stale-reload");
  await act(async () => loadButton().click());

  await renderPanel(other, "tab-stale-other");
  await act(async () => finishStore(["1".repeat(64)]));
  expect(stale.getState().scoresheetReview?.layout).toEqual(twoPageLayout(null));
  expect(stale.getState().headers.other?.[SCORESHEET_PHOTOS_TAG]).toBeUndefined();
});

test("shows no marker without a layout or when the layout belongs to other photos", async () => {
  const ID_SHOWN = "a".repeat(64);
  const ID_OTHER = "b".repeat(64);
  cacheStoredScoresheetPhotos([ID_SHOWN], [PHOTO_1]);

  const plain = buildReviewStore("tab-no-layout", { moves: SIX_PLIES });
  plain.setState({ headers: withScoresheetPhotoIds(plain.getState().headers, [ID_SHOWN]) });
  await renderPanel(plain, "tab-no-layout");
  await act(async () => plain.getState().goToMove([0]));
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_1);
  expect(marker()).toBeNull();

  const other = withLayout(buildReviewStore("tab-other-photos", { moves: SIX_PLIES }), {
    photoIds: [ID_OTHER],
    blocks: [layoutBlock(0, 1, 20)],
  });
  other.setState({ headers: withScoresheetPhotoIds(other.getState().headers, [ID_SHOWN]) });
  await renderPanel(other, "tab-other-photos");
  await act(async () => other.getState().goToMove([0]));
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_1);
  expect(marker()).toBeNull();

  // The matching ids show it.
  await act(async () =>
    other.setState({
      scoresheetReview: { layout: { photoIds: [ID_SHOWN], blocks: [layoutBlock(0, 1, 20)] } },
    }),
  );
  expect(marker()).not.toBeNull();
});

test("Load photo again drops the layout whether the new photos are stored or stay unsaved", async () => {
  const loadButton = () =>
    Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Scoresheet.LoadPhotoAgain"),
    )!;
  const picked = { photos: [{ dataUrl: PHOTO_2 }], skipped: 0, failed: 0 };

  // Stored outcome: the photos are gone from memory, Load photo again stores new ones.
  const stored = withLayout(
    buildReviewStore("tab-reload-stored", { moves: SIX_PLIES }),
    twoPageLayout(null),
  );
  stored.getState().goToMove([0]);
  await renderPanel(stored, "tab-reload-stored");
  expect(host.querySelector("[data-scoresheet-no-photo]")).not.toBeNull();
  mocks.scoresheetPickPhotos.mockResolvedValueOnce(picked);
  await act(async () => loadButton().click());
  expect(stored.getState().headers.other?.[SCORESHEET_PHOTOS_TAG]).toBe("1".repeat(64));
  expect(stored.getState().scoresheetReview).toEqual({});
  expect(marker()).toBeNull();

  // Unsaved outcome: the ids stay absent and would still match the layout's `null`, so only the
  // drop keeps the old layout off the new photo.
  const unsaved = withLayout(
    buildReviewStore("tab-reload-unsaved", { moves: SIX_PLIES }),
    twoPageLayout(null),
  );
  unsaved.getState().goToMove([0]);
  await renderPanel(unsaved, "tab-reload-unsaved");
  mocks.scoresheetPickPhotos.mockResolvedValueOnce(picked);
  mocks.scoresheetStorePhotos.mockRejectedValueOnce(new CoachCommandError("photoStorage"));
  await act(async () => loadButton().click());
  expect(getUnsavedScoresheetPhotos("tab-reload-unsaved")).toEqual([PHOTO_2]);
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_2);
  expect(unsaved.getState().headers.other?.[SCORESHEET_PHOTOS_TAG]).toBeUndefined();
  expect(unsaved.getState().scoresheetReview).toEqual({});
  expect(marker()).toBeNull();
});

test("shows a no-photo-in-memory state with Load photo again when no photo is loaded, and omits Mark as checked at zero marks", async () => {
  const store = buildReviewStore("tab-empty");
  await renderPanel(store, "tab-empty");

  const empty = host.querySelector("[data-scoresheet-no-photo]");
  expect(empty?.textContent).toContain("Scoresheet.NoPhotoInMemory");
  expect(empty?.querySelector("button")?.textContent).toContain("Scoresheet.LoadPhotoAgain");
  expect(host.querySelector("img")).toBeNull();
  expect(host.querySelector("[data-scoresheet-enlarge-overlay]")).toBeNull();
  expect(host.querySelector("[data-scoresheet-page-overlay]")).toBeNull();

  // Zero unsure marks: AllMovesChecked shown, prev/next buttons disabled, Mark as checked absent, no Finish review.
  expect(host.querySelector("[data-scoresheet-unsure-count]")?.textContent).toBe(
    "Scoresheet.AllMovesChecked",
  );
  expect(
    host.querySelector<HTMLButtonElement>('[aria-label="Scoresheet.PreviousUnsure"]')!.disabled,
  ).toBe(true);
  expect(
    host.querySelector<HTMLButtonElement>('[aria-label="Scoresheet.NextUnsure"]')!.disabled,
  ).toBe(true);
  expect(
    Array.from(host.querySelectorAll("button")).some((b) =>
      b.textContent?.includes("Scoresheet.MarkAsChecked"),
    ),
  ).toBe(false);
  expect(host.textContent).not.toContain("Scoresheet.FinishReview");
});

test("counts and navigates only main-line unsure marks with wrap-around and removes Mark as checked once all are checked", async () => {
  setUnsavedScoresheetPhotos("tab-1", [PHOTO_1]);
  const store = buildReviewStore("tab-1", { unsurePlies: [2, 4], variationUnsure: true });
  await renderPanel(store, "tab-1");

  // Variation mark at [0, 1] is ignored; only the 2 main-line marks count.
  expect(host.querySelector("[data-scoresheet-unsure-count]")?.textContent).toBe(
    "Scoresheet.MovesToCheck(count=2)",
  );
  expect(host.textContent).not.toContain("Scoresheet.FinishReview");

  const nextBtn = () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Scoresheet.NextUnsure"]')!;
  const prevBtn = () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Scoresheet.PreviousUnsure"]')!;
  const markBtn = () =>
    Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Scoresheet.MarkAsChecked"),
    );

  expect(markBtn()?.disabled).toBe(true);

  await act(async () => nextBtn().click());
  expect(store.getState().position).toEqual([0, 0]);
  expect(markBtn()?.disabled).toBe(false);

  // Previous from first mark wraps to last mark.
  await act(async () => prevBtn().click());
  expect(store.getState().position).toEqual([0, 0, 0, 0]);

  // Next from last mark wraps to first mark.
  await act(async () => nextBtn().click());
  expect(store.getState().position).toEqual([0, 0]);

  await act(async () => markBtn()!.click());
  expect(getNodeAtPath(store.getState().root, [0, 0]).unsure).toBeUndefined();
  expect(store.getState().dirty).toBe(false);
  expect(store.getState().history.past).toHaveLength(0);
  expect(host.querySelector("[data-scoresheet-unsure-count]")?.textContent).toBe(
    "Scoresheet.MovesToCheck(count=1)",
  );

  // Clearing the final unsure mark removes Mark as checked and shows AllMovesChecked.
  await act(async () => nextBtn().click());
  expect(store.getState().position).toEqual([0, 0, 0, 0]);
  await act(async () => markBtn()!.click());
  expect(host.querySelector("[data-scoresheet-unsure-count]")?.textContent).toBe(
    "Scoresheet.AllMovesChecked",
  );
  expect(markBtn()).toBeUndefined();
});

test("hides the review controls row when no scoresheet review is active (reopened saved game)", async () => {
  setUnsavedScoresheetPhotos("tab-reopened", [PHOTO_1, PHOTO_2]);
  createdTabs.push("tab-reopened");
  const store = createTreeStore("tab-reopened", {
    ...defaultTree(),
    scoresheetReview: undefined,
  });
  await renderPanel(store, "tab-reopened");

  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_1);
  expect(host.querySelector("[data-scoresheet-enlarge-overlay]")).not.toBeNull();
  expect(host.querySelector("[data-scoresheet-page-overlay]")).not.toBeNull();
  expect(host.querySelector("[data-scoresheet-review-row]")).toBeNull();
  expect(host.querySelector("[data-scoresheet-unsure-count]")).toBeNull();
  expect(host.querySelector("[data-scoresheet-stop-notice]")).toBeNull();
  expect(host.querySelector("[data-scoresheet-continue]")).toBeNull();
});

test("renders the stop notice for L < ply, L = ply, L > ply (White and Black) and hides it when nothing remains", async () => {
  // Game has 4 plies (e4, e5, Nf3, Nc6).
  // L = ply = 4 (White): game ends at stop -> shows StoppedAtWhite(move=3), failed token, and all remaining tokens.
  const atStopWhite = buildReviewStore("tab-stop-w", {
    stopped: { ply: 4, tokens: ["Bb5", "a6", "Ba4"] },
  });
  await renderPanel(atStopWhite, "tab-stop-w");
  expect(host.querySelector("[data-scoresheet-stop-notice]")?.textContent).toContain(
    "Scoresheet.StoppedAtWhite(move=3)",
  );
  expect(host.querySelector("[data-scoresheet-failed-token]")?.textContent).toBe(
    "Scoresheet.CouldNotPlay(token=♗b5)",
  );
  // The default notation draws figurines; the stored sheet tokens stay English SAN.
  expect(host.querySelector("[data-scoresheet-remaining-tokens]")?.textContent).toBe(
    "3. ♗b5 a6 4. ♗a4",
  );

  // L = ply = 3 (Black): 3 plies (e4, e5, Nf3) -> shows StoppedAtBlack(move=2) and failed token.
  const atStopBlack = buildReviewStore("tab-stop-b", {
    moves: ["e2e4", "e7e5", "g1f3"],
    stopped: { ply: 3, tokens: ["Nc6", "Bb5"] },
  });
  await renderPanel(atStopBlack, "tab-stop-b");
  expect(host.querySelector("[data-scoresheet-stop-notice]")?.textContent).toContain(
    "Scoresheet.StoppedAtBlack(move=2)",
  );
  expect(host.querySelector("[data-scoresheet-failed-token]")?.textContent).toBe(
    "Scoresheet.CouldNotPlay(token=♘c6)",
  );
  expect(host.querySelector("[data-scoresheet-remaining-tokens]")?.textContent).toBe(
    "2... ♘c6 3. ♗b5",
  );

  // L < ply (4 < 6, White): game shorter than stop -> shows NextOnSheetWhite(move=4), no failed token, all tokens.
  const shorterWhite = buildReviewStore("tab-short-w", {
    stopped: { ply: 6, tokens: ["Ba4", "Nf6"] },
  });
  await renderPanel(shorterWhite, "tab-short-w");
  expect(host.querySelector("[data-scoresheet-stop-notice]")?.textContent).toContain(
    "Scoresheet.NextOnSheetWhite(move=4)",
  );
  expect(host.querySelector("[data-scoresheet-failed-token]")).toBeNull();
  expect(host.querySelector("[data-scoresheet-remaining-tokens]")?.textContent).toBe("4. ♗a4 ♘f6");

  // L < ply (4 < 5, Black): shows NextOnSheetBlack(move=3), no failed token.
  const shorterBlack = buildReviewStore("tab-short-b", {
    stopped: { ply: 5, tokens: ["a6", "Ba4"] },
  });
  await renderPanel(shorterBlack, "tab-short-b");
  expect(host.querySelector("[data-scoresheet-stop-notice]")?.textContent).toContain(
    "Scoresheet.NextOnSheetBlack(move=3)",
  );
  expect(host.querySelector("[data-scoresheet-failed-token]")).toBeNull();
  expect(host.querySelector("[data-scoresheet-remaining-tokens]")?.textContent).toBe(
    "3... a6 4. ♗a4",
  );

  // L > ply (4 > 3, White): next token is tokens[1] at ply 4 (3. White), no failed token.
  const pastStop = buildReviewStore("tab-past", {
    stopped: { ply: 3, tokens: ["Nc6", "Bb5", "a6"] },
  });
  await renderPanel(pastStop, "tab-past");
  expect(host.querySelector("[data-scoresheet-stop-notice]")?.textContent).toContain(
    "Scoresheet.NextOnSheetWhite(move=3)",
  );
  expect(host.querySelector("[data-scoresheet-failed-token]")).toBeNull();
  expect(host.querySelector("[data-scoresheet-remaining-tokens]")?.textContent).toBe("3. ♗b5 a6");

  // L - ply >= tokens.length (4 - 2 >= 2): nothing remains -> notice hidden.
  const exhausted = buildReviewStore("tab-done", {
    stopped: { ply: 2, tokens: ["Nf3", "Nc6"] },
  });
  await renderPanel(exhausted, "tab-done");
  expect(host.querySelector("[data-scoresheet-stop-notice]")).toBeNull();
});

test("the stop notice offers the closest legal moves and a typed move, and a choice continues with the sheet", async () => {
  // Reading stopped at 2... "Nc5"; the sheet goes on with 3. Bb5 and an illegal 3... "Qxf7".
  const store = buildReviewStore("tab-fix", {
    moves: ["e2e4", "e7e5", "g1f3"],
    stopped: { ply: 3, tokens: ["Nc5", "Bb5", "Qxf7", "Ba4"] },
  });
  await renderPanel(store, "tab-fix");
  expect(host.querySelector("[data-scoresheet-stop-fix]")?.textContent).toContain(
    "Scoresheet.PickCorrectMove",
  );
  expect(host.querySelector("[data-scoresheet-stop-fix]")?.textContent).toContain(
    "Scoresheet.FixOnBoardHint",
  );
  expect(correctionSuggestions()).toHaveLength(6);
  expect(correctionSuggestions()).toContain("Nc6");
  // Suggestions read in the reader's notation, figurines by default.
  expect(host.querySelector('[data-scoresheet-correction="Nc6"]')?.textContent).toBe("♘c6");

  // Typing narrows the moves; a move that no legal move matches says so.
  await typeCorrection("Qh9");
  expect(correctionSuggestions()).toEqual([]);
  expect(host.querySelector("[data-scoresheet-no-correction]")?.textContent).toBe(
    "Scoresheet.NoMatchingMove",
  );
  await typeCorrection("Nc");
  expect(correctionSuggestions()).toEqual(["Nc6"]);

  // Clicking plays the move and replays the sheet up to the next stuck move.
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-scoresheet-correction="Nc6"]')!.click(),
  );
  expect(store.getState().position).toEqual([0, 0, 0, 0, 0]);
  expect(getNodeAtPath(store.getState().root, [0, 0, 0, 0, 0]).san).toBe("Bb5");
  expect(host.querySelector("[data-scoresheet-stop-notice]")?.textContent).toContain(
    "Scoresheet.StoppedAtBlack(move=3)",
  );
  expect(host.querySelector("[data-scoresheet-failed-token]")?.textContent).toBe(
    "Scoresheet.CouldNotPlay(token=♕xf7)",
  );
  // The field starts empty for the next stuck move, and Continue stays hidden while the fix applies.
  expect(host.querySelector<HTMLInputElement>("[data-scoresheet-correction-input]")!.value).toBe(
    "",
  );
  expect(host.querySelector("[data-scoresheet-continue-button]")).toBeNull();

  // Enter plays a typed move that names exactly one legal move.
  await typeCorrection("a6");
  await pressEnterInCorrection();
  expect(getNodeAtPath(store.getState().root, [0, 0, 0, 0, 0, 0]).san).toBe("a6");
  expect(getNodeAtPath(store.getState().root, [0, 0, 0, 0, 0, 0, 0]).san).toBe("Ba4");
  expect(host.querySelector("[data-scoresheet-stop-notice]")).toBeNull();
});

function correctionSuggestions() {
  return Array.from(host.querySelectorAll<HTMLButtonElement>("[data-scoresheet-correction]")).map(
    (button) => button.dataset.scoresheetCorrection,
  );
}

async function typeCorrection(text: string) {
  const input = host.querySelector<HTMLInputElement>("[data-scoresheet-correction-input]")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressEnterInCorrection() {
  const input = host.querySelector<HTMLInputElement>("[data-scoresheet-correction-input]")!;
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

test("Enter plays a typed move only when the text names exactly one move", async () => {
  // White to move after 1. e4 e5 2. Nf3 Nc6; the sheet's "Bc5" is not legal for White.
  const store = buildReviewStore("tab-fix-enter", {
    stopped: { ply: 4, tokens: ["Bc5", "a6"] },
  });
  await renderPanel(store, "tab-fix-enter");
  const before = store.getState().root;

  // Nothing typed, or only ignored characters: Enter does nothing.
  await pressEnterInCorrection();
  await typeCorrection("+");
  await pressEnterInCorrection();
  // An ambiguous start ("B" names Bb5, Bc4, ...): Enter does nothing.
  await typeCorrection("B");
  await pressEnterInCorrection();
  // Several moves contain "4" and none is named exactly.
  await typeCorrection("4");
  await pressEnterInCorrection();
  expect(store.getState().root).toBe(before);

  // "c4" names exactly one move though "Bc4" and "Nxc4"-like moves also contain it.
  await typeCorrection("c4");
  expect(correctionSuggestions()).toEqual(["c4", "Bc4"]);
  await pressEnterInCorrection();
  expect(getNodeAtPath(store.getState().root, [0, 0, 0, 0, 0]).san).toBe("c4");
  expect(getNodeAtPath(store.getState().root, [0, 0, 0, 0, 0, 0]).san).toBe("a6");
});

test("Enter plays nothing when the text names two moves exactly or only ignored characters", async () => {
  // White to move after 1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5: Spanish "Rf1" is Kf1, English "Rf1" the rook.
  i18nState.language = "es-ES";
  try {
    const store = buildReviewStore("tab-fix-two-exact", {
      moves: ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "f8c5"],
      stopped: { ply: 6, tokens: ["Qxf9", "a6"] },
    });
    await renderPanel(store, "tab-fix-two-exact");
    const before = store.getState().root;
    await typeCorrection("Rf1");
    expect(correctionSuggestions()).toEqual(["Kf1", "Rf1"]);
    await pressEnterInCorrection();
    expect(store.getState().root).toBe(before);
  } finally {
    i18nState.language = "en-US";
  }

  // 1. e4 f5 2. Qh5+ leaves Black the single move g6; "+" alone names nothing.
  const single = buildReviewStore("tab-fix-single", {
    moves: ["e2e4", "f7f5", "d1h5"],
    stopped: { ply: 3, tokens: ["Kf7", "Nf3"] },
  });
  await renderPanel(single, "tab-fix-single");
  const singleBefore = single.getState().root;
  await typeCorrection("+");
  await pressEnterInCorrection();
  expect(single.getState().root).toBe(singleBefore);
  await typeCorrection("g");
  await pressEnterInCorrection();
  expect(getNodeAtPath(single.getState().root, [0, 0, 0, 0]).san).toBe("g6");
});

test("typing reads the app language's piece letters", async () => {
  i18nState.language = "de-DE";
  try {
    const store = buildReviewStore("tab-fix-german", {
      stopped: { ply: 4, tokens: ["Bc5", "a6"] },
    });
    await renderPanel(store, "tab-fix-german");
    // German "L" is the bishop.
    await typeCorrection("Lc4");
    expect(correctionSuggestions()).toEqual(["Bc4"]);
  } finally {
    i18nState.language = "en-US";
  }
});

test("Continue stays offered beside an earlier correction while the end is stuck", async () => {
  // Reading stopped at 2... "Nc5"; the user replaces 1... e5 with 1... c5 on the board.
  const store = buildReviewStore("tab-fix-middle", {
    moves: ["e2e4", "e7e5", "g1f3"],
    stopped: { ply: 3, tokens: ["Nc5", "Bb5"] },
  });
  await renderPanel(store, "tab-fix-middle");
  expect(host.querySelector("[data-scoresheet-stop-fix]")).not.toBeNull();
  await act(async () => {
    store.getState().goToMove([0]);
    store.getState().makeMove({ payload: parseUci("c7c5")! });
  });
  expect(store.getState().position).toEqual([0, 1]);
  expect(host.querySelector("[data-scoresheet-stop-fix]")).not.toBeNull();
  expect(host.querySelector("[data-scoresheet-continue-button]")).not.toBeNull();
});

test("typed text stays with its tab when another tab is stuck on the same move", async () => {
  const stop = { moves: ["e2e4", "e7e5", "g1f3"], stopped: { ply: 3, tokens: ["Nc5", "Bb5"] } };
  const first = buildReviewStore("tab-fix-a", stop);
  const second = buildReviewStore("tab-fix-b", stop);
  await renderPanel(first, "tab-fix-a");
  await typeCorrection("Nc");
  await renderPanel(second, "tab-fix-b");
  expect(host.querySelector<HTMLInputElement>("[data-scoresheet-correction-input]")!.value).toBe(
    "",
  );
  expect(host.querySelectorAll("[data-scoresheet-correction]")).toHaveLength(6);
});

test("an unreadable stuck move offers moves only once the user types", async () => {
  const store = buildReviewStore("tab-fix-unreadable", {
    moves: ["e2e4", "e7e5", "g1f3"],
    stopped: { ply: 3, tokens: ["?", "Bb5"] },
  });
  await renderPanel(store, "tab-fix-unreadable");
  expect(host.querySelector("[data-scoresheet-corrections]")).toBeNull();
  expect(host.querySelector("[data-scoresheet-no-correction]")).toBeNull();
  await typeCorrection("Nc6");
  expect(correctionSuggestions()).toEqual(["Nc6"]);
});

test("pure formatting and adjacent unsure path helpers handle Black starts and variations", () => {
  expect(formatScoresheetRemainingTokens(1, ["e5", "Nf3", "Nc6"])).toBe("1... e5 2. Nf3 Nc6");
  expect(
    formatScoresheetRemainingTokens(1, ["e5", "Nf3", "Nc6"], 0, (san) => san.replace(/^N/, "S")),
  ).toBe("1... e5 2. Sf3 Sc6");
  const marks = [
    [0, 0],
    [0, 0, 0, 0],
  ];
  expect(adjacentUnsurePath(marks, [0, 1], "next")).toEqual([0, 0]);
  expect(adjacentUnsurePath(marks, [0, 0, 1], "previous")).toEqual([0, 0]);
  expect(adjacentUnsurePath([], [], "next")).toBeNull();
});

test("Load photo again attaches picked photos without sending, reports failed files, and stays quiet on cancel", async () => {
  const store = buildReviewStore("tab-reload-photo");
  await renderPanel(store, "tab-reload-photo");
  expect(host.querySelector("[data-scoresheet-no-photo]")).not.toBeNull();

  const loadButton = () =>
    Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Scoresheet.LoadPhotoAgain"),
    )!;

  // Cancelled picker shows nothing.
  mocks.scoresheetPickPhotos.mockRejectedValueOnce(new CoachCommandError("cancelled"));
  await act(async () => {
    loadButton().click();
  });
  expect(host.querySelector("[data-scoresheet-intake-status]")).toBeNull();
  expect(getUnsavedScoresheetPhotos("tab-reload-photo")).toEqual([]);

  // Failed file reported on intake line while valid photo is stored, tagged, and shown.
  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [{ dataUrl: PHOTO_1 }],
    skipped: 0,
    failed: 1,
  });
  await act(async () => {
    loadButton().click();
  });
  expect(mocks.scoresheetPickPhotos).toHaveBeenCalledTimes(2);
  expect(mocks.scoresheetStorePhotos).toHaveBeenCalledWith([PHOTO_1]);
  expect(store.getState().headers.other?.[SCORESHEET_PHOTOS_TAG]).toBe("1".repeat(64));
  expect(store.getState().dirty).toBe(true);
  expect(getCachedScoresheetPhoto("1".repeat(64))).toEqual({ status: "ok", dataUrl: PHOTO_1 });
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_1);
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Scoresheet.Intake.Failed(count=1)",
  );

  // Setting the tag is one undoable header edit.
  await act(async () => {
    store.getState().undo();
  });
  expect(store.getState().headers.other?.[SCORESHEET_PHOTOS_TAG]).toBeUndefined();
});

test("Load photo again reports visible command errors and skipped counts on the intake line", async () => {
  const store = buildReviewStore("tab-reload-errors");
  await renderPanel(store, "tab-reload-errors");

  const loadButton = () =>
    Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Scoresheet.LoadPhotoAgain"),
    )!;

  mocks.scoresheetPickPhotos.mockRejectedValueOnce(new CoachCommandError("photoUnreadable"));
  await act(async () => {
    loadButton().click();
  });
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Coach.Error.PhotoUnreadable",
  );

  mocks.scoresheetPickPhotos.mockRejectedValueOnce(new CoachCommandError("unavailable"));
  await act(async () => {
    loadButton().click();
  });
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Scoresheet.Error.Unavailable",
  );

  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [{ dataUrl: PHOTO_1 }],
    skipped: 2,
    failed: 0,
  });
  await act(async () => {
    loadButton().click();
  });
  expect(store.getState().headers.other?.[SCORESHEET_PHOTOS_TAG]).toBe("1".repeat(64));
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Scoresheet.Intake.Skipped(count=2)",
  );
});

test("reopened game with ScoresheetPhotos tag loads by id, handles missing/unreadable+retry, and Load photo again store failure keeps headers untouched", async () => {
  const ID_OK = "a".repeat(64);
  const ID_MISSING = "b".repeat(64);
  const ID_UNREADABLE = "c".repeat(64);

  // 1. Reopened game (no review) loads photo by id and hides review controls.
  createdTabs.push("tab-tagged-ok");
  const okTree = defaultTree();
  okTree.headers = withScoresheetPhotoIds(okTree.headers, [ID_OK]);
  const okStore = createTreeStore("tab-tagged-ok", okTree);
  mocks.scoresheetReadPhotos.mockResolvedValueOnce([{ status: "ok", dataUrl: PHOTO_1 }]);
  await renderPanel(okStore, "tab-tagged-ok");
  expect(mocks.scoresheetReadPhotos).toHaveBeenCalledWith([ID_OK], {
    signal: expect.any(AbortSignal),
  });
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_1);
  expect(host.querySelector("[data-scoresheet-review-row]")).toBeNull();

  // 2. Missing photo shows PhotoNotOnComputer + Load photo again; store failure keeps headers untouched.
  createdTabs.push("tab-tagged-missing");
  const missingTree = defaultTree();
  missingTree.headers = withScoresheetPhotoIds(missingTree.headers, [ID_MISSING]);
  missingTree.dirty = false;
  const missingStore = createTreeStore("tab-tagged-missing", missingTree);
  mocks.scoresheetReadPhotos.mockResolvedValueOnce([{ status: "missing" }]);
  await renderPanel(missingStore, "tab-tagged-missing");
  expect(host.querySelector("[data-scoresheet-no-photo]")?.textContent).toContain(
    "Scoresheet.PhotoNotOnComputer",
  );

  const loadButton = () =>
    Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Scoresheet.LoadPhotoAgain"),
    )!;
  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [{ dataUrl: PHOTO_2 }],
    skipped: 0,
    failed: 0,
  });
  mocks.scoresheetStorePhotos.mockRejectedValueOnce(new CoachCommandError("photoStorage"));
  await act(async () => {
    loadButton().click();
  });
  // Headers stay untouched and not dirty; picked photo is shown tab-scoped with store error.
  expect(missingStore.getState().headers.other?.[SCORESHEET_PHOTOS_TAG]).toBe(ID_MISSING);
  expect(missingStore.getState().dirty).toBe(false);
  expect(getUnsavedScoresheetPhotos("tab-tagged-missing")).toEqual([PHOTO_2]);
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_2);
  expect(host.querySelector("[data-scoresheet-store-error]")?.textContent).toBe(
    "Coach.Error.PhotoStorage",
  );

  // 3. Multi-page unreadable state renders Retry and the page overlay inside the unreadable box,
  //    and Retry reloads the unreadable photo.
  createdTabs.push("tab-tagged-unreadable");
  const unreadableTree = defaultTree();
  unreadableTree.headers = withScoresheetPhotoIds(unreadableTree.headers, [ID_UNREADABLE, ID_OK]);
  const unreadableStore = createTreeStore("tab-tagged-unreadable", unreadableTree);
  mocks.scoresheetReadPhotos.mockResolvedValueOnce([{ status: "unreadable" }]);
  await renderPanel(unreadableStore, "tab-tagged-unreadable");
  const unreadableBox = host.querySelector("[data-scoresheet-photo-unreadable]")!;
  expect(unreadableBox.textContent).toContain("Coach.Error.PhotoStorage");
  expect(unreadableBox.querySelector("[data-scoresheet-page-overlay]")).not.toBeNull();

  const retryButton = Array.from(host.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes("Common.Retry"),
  )!;
  mocks.scoresheetReadPhotos.mockResolvedValueOnce([{ status: "ok", dataUrl: PHOTO_1 }]);
  await act(async () => {
    retryButton.click();
  });
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_1);
});

test("Load photo again storing the same photo id after a failed read clears readError so later eviction re-reads", async () => {
  const SAME_ID = "d".repeat(64);
  createdTabs.push("tab-same-id-evict");
  const tree = defaultTree();
  tree.headers = withScoresheetPhotoIds(tree.headers, [SAME_ID]);
  const store = createTreeStore("tab-same-id-evict", tree);

  mocks.scoresheetReadPhotos.mockRejectedValueOnce(new CoachCommandError("photoStorage"));
  await renderPanel(store, "tab-same-id-evict");
  expect(host.querySelector("[data-scoresheet-photo-unreadable]")).not.toBeNull();

  const loadButton = () =>
    Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Scoresheet.LoadPhotoAgain"),
    )!;

  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [{ dataUrl: PHOTO_1 }],
    skipped: 0,
    failed: 0,
  });
  mocks.scoresheetStorePhotos.mockResolvedValueOnce([SAME_ID]);
  await act(async () => {
    loadButton().click();
  });
  expect(host.querySelector("[data-scoresheet-photo-unreadable]")).toBeNull();
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_1);

  // Evict SAME_ID from the global 32-entry cache while the tab stays open: it must re-read
  // instead of being suppressed by the stale readError and reverting to unreadable.
  mocks.scoresheetReadPhotos.mockResolvedValueOnce([{ status: "ok", dataUrl: PHOTO_1 }]);
  await act(async () => {
    for (let i = 0; i < MAX_CACHED_SCORESHEET_PHOTOS + 1; i += 1) {
      cacheStoredScoresheetPhotos([`e${i.toString(16).padStart(63, "0")}`], [PHOTO_2]);
    }
  });
  expect(mocks.scoresheetReadPhotos).toHaveBeenLastCalledWith([SAME_ID], {
    signal: expect.any(AbortSignal),
  });
  expect(host.querySelector("[data-scoresheet-photo-unreadable]")).toBeNull();
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_1);
});

test("Load photo again resets loading state when tabId changes mid-pick so the new tab can pick", async () => {
  const storeA = buildReviewStore("tab-mid-a");
  const storeB = buildReviewStore("tab-mid-b");
  await renderPanel(storeA, "tab-mid-a");

  let resolveFirst!: (value: {
    photos: Array<{ dataUrl: string }>;
    skipped: number;
    failed: number;
  }) => void;
  mocks.scoresheetPickPhotos.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
  );

  const loadButton = () =>
    Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Scoresheet.LoadPhotoAgain"),
    )!;

  await act(async () => {
    loadButton().click();
  });
  expect(mocks.scoresheetPickPhotos).toHaveBeenCalledExactlyOnceWith("FilePicker.ImagesAndPdf");

  // Switch to tab-mid-b while tab-mid-a's pick is still in flight.
  await renderPanel(storeB, "tab-mid-b");

  // Button on tab-mid-b must work immediately (not stuck loading).
  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [{ dataUrl: PHOTO_2 }],
    skipped: 0,
    failed: 0,
  });
  await act(async () => {
    loadButton().click();
  });
  expect(mocks.scoresheetPickPhotos).toHaveBeenCalledTimes(2);
  expect(storeB.getState().headers.other?.[SCORESHEET_PHOTOS_TAG]).toBe("1".repeat(64));
  expect(host.querySelector("img")?.getAttribute("src")).toBe(PHOTO_2);

  // Late settlement of tab-mid-a's stale pick must not attach to tab-mid-a or overwrite tab-mid-b.
  await act(async () => {
    resolveFirst({ photos: [{ dataUrl: PHOTO_1 }], skipped: 0, failed: 0 });
    await Promise.resolve();
  });
  expect(storeA.getState().headers.other?.[SCORESHEET_PHOTOS_TAG]).toBeUndefined();
  expect(getUnsavedScoresheetPhotos("tab-mid-a")).toEqual([]);
  expect(storeB.getState().headers.other?.[SCORESHEET_PHOTOS_TAG]).toBe("1".repeat(64));
});

test("Continue with the rest of the sheet button is shown only in the two eligible situations and replays on click", async () => {
  // Situation 1: after a stop (L > ply at last main-line move).
  const afterStopStore = buildReviewStore("tab-continue-stop", {
    moves: ["e2e4", "e7e5", "g1f3", "b8c6"],
    stopped: { ply: 3, tokens: ["?", "Bb5", "a6"] },
  });
  await renderPanel(afterStopStore, "tab-continue-stop");

  const continueBtn = () =>
    host.querySelector<HTMLButtonElement>("[data-scoresheet-continue-button]");

  // At root -> hidden.
  expect(continueBtn()).toBeNull();

  // At ply 3 (not last move) -> hidden.
  await act(async () => afterStopStore.getState().goToMove([0, 0, 0]));
  expect(continueBtn()).toBeNull();

  // At ply 4 (last move of main line, L = 4 > ply = 3, remaining tokens = ["Bb5", "a6"]) -> shown.
  await act(async () => afterStopStore.getState().goToMove([0, 0, 0, 0]));
  expect(continueBtn()).not.toBeNull();
  expect(host.querySelector("[data-scoresheet-continue]")?.textContent).toContain(
    "Scoresheet.ContinueHint",
  );
  expect(continueBtn()?.textContent).toContain("Scoresheet.ContinueWithSheet");

  // Click -> appends Bb5, a6, stays on user's move [0, 0, 0, 0], notice hides (exhausted), button hides.
  await act(async () => continueBtn()!.click());
  expect(afterStopStore.getState().position).toEqual([0, 0, 0, 0]);
  expect(getNodeAtPath(afterStopStore.getState().root, [0, 0, 0, 0, 0]).san).toBe("Bb5");
  expect(getNodeAtPath(afterStopStore.getState().root, [0, 0, 0, 0, 0, 0]).san).toBe("a6");
  expect(host.querySelector("[data-scoresheet-stop-notice]")).toBeNull();
  expect(continueBtn()).toBeNull();

  // At L === ply -> hidden.
  const atStopStore = buildReviewStore("tab-continue-at-stop", {
    moves: ["e2e4", "e7e5", "g1f3"],
    stopped: { ply: 3, tokens: ["Nc6", "Bb5"] },
  });
  await renderPanel(atStopStore, "tab-continue-at-stop");
  await act(async () => atStopStore.getState().goToMove([0, 0, 0]));
  expect(continueBtn()).toBeNull();

  // Situation 2: 1-move variation beside a main-line move.
  const middleStore = buildReviewStore("tab-continue-middle", {
    moves: ["e2e4", "e7e5", "g1f3", "b8c6"],
    unsurePlies: [3],
  });
  await renderPanel(middleStore, "tab-continue-middle");
  await act(async () => {
    middleStore.getState().goToMove([0]);
    middleStore.getState().makeMove({ payload: parseUci("c7c5")! });
  });
  expect(middleStore.getState().position).toEqual([0, 1]);
  expect(continueBtn()).not.toBeNull();

  await act(async () => continueBtn()!.click());
  expect(middleStore.getState().position).toEqual([0, 0]);
  expect(getNodeAtPath(middleStore.getState().root, [0, 0]).san).toBe("c5");
  expect(getNodeAtPath(middleStore.getState().root, [0, 0, 0]).san).toBe("Nf3");
  expect(getNodeAtPath(middleStore.getState().root, [0, 0, 0]).unsure).toBe(true);
  expect(continueBtn()).toBeNull();

  // One-move variation beside the LAST main-line move with no remaining sheet tokens -> hidden.
  const lastMoveStore = buildReviewStore("tab-continue-last-move", {
    moves: ["e2e4", "e7e5", "g1f3", "b8c6"],
  });
  await renderPanel(lastMoveStore, "tab-continue-last-move");
  await act(async () => {
    lastMoveStore.getState().goToMove([0, 0, 0]);
    lastMoveStore.getState().makeMove({ payload: parseUci("g8f6")! });
  });
  expect(lastMoveStore.getState().position).toEqual([0, 0, 0, 1]);
  expect(continueBtn()).toBeNull();
});

test.each(Object.entries(catalogues))(
  "ships scoresheet review copy in %s with fallback disabled",
  async (path, catalogue) => {
    const locale = path.split("/").at(-1)!.replace(".json", "");
    const i18n = createInstance();
    await i18n.init({
      lng: locale,
      fallbackLng: false,
      keySeparator: false,
      resources: { [locale]: catalogue },
    });
    const cases: readonly (readonly [string, Record<string, string | number> | undefined])[] = [
      ["Board.Tabs.Photo", undefined],
      ["Coach.Error.PhotoStorage", undefined],
      ["Notation.UnsureMove", undefined],
      ["Notation.UnsureMoveLabel", { move: "Nf3" }],
      ["Scoresheet.AllMovesChecked", undefined],
      ["Scoresheet.ContinueHint", undefined],
      ["Scoresheet.ContinueWithSheet", undefined],
      ["Scoresheet.CouldNotPlay", { token: "Nxe5" }],
      ["Scoresheet.FixOnBoardHint", undefined],
      ["Scoresheet.NoMatchingMove", undefined],
      ["Scoresheet.PickCorrectMove", undefined],
      ["Scoresheet.TypeCorrectMove", undefined],
      ["Scoresheet.FitToPanel", undefined],
      ["Scoresheet.FullSize", undefined],
      ["Scoresheet.LoadFailed", undefined],
      ["Scoresheet.LoadPhotoAgain", undefined],
      ["Scoresheet.MarkAsChecked", undefined],
      ["Scoresheet.MovesToCheck", { count: 1 }],
      ["Scoresheet.MovesToCheck", { count: 3 }],
      ["Scoresheet.NextOnSheetBlack", { move: 12 }],
      ["Scoresheet.NextOnSheetWhite", { move: 12 }],
      ["Scoresheet.NextPage", undefined],
      ["Scoresheet.NextUnsure", undefined],
      ["Scoresheet.NoPhotoInMemory", undefined],
      ["Scoresheet.PhotoNotOnComputer", undefined],
      ["Scoresheet.PageOf", { current: 1, total: 2 }],
      ["Scoresheet.PhotoAlt", { number: 1 }],
      ["Scoresheet.PreviousPage", undefined],
      ["Scoresheet.PreviousUnsure", undefined],
      ["Scoresheet.StoppedAtBlack", { move: 12 }],
      ["Scoresheet.StoppedAtWhite", { move: 12 }],
    ];
    for (const [key, opts] of cases) {
      const value = String(opts ? i18n.t(key, opts) : i18n.t(key));
      expect(value.trim()).toBeTruthy();
      expect(value).not.toBe(key);
    }
  },
);

test("while a sheet is reviewed the panel offers its time control and remembers the pick", async () => {
  getDefaultStore().set(scoresheetTimeControlPickAtom, "");
  const store = buildReviewStore("tab-1");
  store.getState().setHeaders({ ...store.getState().headers, time_control: "5400+30" });
  await renderPanel(store, "tab-1");

  const field = () => host.querySelector<HTMLButtonElement>("[data-time-control-field]");
  // It shows the game's own time control, for example the one read from the sheet.
  expect(field()?.getAttribute("data-time-control-field")).toBe("5400+30");
  expect(field()?.getAttribute("data-document-id")).toBe(String(store.getState().documentId));

  await act(async () => field()!.click());
  expect(store.getState().headers.time_control).toBe("3600+30");
  expect(getDefaultStore().get(scoresheetTimeControlPickAtom)).toBe("3600+30");
  expect(field()?.getAttribute("data-time-control-field")).toBe("3600+30");
});

test("choosing None while reviewing remembers no time control", async () => {
  getDefaultStore().set(scoresheetTimeControlPickAtom, "3600+30");
  const store = buildReviewStore("tab-1");
  store.getState().setHeaders({ ...store.getState().headers, time_control: "5400+30" });
  await renderPanel(store, "tab-1");
  panelPick.next = undefined;
  try {
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-time-control-field]")!.click(),
    );
  } finally {
    panelPick.next = "3600+30";
  }
  expect(store.getState().headers.time_control).toBeUndefined();
  expect(getDefaultStore().get(scoresheetTimeControlPickAtom)).toBe("");
});

test("the blank-time switch shows the game's own setting, copies the times, and is remembered", async () => {
  getDefaultStore().set(scoresheetCopyBlankTimesAtom, true);
  const store = buildReviewStore("tab-1", { moves: ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"] });
  store.getState().goToMove([0]);
  store.getState().setClock(5400);
  store.getState().goToMove([0, 0, 0, 0, 0]);
  store.getState().setClock(5280);
  await renderPanel(store, "tab-1");

  const input = () => host.querySelector<HTMLInputElement>("[data-scoresheet-copy-blank-times]")!;
  const blankClock = () => getNodeAtPath(store.getState().root, [0, 0, 0]).clock;
  // The remembered choice is for the next sheet; this game was opened without it.
  expect(input().checked).toBe(false);

  await act(async () => input().click());
  expect(input().checked).toBe(true);
  expect(blankClock()).toBe(5400);
  expect(getDefaultStore().get(scoresheetCopyBlankTimesAtom)).toBe(true);

  await act(async () => input().click());
  expect(input().checked).toBe(false);
  expect(blankClock()).toBeUndefined();
  expect(getDefaultStore().get(scoresheetCopyBlankTimesAtom)).toBe(false);
});

test("without an active review the panel shows no time control or blank-time switch", async () => {
  createdTabs.push("tab-2");
  const store = createTreeStore("tab-2", { ...defaultTree(), dirty: false });
  await renderPanel(store, "tab-2");
  expect(host.querySelector("[data-scoresheet-time-control]")).toBeNull();
  expect(host.querySelector("[data-scoresheet-copy-blank-times]")).toBeNull();
});

function playersStore(tabId: string, headers: Record<string, unknown>) {
  const store = buildReviewStore(tabId);
  store.getState().setHeaders({ ...store.getState().headers, ...headers });
  return store;
}

function findButton(color: "White" | "Black") {
  return host.querySelector<HTMLButtonElement>(
    `[aria-label="Scoresheet.Players.Find${color}InFide"]`,
  )!;
}

test("while a sheet is reviewed the panel lists both players and opens the FIDE choice per side", async () => {
  const store = playersStore("tab-1", {
    white: "Carlsn",
    black: "  ",
    black_elo: 0,
    date: "2026.04.12",
    time_control: "5400+30",
    black_time_control: "180+2",
    event: "City Rapid Open",
  });
  await renderPanel(store, "tab-1");

  const row = (color: string) =>
    host.querySelector(`[data-scoresheet-player="${color}"] [data-scoresheet-player-name]`)
      ?.textContent;
  expect(row("white")).toBe("Carlsn");
  // An empty name shows the placeholder; an Elo of 0 reads as unrated.
  expect(row("black")).toBe("? GameInfo.Unrated");
  expect(host.querySelector("[data-fide-dialog]")).toBeNull();

  await act(async () => findButton("Black").click());
  expect(host.querySelector("[data-fide-dialog]")?.getAttribute("data-fide-dialog")).toBe("black");
  // Each side's rating is picked by the game's date, that side's own time control and the event.
  expect(fideDialogs.last.games.white.facts).toEqual({
    date: "2026.04.12",
    timeControl: "5400+30",
    eventClasses: ["rapid"],
  });
  expect(fideDialogs.last.games.black.facts).toEqual({
    date: "2026.04.12",
    timeControl: "180+2",
    eventClasses: ["rapid"],
  });
});

test("a FIDE choice writes the name and fills only an empty Elo, from the current headers", async () => {
  const store = playersStore("tab-1", {
    white: "Carlsn",
    black: "Nakamura",
    white_elo: undefined,
    black_elo: 0,
  });
  await renderPanel(store, "tab-1");
  const games = fideDialogs.last.games;
  // An edit after this render must survive a hand-over that arrives later.
  act(() => store.getState().setHeaders({ ...store.getState().headers, event: "Club Open" }));

  act(() => games.white.onUse({ name: "Carlsen, Magnus", rating: 2840 }));
  act(() => games.black.onUse({ name: "Nakamura, Hikaru", rating: 2790 }));
  const headers = store.getState().headers;
  expect(headers.white).toBe("Carlsen, Magnus");
  expect(headers.white_elo).toBe(2840);
  expect(headers.black).toBe("Nakamura, Hikaru");
  // 0 is "Unrated", a rating the user has; it is kept.
  expect(headers.black_elo).toBe(0);
  expect(headers.event).toBe("Club Open");

  // A present rating is kept too.
  act(() => games.white.onUse({ name: "Carlsen, M.", rating: 2851 }));
  expect(store.getState().headers.white_elo).toBe(2840);
  expect(store.getState().headers.white).toBe("Carlsen, M.");
});

test("a cleared Elo (null) counts as empty", async () => {
  const store = playersStore("tab-1", { white: "Carlsn", white_elo: null });
  await renderPanel(store, "tab-1");
  act(() => fideDialogs.last.games.white.onUse({ name: "Carlsen, Magnus", rating: 2840 }));
  expect(store.getState().headers.white_elo).toBe(2840);
});

test("a FIDE choice without a rating leaves the Elo untouched", async () => {
  const store = playersStore("tab-1", { white: "Carlsn" });
  const before = store.getState().headers;
  await renderPanel(store, "tab-1");

  act(() => fideDialogs.last.games.white.onUse({ name: "Carlsen, Magnus", rating: null }));
  const after = store.getState().headers;
  expect(after.white).toBe("Carlsen, Magnus");
  expect(Object.hasOwn(after, "white_elo")).toBe(Object.hasOwn(before, "white_elo"));
  expect(after.white_elo).toBe(before.white_elo);
});

test("switching tabs closes an open FIDE choice", async () => {
  const storeA = playersStore("tab-fide-a", { white: "Carlsn" });
  await renderPanel(storeA, "tab-fide-a");
  await act(async () => findButton("White").click());
  expect(host.querySelector("[data-fide-dialog]")).not.toBeNull();

  await renderPanel(playersStore("tab-fide-b", { white: "Anand" }), "tab-fide-b");
  expect(host.querySelector("[data-fide-dialog]")).toBeNull();
  expect(fideDialogs.last.openColor).toBeNull();

  // Coming back does not reopen it.
  await renderPanel(storeA, "tab-fide-a");
  expect(host.querySelector("[data-fide-dialog]")).toBeNull();
});

test("without an active review the panel shows no players", async () => {
  createdTabs.push("tab-3");
  const store = createTreeStore("tab-3", { ...defaultTree(), dirty: false });
  await renderPanel(store, "tab-3");
  expect(host.querySelector("[data-scoresheet-players]")).toBeNull();
});
