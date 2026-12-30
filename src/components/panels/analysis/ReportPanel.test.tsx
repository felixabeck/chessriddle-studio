import { WorkspaceTabScope } from "@/state/tabScope";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getDefaultStore } from "jotai";
import { notifications } from "@mantine/notifications";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { reportSettingsAtom } from "@/state/atoms";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { tabStorage } from "@/state/store/tabStorage";
import {
  closeTreeStore,
  createTreeStore,
  invalidateReportOwner,
  restoreReportOwner,
  type TreeStore,
} from "@/state/store/tree";
import ReportPanel from "./ReportPanel";
import { StoredReviewLoader } from "./StoredReviewLoader";
import { getMainLine, reportFingerprint, reportRootFingerprint } from "@/utils/chess";
import { buildStoredAnalysisDocument, sha256Hex } from "@/utils/coach/reviewDocuments";
import { REVIEW_RULES_VERSION, type DerivedReport } from "@/utils/gameReview";
import { ReviewCacheCommandError } from "@/platform/coach";
import type { GameAnalysis } from "@/bindings";

const mocks = vi.hoisted(() => ({
  explainRequestAtom: null as unknown,
  coachUsableAtom: null as unknown,
  t: vi.fn((key: string, _options?: Record<string, unknown>) => key),
  language: "en-US",
  activeTabAtom: Symbol("activeTabAtom"),
  enginesAtom: Symbol("enginesAtom"),
  referenceDbAtom: Symbol("referenceDbAtom"),
  reportModalOpenAtom: Symbol("reportModalOpenAtom"),
  reviewFocusAtom: Symbol("reviewFocusAtom"),
  cancelAnalysis: vi.fn(),
  getProgress: vi.fn(),
  startProgress: vi.fn(),
  analyzeGame: vi.fn(),
  prepareAnalysis: vi.fn(),
  reviewCacheGetAnalysis: vi.fn(),
  reviewCachePutAnalysis: vi.fn(),
  reportSacrificeFlags: vi.fn(),
  reviewCacheReportInvalid: vi.fn(),
  subtleDigest: vi.fn(),
  warnSafely: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
  setReportingMode: vi.fn(),
  setReviewFocus: vi.fn(),
  setReportSettings: vi.fn(),
  reportingMode: false,
  reviewFocus: null as unknown,
  progressId: undefined as string | undefined,
  progress: {
    finished: false,
    progress: 0,
    isActive: false,
    item: null as null,
    clear: vi.fn(),
  },
  progressButtonProps: null as null | {
    id: string;
    completeOnProgressSuccess?: boolean;
    onCancel?: () => void | Promise<void>;
  },
  reportModalProps: null as null | {
    registerOperation: (id: string) => void;
  },
  reportSettings: {
    novelty: false,
    marks: "unmarked" as "unmarked" | "all" | "none",
    variations: true,
    goMode: { t: "Time" as const, c: 500 },
    engine: "engine-id",
  },
  engines: [
    {
      type: "local" as const,
      id: "engine-id",
      name: "Stockfish",
      version: "17",
      filename: "stockfish",
      handle: { id: { id: "engine-handle" }, kind: "engine" as const },
      settings: [],
    },
  ],
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t, i18n: { language: mocks.language } }),
  Trans: ({
    i18nKey,
    components,
  }: {
    i18nKey: string;
    components?: Record<string, React.ReactElement>;
  }) => (
    <>
      {i18nKey}
      {Object.entries(components ?? {}).map(([name, element]) => (
        <span key={name}>{element}</span>
      ))}
    </>
  ),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children?: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("@/hooks/useProgress", () => ({
  useProgress: (id: string) => {
    mocks.progressId = id;
    return mocks.progress;
  },
}));
vi.mock("@/platform/errors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/errors")>();
  return {
    ...actual,
    warnSafely: mocks.warnSafely,
  };
});
vi.mock("@/platform/tauri", () => ({
  tauri: {
    cancelAnalysis: mocks.cancelAnalysis,
    getProgress: mocks.getProgress,
    startProgress: mocks.startProgress,
    analyzeGame: mocks.analyzeGame,
    prepareAnalysis: mocks.prepareAnalysis,
    getOpeningFromFens: vi.fn().mockResolvedValue(""),
    coachAvailable: vi.fn().mockResolvedValue(false),
    coachConnectionHandles: vi.fn().mockResolvedValue([]),
    reviewCacheGetAnalysis: mocks.reviewCacheGetAnalysis,
    reviewCachePutAnalysis: mocks.reviewCachePutAnalysis,
    reportSacrificeFlags: mocks.reportSacrificeFlags,
    reviewCacheReportInvalid: mocks.reviewCacheReportInvalid,
  },
}));
vi.mock("@/state/atoms", async () => {
  const { atom } = await import("jotai");
  const { canAddTakeawayForMove } = await import("@/state/atoms/gameNoteTakeaway");
  const mistakePractice = atom(null);
  return {
    activeTabAtom: mocks.activeTabAtom,
    tabsAtom: atom([
      { value: "tab-1", name: "Game", type: "analysis", gameOrigin: { kind: "draft" } },
    ]),
    updateTabById: vi.fn(),
    canAddTakeawayForMove,
    activeUserReportsAtom: atom(0),
    showKeyMomentInaccuraciesAtom: atom(true),
    moveNotationTypeAtom: atom("english"),
    reportModalOpenFamily: () => mocks.reportModalOpenAtom,
    matchesReviewFocus: () => false,
    reviewFocusFamily: () => mocks.reviewFocusAtom,
    coachExplainRequestFamily: () => {
      mocks.explainRequestAtom ??= atom(null);
      return mocks.explainRequestAtom;
    },
    gameNoteRequestFamily: () => atom(null),
    mistakePracticeFamily: () => mistakePractice,
    enginesAtom: mocks.enginesAtom,
    referenceDbAtom: atom(null),
    reportSettingsAtom: atom(mocks.reportSettings),
    fileWorkspaceAtom: atom(null),
    sessionsAtom: atom([]),
    effectiveOwnNamesAtom: atom(new Set<string>()),
  };
});
vi.mock("jotai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jotai")>();
  return {
    ...actual,
    useAtomValue: (target: unknown) => {
      if (target === mocks.activeTabAtom) return "tab-1";
      if (target === mocks.enginesAtom) return mocks.engines;
      if (typeof target === "symbol") return undefined;
      return actual.useAtomValue(target as Parameters<typeof actual.useAtomValue>[0]);
    },
    useAtom: (target: unknown) => {
      if (target === mocks.reportModalOpenAtom)
        return [mocks.reportingMode, mocks.setReportingMode];
      if (target === mocks.reviewFocusAtom) return [mocks.reviewFocus, mocks.setReviewFocus];
      return [mocks.reportSettings, mocks.setReportSettings];
    },
  };
});
vi.mock("@/state/repertoireIndex", () => ({
  refreshRepertoireIndex: vi.fn().mockResolvedValue(undefined),
  rereadRepertoireIndex: vi.fn().mockResolvedValue(undefined),
  readRepertoireIndex: vi.fn().mockReturnValue(null),
}));
vi.mock("@/state/coachAvailability", async (importOriginal) => {
  const { atom } = await import("jotai");
  mocks.coachUsableAtom = atom(false);
  return {
    ...(await importOriginal<object>()),
    coachUsableAtom: mocks.coachUsableAtom,
  };
});
vi.mock("@/state/stripTab", () => ({
  selectStripTab: vi.fn(),
}));
vi.mock("@/components/files/notifyError", () => ({
  notifyUnlessCancelled: mocks.notifyUnlessCancelled,
}));
vi.mock("@/components/common/EvalChart", () => ({ default: () => null }));
vi.mock("@/components/common/ProgressButton", () => ({
  default: (props: {
    id: string;
    completeOnProgressSuccess?: boolean;
    onCancel?: () => void | Promise<void>;
  }) => {
    mocks.progressButtonProps = props;
    return (
      <button type="button" onClick={props.onCancel}>
        progress
      </button>
    );
  },
}));
// Its own tests are in MistakePractice.test.tsx.
vi.mock("./PracticeMistakesButton", () => ({ PracticeMistakesButton: () => null }));
vi.mock("./ReportModal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ReportModal")>();
  const Actual = actual.default;
  return {
    ...actual,
    default: (props: { registerOperation: (id: string) => void }) => {
      mocks.reportModalProps = props;
      return <Actual {...(props as any)} />;
    },
  };
});
vi.mock("@mantine/form", () => ({
  useForm: () => ({
    values: mocks.reportSettings,
    getValues: () => mocks.reportSettings,
    setValues: vi.fn(),
    setFieldValue: vi.fn(),
    getInputProps: () => ({}),
    onSubmit: (submit: () => void) => (event: React.FormEvent) => {
      event.preventDefault();
      submit();
    },
  }),
}));
vi.mock("../../common/AppModal", () => ({
  default: ({ children, opened }: { children: React.ReactNode; opened: boolean }) =>
    opened ? <div>{children}</div> : null,
}));
type Box = { children?: React.ReactNode; "data-testid"?: string };
type BoxTag = "div" | "span" | "table" | "thead" | "tbody" | "tr" | "th" | "td";
// Hoisted with the module mocks that use it.
const box = vi.hoisted(() => (Tag: BoxTag) => ({ children, "data-testid": testId }: Box) => (
  <Tag data-testid={testId}>{children}</Tag>
));
vi.mock("@mantine/core", () => ({
  Alert: box("div"),
  Button: ({
    children,
    variant: _variant,
    size: _size,
    leftSection: _leftSection,
    rightSection: _rightSection,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: string;
    size?: string;
    leftSection?: React.ReactNode;
    rightSection?: React.ReactNode;
  }) => <button {...props}>{children}</button>,
  Checkbox: () => <input type="checkbox" />,
  Grid: Object.assign(({ children }: { children: React.ReactNode }) => <div>{children}</div>, {
    Col: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  }),
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Input: { Description: box("span") },
  NumberInput: () => <input type="number" />,
  Paper: box("div"),
  ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SegmentedControl: ({
    data,
    value,
    onChange,
  }: {
    data: { value: string; label: string }[];
    value: string;
    onChange?: (value: string) => void;
  }) => (
    <div>
      {data.map((item) => (
        <button
          key={item.value}
          type="button"
          aria-pressed={value === item.value}
          onClick={() => onChange?.(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  ),
  Select: () => <select />,
  Stack: box("div"),
  Switch: ({
    checked,
    label,
    onChange,
  }: {
    checked?: boolean;
    label?: React.ReactNode;
    onChange?: (event: React.ChangeEvent<HTMLInputElement>) => void;
  }) => (
    <label>
      <input type="checkbox" role="switch" checked={checked} onChange={onChange} />
      {label}
    </label>
  ),
  Table: Object.assign(box("table"), {
    Thead: box("thead"),
    Tbody: box("tbody"),
    Tr: box("tr"),
    Th: box("th"),
    Td: box("td"),
  }),
  Text: box("span"),
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  UnstyledButton: ({
    children,
    c: _c,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { c?: string }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  VisuallyHidden: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/common/iconCatalog", () => ({
  AiChatIcon: () => null,
  emojiOf: () => "",
}));
vi.mock("lucide-react", () => ({
  ChevronLeft: () => null,
  ChevronRight: () => null,
  FileText: () => null,
  Info: () => null,
  RotateCcw: () => null,
  Save: () => null,
  ScanSearch: () => null,
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type ProgressItem = {
  id: string;
  generation: bigint;
  progress: number;
  finished: boolean;
  state: "running" | "succeeded" | "failed" | "cancelled";
};

function runningItem(id: string): ProgressItem {
  return { id, generation: 1n, progress: 40, finished: false, state: "running" };
}

function finishedItem(id: string): ProgressItem {
  return { id, generation: 2n, progress: 100, finished: true, state: "succeeded" };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (cause: unknown) => void = () => undefined;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test.each(["replacement", "root"])(
  "P2 an old progress failure cannot notify after %s",
  async (change) => {
    const lookup = deferred<null>();
    mocks.getProgress.mockReturnValueOnce(lookup.promise);
    store.getState().setReportOperationId("old");
    store.getState().setReportInProgress(true);
    await renderPanel();
    await act(async () => {
      if (change === "replacement") store.getState().setReportOperationId("current");
      else store.getState().setFen("8/8/8/8/8/8/8/K6k w - - 0 1");
      lookup.reject(new Error("obsolete lookup"));
    });
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  },
);

test("P2 a late cancel failure cannot notify against its successor", async () => {
  const cancellation = deferred<void>();
  mocks.cancelAnalysis.mockReturnValueOnce(cancellation.promise);
  await renderPanel();
  await act(async () => {
    mocks.reportModalProps!.registerOperation("old");
    store.getState().setReportInProgress(true);
  });
  const outcome = Promise.resolve(mocks.progressButtonProps!.onCancel!()).catch(() => undefined);
  await act(async () => {
    store.getState().setReportOperationId("current");
    cancellation.reject(new Error("obsolete cancellation"));
    await outcome;
  });
  expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  expect(store.getState().report.operationId).toBe("current");
});

test.each(["replacement", "root"])(
  "with the actual owner, a %s during a run starts nothing new and stays correct",
  async (change) => {
    mocks.reportingMode = true;
    const old = deferred<GameAnalysis>();
    mocks.prepareAnalysis.mockResolvedValueOnce("old-report");
    mocks.analyzeGame.mockReturnValueOnce(old.promise);
    await renderPanel();
    await act(async () => {
      host.querySelector<HTMLButtonElement>("button[type='submit']")!.click();
      await Promise.resolve();
    });
    expect(mocks.analyzeGame.mock.calls.map(([id]) => id)).toEqual(["old-report"]);
    expect(store.getState().report).toMatchObject({ operationId: "old-report", inProgress: true });
    await act(async () => {
      if (change === "replacement")
        host.querySelector<HTMLButtonElement>("button[type='submit']")!.click();
      else store.getState().setFen("8/8/8/8/8/8/8/K6k w - - 0 1");
      await Promise.resolve();
    });
    // A second submit is refused; a changed game cancels the run at once.
    expect(mocks.prepareAnalysis).toHaveBeenCalledOnce();
    expect(mocks.analyzeGame.mock.calls.map(([id]) => id)).toEqual(["old-report"]);
    expect(mocks.cancelAnalysis.mock.calls.map(([id]) => id)).toEqual(
      change === "root" ? ["old-report"] : [],
    );
    const failure = {
      tag: "engine-failure",
      category: "engine-failure",
      message: "Engine terminated",
      engineFailure: {
        kind: "protocol-failure",
        exitStatus: null,
        reason: "Safe report reason",
        entries: [],
      },
    };
    await act(async () => old.reject(failure));
    expect(mocks.notifyUnlessCancelled.mock.calls.map(([_title, cause]) => cause.message)).toEqual(
      change === "replacement" ? ["Safe report reason"] : [],
    );
    expect(store.getState().report.operationId).toBe("old-report");
    expect(store.getState().report.inProgress).toBe(false);
  },
);

const completedAnalysis: GameAnalysis = {
  positions: [
    {
      best: [
        {
          nodes: 1n,
          depth: 1,
          score: { value: { type: "cp" as const, value: 123 }, wdl: null },
          uciMoves: ["e2e4"],
          sanMoves: ["e4"],
          multipv: 1,
          nps: 1n,
        },
      ],
      terminal: null,
      isSacrifice: false,
    },
  ],
  novelty: { kind: "notRequested" },
};

let host: HTMLDivElement;
let root: Root;
let store: TreeStore;

async function renderPanel() {
  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId={"tab-1"}>
          <StoredReviewLoader />
          <ReportPanel />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });
}

function deterministicDigest(
  _algorithm: AlgorithmIdentifier,
  data: BufferSource,
): Promise<ArrayBuffer> {
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  const out = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) {
    out[i % 32] = (out[i % 32] + bytes[i] + i) & 0xff;
  }
  return Promise.resolve(out.buffer);
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const mock of [
    mocks.prepareAnalysis,
    mocks.analyzeGame,
    mocks.getProgress,
    mocks.cancelAnalysis,
    mocks.reviewCacheGetAnalysis,
    mocks.reviewCachePutAnalysis,
    mocks.reportSacrificeFlags,
    mocks.reviewCacheReportInvalid,
    mocks.subtleDigest,
    mocks.warnSafely,
  ])
    mock.mockReset();
  mocks.subtleDigest.mockImplementation(deterministicDigest);
  mocks.prepareAnalysis.mockResolvedValue("report_tab-1_operation-uuid");
  mocks.language = "en-US";
  mocks.reviewCacheGetAnalysis.mockResolvedValue(null);
  mocks.reviewCachePutAnalysis.mockResolvedValue(null);
  mocks.reviewCacheReportInvalid.mockResolvedValue(null);
  getDefaultStore().set(reportSettingsAtom, mocks.reportSettings);
  mocks.reportingMode = false;
  mocks.progressId = undefined;
  mocks.progress.finished = false;
  mocks.progress.progress = 0;
  mocks.progress.isActive = false;
  mocks.progress.item = null;
  mocks.progressButtonProps = null;
  mocks.reportModalProps = null;
  mocks.getProgress.mockResolvedValue(null);
  mocks.analyzeGame.mockResolvedValue({ positions: [], novelty: { kind: "notRequested" } });
  vi.stubGlobal("crypto", {
    randomUUID: () => "operation-uuid",
    subtle: { digest: mocks.subtleDigest },
  });
  store = createTreeStore();
  // A game with one move: the Report tab offers a report only for a game with moves.
  store.getState().makeMoves({ payload: ["e4"] });
  store.getState().goToStart();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  tabStorage.flush();
  tabStorage.remove("tab-1");
  closeTreeStore("tab-1");
});

test("annotation counts are labelled buttons that jump to the move; zero counts are plain text", async () => {
  // 1. e4 e5?? 2. Nf3?? Nc6 3. Bb5?? — two White blunders, one Black blunder.
  store.getState().reset();
  store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"], mainline: true });
  for (const path of [
    [0, 0],
    [0, 0, 0],
    [0, 0, 0, 0, 0],
  ]) {
    store.getState().goToMove(path);
    store.getState().setAnnotation("??");
  }
  store.getState().goToStart();
  await renderPanel();

  const white = host.querySelector<HTMLButtonElement>(
    "button[aria-label='Board.Analysis.NextAnnotationByWhite']",
  );
  const black = host.querySelector<HTMLButtonElement>(
    "button[aria-label='Board.Analysis.NextAnnotationByBlack']",
  );
  expect(white?.textContent).toBe("2");
  expect(black?.textContent).toBe("1");
  expect(mocks.t).toHaveBeenCalledWith("Board.Analysis.NextAnnotationByWhite", {
    annotation: "Annotate.Blunder",
    total: 2,
  });
  expect(mocks.t).toHaveBeenCalledWith("Board.Analysis.NextAnnotationByBlack", {
    annotation: "Annotate.Blunder",
    total: 1,
  });
  // The ten zero counts (five other annotations, both sides) are text, never controls.
  const buttons = [...host.querySelectorAll("button")];
  expect(buttons.filter((button) => button.textContent === "0")).toEqual([]);
  expect(
    buttons.filter((button) =>
      button.getAttribute("aria-label")?.startsWith("Board.Analysis.NextAnnotation"),
    ),
  ).toHaveLength(2);
  expect(
    [...host.querySelectorAll("td")].filter(
      (cell) => cell.childElementCount === 0 && cell.textContent === "0",
    ),
  ).toHaveLength(10);
  // The table names its columns.
  expect([...host.querySelectorAll("thead th")].map((cell) => cell.textContent)).toEqual([
    "Common.WHITE",
    "Board.Analysis.Report.Metric",
    "Common.BLACK",
  ]);

  await act(async () => white!.click());
  expect(store.getState().position).toEqual([0, 0, 0]);
  await act(async () => white!.click());
  expect(store.getState().position).toEqual([0, 0, 0, 0, 0]);
  await act(async () => black!.click());
  expect(store.getState().position).toEqual([0, 0]);
});

test("the shipped en-US catalogue names the count buttons in full", async () => {
  const { createInstance } = await import("i18next");
  const { default: enUS } = await import("@/translation/en-US.json");
  const i18n = createInstance();
  await i18n.init({
    lng: "en-US",
    fallbackLng: false,
    keySeparator: false,
    nsSeparator: false,
    resources: { "en-US": enUS },
  });
  expect(i18n.t("Board.Analysis.NextAnnotationByWhite", { annotation: "Blunder", total: 2 })).toBe(
    "Go to White's next Blunder (2 total)",
  );
  expect(i18n.t("Board.Analysis.NextAnnotationByBlack", { annotation: "Blunder", total: 1 })).toBe(
    "Go to Black's next Blunder (1 total)",
  );
});

test("ProgressButton subscribes to the registered operation id without treating success as complete", async () => {
  await renderPanel();
  expect(mocks.progressButtonProps?.id).toBe("report_tab-1");
  expect(mocks.progressButtonProps?.completeOnProgressSuccess).toBe(false);

  await act(async () => {
    mocks.reportModalProps!.registerOperation("report_tab-1_uuid");
  });

  expect(mocks.progressButtonProps?.id).toBe("report_tab-1_uuid");
  expect(mocks.progressButtonProps?.completeOnProgressSuccess).toBe(false);
});

test("cancel after remount against the same tree store cancels the registered id", async () => {
  await renderPanel();
  await act(async () => {
    mocks.reportModalProps!.registerOperation("report_tab-1_uuid");
  });

  await act(async () => root.unmount());
  root = createRoot(host);
  await renderPanel();

  expect(mocks.progressButtonProps?.id).toBe("report_tab-1_uuid");
  await act(async () => {
    mocks.progressButtonProps?.onCancel?.();
  });
  expect(mocks.cancelAnalysis).toHaveBeenCalledWith("report_tab-1_uuid");
  expect(store.getState().report.operationId).toBeNull();
  expect(store.getState().report.inProgress).toBe(false);
});

test("cancel after a board-tab provider remount uses the stable registered report owner", async () => {
  store = createTreeStore("tab-1");
  store.getState().makeMoves({ payload: ["e4"] });
  const firstStore = store;
  await renderPanel();
  await act(async () => {
    mocks.reportModalProps!.registerOperation("report_tab-1_uuid");
  });
  tabStorage.flush();

  await act(async () => root.unmount());
  store = createTreeStore("tab-1");
  expect(store).toBe(firstStore);
  root = createRoot(host);
  await renderPanel();

  expect(mocks.progressButtonProps?.id).toBe("report_tab-1_uuid");
  await act(async () => {
    mocks.progressButtonProps?.onCancel?.();
  });
  expect(mocks.cancelAnalysis).toHaveBeenCalledWith("report_tab-1_uuid");
});

test("cancel rejection retains the active report and reports the failure once", async () => {
  const failure = new Error("cancel failed");
  mocks.cancelAnalysis.mockRejectedValueOnce(failure);
  await renderPanel();
  await act(async () => {
    mocks.reportModalProps!.registerOperation("report_tab-1_uuid");
    store.getState().setReportInProgress(true);
  });

  await expect(Promise.resolve(mocks.progressButtonProps!.onCancel!())).rejects.toBe(failure);
  expect(store.getState().report.operationId).toBe("report_tab-1_uuid");
  expect(store.getState().report.inProgress).toBe(true);
  expect(mocks.notifyUnlessCancelled).toHaveBeenCalledOnce();
  expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Common.Error", failure);
});

test("report failure shows the snapshot reason and the cleanup warning", async () => {
  const failure = {
    tag: "engine-failure",
    category: "operation-and-cleanup",
    message: "Engine failed. Temporary cleanup also failed",
    engineFailure: {
      kind: "process-exit",
      exitStatus: null,
      reason: "Safe engine reason",
      entries: [],
    },
  };
  mocks.cancelAnalysis.mockRejectedValueOnce(failure);
  await renderPanel();
  await act(async () => {
    mocks.reportModalProps!.registerOperation("report_tab-1_uuid");
    store.getState().setReportInProgress(true);
  });
  await expect(Promise.resolve(mocks.progressButtonProps!.onCancel!())).rejects.toBe(failure);
  expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith(
    "Common.Error",
    expect.objectContaining({
      message: "Safe engine reason Board.Analysis.EngineCleanupFailed",
    }),
  );
});

test("a late cancel acknowledgement cannot clear a replacement report", async () => {
  let acknowledge: () => void = () => undefined;
  mocks.cancelAnalysis.mockReturnValueOnce(new Promise<void>((resolve) => (acknowledge = resolve)));
  await renderPanel();
  await act(async () => {
    mocks.reportModalProps!.registerOperation("report-A");
    store.getState().setReportInProgress(true);
  });

  const cancellation = Promise.resolve(mocks.progressButtonProps!.onCancel!());
  await act(async () => {
    store.getState().setReportOperationId("report-B");
    acknowledge();
    await cancellation;
  });
  expect(store.getState().report.operationId).toBe("report-B");
  expect(store.getState().report.inProgress).toBe(true);
});

test("a finished progress item clears inProgress while leaving the operation id", async () => {
  await renderPanel();
  await act(async () => {
    mocks.reportModalProps!.registerOperation("op-1");
    store.getState().setReportInProgress(true);
  });

  mocks.progress.finished = true;
  await renderPanel();

  expect(mocks.progressId).toBe("op-1");
  expect(store.getState().report.inProgress).toBe(false);
  expect(store.getState().report.operationId).toBe("op-1");
});

test("inProgress with no operationId is treated as not running", async () => {
  store.getState().setReportInProgress(true);
  await renderPanel();
  await act(async () => {
    await Promise.resolve();
  });

  expect(store.getState().report.inProgress).toBe(false);
  expect(store.getState().report.operationId).toBeNull();
  expect(mocks.getProgress).not.toHaveBeenCalled();
});

test("a finished progress lookup keeps report identity until result publication", async () => {
  mocks.getProgress.mockResolvedValue(finishedItem("op-1"));
  store.getState().setReportOperationId("op-1");
  store.getState().setReportInProgress(true);

  await renderPanel();
  await act(async () => {
    await Promise.resolve();
  });

  expect(store.getState().report.inProgress).toBe(false);
  expect(store.getState().report.operationId).toBe("op-1");
});

test("an absent progress lookup leaves a running report intact", async () => {
  mocks.getProgress.mockResolvedValue(null);
  store.getState().setReportOperationId("op-1");
  store.getState().setReportInProgress(true);

  await renderPanel();
  await act(async () => {
    await Promise.resolve();
  });

  expect(store.getState().report.inProgress).toBe(true);
  expect(store.getState().report.operationId).toBe("op-1");
});

test("a running progress lookup leaves a running report intact", async () => {
  mocks.getProgress.mockResolvedValue(runningItem("op-1"));
  store.getState().setReportOperationId("op-1");
  store.getState().setReportInProgress(true);

  await renderPanel();
  await act(async () => {
    await Promise.resolve();
  });

  expect(store.getState().report.inProgress).toBe(true);
  expect(store.getState().report.operationId).toBe("op-1");
});

test("a rejected progress lookup leaves a running report intact", async () => {
  mocks.getProgress.mockRejectedValue(new Error("lookup failed"));
  store.getState().setReportOperationId("op-1");
  store.getState().setReportInProgress(true);

  await renderPanel();
  await act(async () => {
    await Promise.resolve();
  });

  expect(store.getState().report.inProgress).toBe(true);
  expect(store.getState().report.operationId).toBe("op-1");
});

test("a lookup for operation A that resolves after B is current does not clear B", async () => {
  let resolveA: (value: ProgressItem) => void = () => undefined;
  mocks.getProgress.mockImplementation((id: string) => {
    if (id === "op-A") {
      return new Promise<ProgressItem>((resolve) => {
        resolveA = resolve;
      });
    }
    return Promise.resolve(runningItem(id));
  });
  store.getState().setReportOperationId("op-A");
  store.getState().setReportInProgress(true);

  await renderPanel();
  await act(async () => {
    store.getState().setReportOperationId("op-B");
  });
  await act(async () => {
    resolveA(finishedItem("op-A"));
    await Promise.resolve();
  });

  expect(store.getState().report.operationId).toBe("op-B");
  expect(store.getState().report.inProgress).toBe(true);
});

test("ReportModal does not take a progress lease when starting analysis", async () => {
  mocks.reportingMode = true;
  await renderPanel();
  await act(async () => {
    host.querySelector<HTMLButtonElement>("button[type='submit']")!.click();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(mocks.analyzeGame).toHaveBeenCalled();
  expect(mocks.startProgress).not.toHaveBeenCalled();
  expect(store.getState().report.operationId).toBe("report_tab-1_operation-uuid");
});

test("moves added after the end leave a stored review, its look-up and a run as they are", async () => {
  store = createTreeStore("tab-1");
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  store.getState().setGameEnd([0, 0]);
  const { root: asPlayed } = store.getState();
  const playedKey = await sha256Hex(reportRootFingerprint(asPlayed.fen, getMainLine(asPlayed)));
  // The game opens with a move added after its end; another one follows during the run.
  store.getState().makeMoves({ payload: ["Nf3"] });
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeStoredAnalysisJson(3));
  await renderPanel();
  await waitForAssertion(() => expect(reviewShown()).toBe(true));
  const scoreboard = () => host.querySelector("table")!.textContent;
  const before = scoreboard();

  const completion = deferred<typeof completedAnalysis>();
  mocks.analyzeGame.mockReturnValueOnce(completion.promise);
  mocks.reportingMode = true;
  await renderPanel();
  await act(async () => {
    host.querySelector<HTMLButtonElement>("button[type='submit']")!.click();
    await Promise.resolve();
  });
  await act(async () => store.getState().makeMoves({ payload: ["Nc6"] }));
  expect(mocks.cancelAnalysis).not.toHaveBeenCalled();
  expect(host.querySelector('[data-testid="report-outdated"]')).toBeNull();
  expect(scoreboard()).toBe(before);

  const [position] = completedAnalysis.positions;
  await act(async () => {
    completion.resolve({ ...completedAnalysis, positions: [position, position, position] });
  });
  await waitForAssertion(() => expect(store.getState().report.inProgress).toBe(false));
  expect(mocks.analyzeGame.mock.calls[0][5].moves).toEqual(["e2e4", "e7e5"]);
  expect(reviewShown()).toBe(false);
  const { root } = store.getState();
  const wholeKey = await sha256Hex(reportRootFingerprint(root.fen, getMainLine(root)));
  expect(wholeKey).not.toBe(playedKey);
  // The run is stored under the played moves, where the next look-up finds it.
  await waitForAssertion(() =>
    expect(mocks.reviewCachePutAnalysis).toHaveBeenCalledWith(
      playedKey,
      REVIEW_RULES_VERSION,
      expect.any(String),
      // The game's review is found by the whole line.
      wholeKey,
    ),
  );
  expect(mocks.reviewCacheGetAnalysis.mock.calls.map(([key]) => key)).toEqual([playedKey]);
});

test("a repertoire in Read offers no report and says how to get one", async () => {
  store.setState({ editMode: "read" });
  await renderPanel();
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((element) => element.textContent === label)!;
  const generate = button("Board.Analysis.GenerateReport");
  expect(generate.disabled).toBe(true);
  expect(generate.closest<HTMLElement>("[data-tooltip]")?.dataset.tooltip).toBe(
    "Repertoire.Mode.SwitchToEdit",
  );
  await act(async () => {
    const { root, report } = store.getState();
    store.setState({
      report: { ...report, summary: { ...summary, fingerprint: reportFingerprint(root) } },
    });
  });
  const regenerate = button("Board.Analysis.Report.Regenerate");
  expect(regenerate.disabled).toBe(true);
  expect(regenerate.dataset.tooltip).toBeUndefined();
  expect(regenerate.closest<HTMLElement>("[data-tooltip]")?.dataset.tooltip).toBe(
    "Repertoire.Mode.SwitchToEdit",
  );
  // A run that is still going keeps its progress and Cancel.
  await act(async () => {
    store.getState().setReportOperationId("running");
    store.getState().setReportInProgress(true);
  });
  expect(mocks.progressButtonProps).toMatchObject({ id: "running" });
  await act(async () => store.getState().setReportInProgress(false));
  await act(async () => store.setState({ editMode: "edit" }));
  expect(button("Board.Analysis.Report.Regenerate").disabled).toBe(false);
});

test.each([
  { mode: "read", notices: 1 },
  { mode: "edit", notices: 0 },
] as const)("a run that ends in $mode shows $notices notice", async ({ mode, notices }) => {
  const show = vi.spyOn(notifications, "show").mockReturnValue("notice");
  const completion = deferred<typeof completedAnalysis>();
  mocks.reportingMode = true;
  mocks.analyzeGame.mockReturnValueOnce(completion.promise);
  store = createTreeStore("tab-1");
  store.setState({ editMode: "edit" });
  await renderPanel();
  await act(async () => {
    host.querySelector<HTMLButtonElement>("button[type='submit']")!.click();
    await Promise.resolve();
  });
  await act(async () => {
    store.setState({ editMode: mode });
    completion.resolve(completedAnalysis);
  });
  await waitForAssertion(() => expect(store.getState().report.inProgress).toBe(false));
  expect(store.getState().root.score === null).toBe(mode === "read");
  expect(show.mock.calls.map(([notice]) => notice.message)).toEqual(
    Array(notices).fill("Board.Analysis.Report.NotAddedInRead"),
  );
  show.mockRestore();
});

test("report completion waits for a pending close that rejects, then settles the live store", async () => {
  const completion = deferred<typeof completedAnalysis>();
  mocks.reportingMode = true;
  mocks.analyzeGame.mockReturnValueOnce(completion.promise);
  store = createTreeStore("tab-1");
  await renderPanel();
  await act(async () => {
    host.querySelector<HTMLButtonElement>("button[type='submit']")!.click();
    await Promise.resolve();
  });
  const close = invalidateReportOwner("tab-1");

  await act(async () => {
    completion.resolve(completedAnalysis);
    await Promise.resolve();
  });
  expect(store.getState().root.score).toBeNull();
  expect(store.getState().report.inProgress).toBe(true);

  await act(async () => {
    restoreReportOwner("tab-1", close);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(store.getState().root.score).toEqual(completedAnalysis.positions[0].best[0].score);
  expect(store.getState().report.inProgress).toBe(false);
});

test("report completion waits for a pending close that succeeds, then discards the result", async () => {
  const completion = deferred<typeof completedAnalysis>();
  mocks.reportingMode = true;
  mocks.analyzeGame.mockReturnValueOnce(completion.promise);
  store = createTreeStore("tab-1");
  await renderPanel();
  await act(async () => {
    host.querySelector<HTMLButtonElement>("button[type='submit']")!.click();
    await Promise.resolve();
  });
  invalidateReportOwner("tab-1");

  await act(async () => {
    completion.resolve(completedAnalysis);
    await Promise.resolve();
  });
  expect(store.getState().root.score).toBeNull();

  await act(async () => {
    closeTreeStore("tab-1");
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(store.getState().root.score).toBeNull();
  expect(createTreeStore("tab-1")).not.toBe(store);
});

test("close between rollback decision and report continuation cannot republish the result", async () => {
  const completion = deferred<typeof completedAnalysis>();
  mocks.reportingMode = true;
  mocks.analyzeGame.mockReturnValueOnce(completion.promise);
  store = createTreeStore("tab-1");
  await renderPanel();
  await act(async () => {
    host.querySelector<HTMLButtonElement>("button[type='submit']")!.click();
    await Promise.resolve();
  });
  const close = invalidateReportOwner("tab-1");
  await act(async () => {
    completion.resolve(completedAnalysis);
    await Promise.resolve();
  });

  await act(async () => {
    restoreReportOwner("tab-1", close);
    queueMicrotask(() => closeTreeStore("tab-1"));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(store.getState().root.score).toBeNull();
  expect(createTreeStore("tab-1")).not.toBe(store);
});

const cp = (value: number) => ({ value: { type: "cp" as const, value }, wdl: null });

test("one side without a scored move shows a dash beside the other side's card", async () => {
  store.setState((state) => ({
    ...state,
    root: { ...state.root, children: [{ ...state.root.children[0], score: cp(20) }] },
  }));
  await renderPanel();
  const cards = host.querySelectorAll('[data-testid="report-accuracy"]');
  expect(cards).toHaveLength(2);
  expect(cards[0].textContent).toContain("%");
  expect(cards[1].textContent).toContain("–");
  expect(cards[1].textContent).not.toContain("%");
});

test("neither side scored hides both cards and says so in the chart area, with one button on top", async () => {
  await renderPanel();
  expect(host.querySelectorAll('[data-testid="report-accuracy"]')).toHaveLength(0);
  const empty = host.querySelector('[data-testid="report-not-analysed"]')!;
  expect(empty.textContent).toContain("Board.Analysis.Report.NotAnalysed");
  expect(empty.querySelector("button")).toBeNull();
  expect(mocks.progressButtonProps).toMatchObject({ compact: true });
});

test("a game without moves says that a report needs moves", async () => {
  store
    .getState()
    .setState({ ...store.getState(), root: { ...store.getState().root, children: [] } });
  await renderPanel();
  expect(host.querySelector('[data-testid="report-needs-moves"]')?.textContent).toBe(
    "Board.Analysis.Report.NeedsMoves",
  );
  expect(mocks.progressButtonProps).toBeNull();
});

const summary = {
  engine: "Stockfish 17",
  goMode: { t: "Depth" as const, c: 18 },
  createdAt: Date.UTC(2026, 10, 22),
  missingEvaluations: 2,
  novelty: "notFound" as const,
};

test("a summary of the current game shows its provenance and the quiet regenerate action", async () => {
  const { root } = store.getState();
  store.setState((state) => ({
    report: {
      ...state.report,
      summary: { ...summary, fingerprint: reportRootFingerprint(root.fen, getMainLine(root)) },
    },
  }));
  await renderPanel();
  expect(host.querySelector('[data-testid="report-provenance"]')).not.toBeNull();
  expect(mocks.t).toHaveBeenCalledWith(
    "Board.Analysis.Report.Provenance",
    expect.objectContaining({ engine: "Stockfish 17", limit: "Board.Analysis.Report.Limit.Depth" }),
  );
  expect(mocks.t).toHaveBeenCalledWith("Board.Analysis.Report.MissingEvaluations", {
    positions: 2,
  });
  expect(host.querySelector('[data-testid="report-outdated"]')).toBeNull();
  expect(mocks.progressButtonProps).toBeNull();
  const regenerate = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Board.Analysis.Report.Regenerate",
  );
  expect(regenerate).toBeDefined();
  await act(async () => regenerate!.click());
  expect(mocks.setReportingMode).toHaveBeenCalledWith(true);
});

test("during an active run on a current report, the progress control stays visible", async () => {
  const { root } = store.getState();
  store.setState((state) => ({
    report: {
      ...state.report,
      inProgress: true,
      operationId: "op-running",
      summary: { ...summary, fingerprint: reportRootFingerprint(root.fen, getMainLine(root)) },
    },
  }));
  await renderPanel();
  expect(mocks.progressButtonProps).toMatchObject({
    id: "op-running",
    labels: { action: "Board.Analysis.GenerateReport" },
  });
});

test("a summary of another game shows the changed-game hint instead", async () => {
  store.setState((state) => ({
    report: { ...state.report, summary: { ...summary, fingerprint: "another game" } },
  }));
  await renderPanel();
  expect(host.querySelector('[data-testid="report-provenance"]')).toBeNull();
  expect(host.querySelector('[data-testid="report-outdated"]')?.textContent).toBe(
    "Board.Analysis.Report.Outdated",
  );
  expect(mocks.progressButtonProps).toMatchObject({
    labels: { action: "Board.Analysis.GenerateReport" },
  });
});

test("a key moment row goes to the position before its move and links the better move", async () => {
  store.getState().makeMoves({ payload: ["e5"] });
  store.getState().goToStart();
  store.getState().makeMoves({ payload: ["d4"] });
  store.setState((state) => {
    const [e4, d4] = state.root.children;
    return {
      root: {
        ...state.root,
        score: cp(20),
        children: [
          { ...e4, nags: [2], score: cp(-80) },
          { ...d4, reportLine: true as const },
        ],
      },
    };
  });
  store.getState().goToMove([0]);
  await renderPanel();
  const rows = host.querySelectorAll('[data-testid="report-key-moment"]');
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toContain("1. e4?");
  expect(rows[0].textContent).toContain("+0.20 → -0.80");
  expect(rows[0].textContent).toContain("Board.Analysis.Report.BetterMove");
  expect(mocks.t).toHaveBeenCalledWith("Board.Analysis.Report.BetterMove", { move: "d4" });
  const rowButtons = rows[0].querySelectorAll<HTMLButtonElement>("button");
  await act(async () => rowButtons[0].click());
  // D4: focusing a moment goes to the position before the move.
  expect(store.getState().position).toEqual([]);
  expect(mocks.setReviewFocus).toHaveBeenCalledWith(
    expect.objectContaining({
      documentId: store.getState().documentId,
      path: [],
      fen: store.getState().root.fen,
      summaryCreatedAt: null,
      playedSan: "e4",
      betterSan: "d4",
    }),
  );
  // Clicking the better-line link goes to that child move.
  await act(async () => rowButtons[1].click());
  expect(store.getState().position).toEqual([1]);
});

function makeStoredDerived(length: number): DerivedReport {
  return {
    evaluations: Array.from({ length }, (_, index) => ({
      score: { value: { type: "cp", value: 30 - index * 100 }, wdl: null },
      depth: 16,
    })),
    marks: Array.from({ length }, (_, index) => (index === 1 ? "??" : null)),
    facts: length > 1 ? [{ mainlineIndex: 1, kind: "decisive", betterLine: ["d4"] }] : [],
    missingEvaluations: 0,
  };
}

function makeStoredAnalysisJson(length: number, analyzedAt = Date.UTC(2026, 10, 20, 12, 0, 0)) {
  return JSON.stringify(
    buildStoredAnalysisDocument({
      derived: makeStoredDerived(length),
      engine: "Stockfish 17",
      goMode: { t: "Time", c: 500 },
      analyzedAt,
    }),
  );
}

const reviewShown = () => store.getState().report.summary?.shownOnly === true;

async function waitForAssertion(assertion: () => void) {
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assertion();
  });
}

test("O10: shows a stored review by itself, without an analysis or an unsaved change", async () => {
  const analyzedAt = Date.UTC(2026, 10, 20, 12, 0, 0);
  const { root: initialRoot } = store.getState();
  const fingerprint = reportRootFingerprint(initialRoot.fen, getMainLine(initialRoot));
  const expectedKey = await sha256Hex(fingerprint);
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeStoredAnalysisJson(2, analyzedAt));
  store.getState().save();

  await renderPanel();
  await waitForAssertion(() => {
    expect(host.querySelector('[data-testid="report-provenance"]')).not.toBeNull();
  });

  expect(mocks.reviewCacheGetAnalysis).toHaveBeenCalledTimes(1);
  expect(mocks.reviewCacheGetAnalysis).toHaveBeenCalledWith(expectedKey, REVIEW_RULES_VERSION);
  expect(mocks.analyzeGame).not.toHaveBeenCalled();
  expect(store.getState().dirty).toBe(false);
  expect(store.getState().report.summary).toMatchObject({
    engine: "Stockfish 17",
    goMode: { t: "Time", c: 500 },
    createdAt: analyzedAt,
    novelty: "notRequested",
    fingerprint,
    shownOnly: true,
  });
  expect(store.getState().root.children[0].nags).toEqual([4]);
  const regenerate = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Board.Analysis.Report.Regenerate",
  );
  expect(regenerate?.dataset.tooltip).toBe("Board.Analysis.Report.RegenerateDesc");
});

type Deferred = ReturnType<typeof deferred<boolean[]>>;

/** A stored report of 1.e4 that calls the move an interesting sacrifice. */
function makeSacrificeReportJson() {
  const document = JSON.parse(makeStoredAnalysisJson(2));
  document.derived.marks = [null, "!?"];
  document.derived.facts = [];
  return JSON.stringify(document);
}

test("a stored review is shown without the sacrifice marks today's rule does not give", async () => {
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeSacrificeReportJson());
  mocks.reportSacrificeFlags.mockResolvedValue([false, false]);

  await renderPanel();
  await waitForAssertion(() => expect(reviewShown()).toBe(true));

  const { root } = store.getState();
  expect(mocks.reportSacrificeFlags).toHaveBeenCalledWith(root.fen, getMainLine(root));
  expect(root.children[0].nags).toEqual([]);
});

test("a stored review whose sacrifices cannot be checked is shown with its marks", async () => {
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeSacrificeReportJson());
  mocks.reportSacrificeFlags.mockRejectedValue(new Error("broken"));

  await renderPanel();
  await waitForAssertion(() => expect(reviewShown()).toBe(true));

  expect(store.getState().root.children[0].nags).toEqual([5]);
  expect(mocks.warnSafely).toHaveBeenCalledTimes(1);
});

test.each([
  { name: "answers", settle: (check: Deferred) => check.resolve([false, false]) },
  { name: "fails", settle: (check: Deferred) => check.reject(new Error("broken")) },
])("a sacrifice check that $name after the document changed does nothing", async ({ settle }) => {
  const pending = deferred<boolean[]>();
  mocks.reviewCacheGetAnalysis
    .mockResolvedValueOnce(makeSacrificeReportJson())
    .mockResolvedValue(null);
  mocks.reportSacrificeFlags.mockReturnValue(pending.promise);

  await renderPanel();
  await waitForAssertion(() => expect(mocks.reportSacrificeFlags).toHaveBeenCalledTimes(1));
  // The same moves in another document: only its identity tells the late answer apart.
  await act(async () => {
    store.getState().reset();
    store.getState().makeMove({ payload: "e4", mainline: true });
  });
  await waitForAssertion(() => expect(mocks.reviewCacheGetAnalysis).toHaveBeenCalledTimes(2));
  await act(async () => {
    settle(pending);
    await pending.promise.catch(() => undefined);
    await Promise.resolve();
  });

  expect(reviewShown()).toBe(false);
  expect(mocks.warnSafely).not.toHaveBeenCalled();
});

test.each([
  // The stored review calls 1.e4 a blunder (NAG 4); the user's own mark is `!` (NAG 1).
  { marks: "unmarked", own: false, shown: [4] },
  { marks: "unmarked", own: true, shown: [1] },
  { marks: "all", own: true, shown: [1] },
  { marks: "none", own: false, shown: [] },
] as const)(
  "O10: a shown review follows the marks choice $marks and keeps an own mark ($own)",
  async ({ marks, own, shown }) => {
    getDefaultStore().set(reportSettingsAtom, { ...mocks.reportSettings, marks });
    mocks.reviewCacheGetAnalysis.mockResolvedValue(makeStoredAnalysisJson(2));
    if (own) {
      store.getState().goToMove([0]);
      store.getState().setAnnotation("!");
    }

    await renderPanel();
    await waitForAssertion(() => expect(reviewShown()).toBe(true));
    expect(store.getState().root.children[0].nags).toEqual(shown);
    expect(store.getState().root.children[0].score?.value).toEqual({ type: "cp", value: -70 });
  },
);

test("O10: the better lines follow their switch at once, and Save to game writes the review", async () => {
  getDefaultStore().set(reportSettingsAtom, { ...mocks.reportSettings, variations: true });
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeStoredAnalysisJson(2));
  store.getState().save();
  await renderPanel();
  const lines = () => store.getState().root.children.map((child) => child.san);
  await waitForAssertion(() => expect(lines()).toEqual(["e4", "d4"]));

  await act(async () =>
    getDefaultStore().set(reportSettingsAtom, { ...mocks.reportSettings, variations: false }),
  );
  await waitForAssertion(() => expect(lines()).toEqual(["e4"]));
  const lookups = mocks.reviewCacheGetAnalysis.mock.calls.length;
  await act(async () => await Promise.resolve());
  expect(mocks.reviewCacheGetAnalysis).toHaveBeenCalledTimes(lookups);

  await act(async () =>
    getDefaultStore().set(reportSettingsAtom, { ...mocks.reportSettings, variations: true }),
  );
  await waitForAssertion(() => expect(lines()).toEqual(["e4", "d4"]));
  expect(store.getState().dirty).toBe(false);

  const saveButton = () =>
    host.querySelector<HTMLButtonElement>('[data-testid="report-save-to-game"]');
  await act(async () => saveButton()!.click());
  expect(store.getState().dirty).toBe(true);
  expect(reviewShown()).toBe(false);
  expect(saveButton()).toBeNull();
});

test("O10: a review shown by an earlier build gets its better lines", async () => {
  getDefaultStore().set(reportSettingsAtom, { ...mocks.reportSettings, variations: true });
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeStoredAnalysisJson(2));
  const { root } = store.getState();
  store.getState().showStoredReview(makeStoredDerived(2), {
    fingerprint: reportRootFingerprint(root.fen, getMainLine(root)),
    engine: "Stockfish 17",
    goMode: { t: "Time", c: 500 },
    marks: "unmarked",
    lines: false,
    createdAt: 1,
  });
  store.setState((state) => {
    const { lines: _lines, ...summary } = state.report.summary!;
    return { report: { ...state.report, summary } };
  });
  await renderPanel();
  await waitForAssertion(() => expect(store.getState().root.children[1]?.san).toBe("d4"));
});

test("O10: a scoresheet under review opens no stored review until the review ends", async () => {
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeStoredAnalysisJson(2));
  store.setState({ scoresheetReview: {} as never });
  await renderPanel();
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(mocks.reviewCacheGetAnalysis).not.toHaveBeenCalled();
  await act(async () => store.setState({ scoresheetReview: undefined }));
  await waitForAssertion(() => expect(reviewShown()).toBe(true));
});

test("O10: undoing a report does not bring it back from the store", async () => {
  const { root } = store.getState();
  store.getState().setReportOperationId("op-undo");
  expect(
    store.getState().applyReport(
      {
        positions: [0, 1].map(() => ({ best: [], terminal: null, isSacrifice: false })),
        novelty: { kind: "notRequested" },
      },
      {
        operationId: "op-undo",
        fingerprint: reportRootFingerprint(root.fen, getMainLine(root)),
        engine: "Stockfish",
        goMode: { t: "Time", c: 500 },
        marks: "unmarked",
        lines: false,
        createdAt: 1,
      },
    ),
  ).toBe(true);
  store.getState().undo();
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeStoredAnalysisJson(2));
  await renderPanel();
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(mocks.reviewCacheGetAnalysis).not.toHaveBeenCalled();
  expect(reviewShown()).toBe(false);
});

test("O10: no stored review shows no review and logs nothing", async () => {
  mocks.reviewCacheGetAnalysis.mockResolvedValue(null);
  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.reviewCacheGetAnalysis).toHaveBeenCalledTimes(1);
  });
  await act(async () => {
    await Promise.resolve();
  });

  expect(reviewShown()).toBe(false);
  expect(mocks.reviewCacheReportInvalid).not.toHaveBeenCalled();
  expect(mocks.warnSafely).not.toHaveBeenCalled();
});

test("O10: a cache error shows no review and logs a warning", async () => {
  mocks.reviewCacheGetAnalysis.mockRejectedValue(new ReviewCacheCommandError("unavailable"));
  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.warnSafely).toHaveBeenCalledWith(expect.stringContaining("unavailable"));
  });

  expect(reviewShown()).toBe(false);
  expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
});

test("O10: a cancelled cache lookup shows no review and suppresses the warning", async () => {
  mocks.reviewCacheGetAnalysis.mockRejectedValue(new ReviewCacheCommandError("cancelled"));
  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.reviewCacheGetAnalysis).toHaveBeenCalledTimes(1);
  });
  await act(async () => {
    await Promise.resolve();
  });

  expect(reviewShown()).toBe(false);
  expect(mocks.warnSafely).not.toHaveBeenCalled();
  expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
});

test("O10: a WebCrypto failure hashing the fingerprint logs its own warning instead of a cache storage error", async () => {
  vi.stubGlobal("crypto", {
    randomUUID: () => "operation-uuid",
    subtle: { digest: vi.fn().mockRejectedValue(new Error("digest unavailable")) },
  });
  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.warnSafely).toHaveBeenCalledWith(
      expect.stringContaining("hashing the game failed"),
    );
  });

  expect(mocks.reviewCacheGetAnalysis).not.toHaveBeenCalled();
  expect(reviewShown()).toBe(false);
  expect(mocks.warnSafely).not.toHaveBeenCalledWith(expect.stringContaining("(storage)"));
});

test("O10: a stored document failing validation is reported to the cache and shows no review", async () => {
  const { root: initialRoot } = store.getState();
  const expectedKey = await sha256Hex(
    reportRootFingerprint(initialRoot.fen, getMainLine(initialRoot)),
  );
  mocks.reviewCacheGetAnalysis.mockResolvedValue("{not valid json");

  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.reviewCacheReportInvalid).toHaveBeenCalledWith("analysis", expectedKey, null);
  });

  expect(reviewShown()).toBe(false);
});

test("O10: a rejecting reviewCacheReportInvalid logs a warning without leaving an unhandled rejection", async () => {
  mocks.reviewCacheGetAnalysis.mockResolvedValue("{not valid json");
  mocks.reviewCacheReportInvalid.mockRejectedValue(new ReviewCacheCommandError("storage"));

  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.warnSafely).toHaveBeenCalledWith(
      expect.stringContaining("failed to report invalid stored analysis (storage)"),
    );
  });

  expect(reviewShown()).toBe(false);
});

test("O10: a stored document with mismatched rulesVersion is reported invalid and shows no review", async () => {
  const { root: initialRoot } = store.getState();
  const expectedKey = await sha256Hex(
    reportRootFingerprint(initialRoot.fen, getMainLine(initialRoot)),
  );
  const wrongVersion = JSON.stringify({
    ...JSON.parse(makeStoredAnalysisJson(2)),
    rulesVersion: REVIEW_RULES_VERSION + 1,
  });
  mocks.reviewCacheGetAnalysis.mockResolvedValue(wrongVersion);

  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.reviewCacheReportInvalid).toHaveBeenCalledWith("analysis", expectedKey, null);
  });

  expect(reviewShown()).toBe(false);
});

test("O10: a stored document with an out-of-range analyzedAt timestamp is reported invalid and shows no review", async () => {
  const { root: initialRoot } = store.getState();
  const expectedKey = await sha256Hex(
    reportRootFingerprint(initialRoot.fen, getMainLine(initialRoot)),
  );
  const badDate = JSON.stringify({
    ...JSON.parse(makeStoredAnalysisJson(2)),
    analyzedAt: 1e20,
  });
  mocks.reviewCacheGetAnalysis.mockResolvedValue(badDate);

  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.reviewCacheReportInvalid).toHaveBeenCalledWith("analysis", expectedKey, null);
  });

  expect(reviewShown()).toBe(false);
});

test("O10: a stored document with mismatched mainline length is reported invalid and shows no review", async () => {
  const { root: initialRoot } = store.getState();
  const expectedKey = await sha256Hex(
    reportRootFingerprint(initialRoot.fen, getMainLine(initialRoot)),
  );
  // Game has 1 move (2 mainline nodes), stored document has 4 positions.
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeStoredAnalysisJson(4));

  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.reviewCacheReportInvalid).toHaveBeenCalledWith("analysis", expectedKey, null);
  });

  expect(reviewShown()).toBe(false);
});

test("O10: drops a late cache answer after the tab's document changes with the same mainline", async () => {
  const pending = deferred<string | null>();
  mocks.reviewCacheGetAnalysis.mockReturnValueOnce(pending.promise).mockResolvedValue(null);

  const initialFingerprint = reportRootFingerprint(
    store.getState().root.fen,
    getMainLine(store.getState().root),
  );
  const initialDocumentId = store.getState().documentId;

  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.reviewCacheGetAnalysis).toHaveBeenCalledTimes(1);
  });

  // Replace the document (increments documentId) with the exact same mainline so fingerprint stays identical.
  await act(async () => {
    store.getState().reset();
    store.getState().makeMove({ payload: "e4", mainline: true });
  });
  await waitForAssertion(() => {
    expect(mocks.reviewCacheGetAnalysis).toHaveBeenCalledTimes(2);
  });
  expect(store.getState().documentId).not.toBe(initialDocumentId);
  expect(reportRootFingerprint(store.getState().root.fen, getMainLine(store.getState().root))).toBe(
    initialFingerprint,
  );

  // Resolve the first document's lookup late.
  await act(async () => {
    pending.resolve(makeStoredAnalysisJson(2));
    await pending.promise;
    await Promise.resolve();
  });

  expect(reviewShown()).toBe(false);
});

test("O10: drops a late cache answer after the mainline fingerprint changes", async () => {
  const pending = deferred<string | null>();
  mocks.reviewCacheGetAnalysis.mockReturnValueOnce(pending.promise).mockResolvedValue(null);

  await renderPanel();
  await waitForAssertion(() => {
    expect(mocks.reviewCacheGetAnalysis).toHaveBeenCalledTimes(1);
  });

  await act(async () => {
    store.getState().goToMove([0]);
    store.getState().makeMove({ payload: "e5", mainline: true });
  });
  await waitForAssertion(() => {
    expect(mocks.reviewCacheGetAnalysis).toHaveBeenCalledTimes(2);
  });

  await act(async () => {
    pending.resolve(makeStoredAnalysisJson(2));
    await pending.promise;
    await Promise.resolve();
  });

  expect(reviewShown()).toBe(false);
});

test("O10: skips the lookup while a report is running in the tab", async () => {
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeStoredAnalysisJson(2));
  store.getState().setReportOperationId("op-running");
  store.getState().setReportInProgress(true);
  await renderPanel();
  // deterministicDigest resolves on the microtask queue, so flushing microtasks is a complete
  // boundary for sha256Hex + reviewCacheGetAnalysis without any timer race.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(mocks.subtleDigest).not.toHaveBeenCalled();
  expect(mocks.reviewCacheGetAnalysis).not.toHaveBeenCalled();
  expect(reviewShown()).toBe(false);
});

test("O10: falls back to the default locale when formatting a report date with an invalid language tag", async () => {
  const analyzedAt = Date.UTC(2026, 10, 20, 12, 0, 0);
  mocks.language = "not_a_valid_locale_tag!!!";
  mocks.reviewCacheGetAnalysis.mockResolvedValue(makeStoredAnalysisJson(2, analyzedAt));

  await renderPanel();
  await waitForAssertion(() => expect(reviewShown()).toBe(true));

  const expectedFallback = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
    analyzedAt,
  );
  expect(expectedFallback.length).toBeGreaterThan(0);
  expect(mocks.t).toHaveBeenCalledWith(
    "Board.Analysis.Report.Provenance",
    expect.objectContaining({ date: expectedFallback }),
  );
});

test("O10: ReportProvenance renders without throwing when a persisted summary has an out-of-range createdAt", async () => {
  const { root: initialRoot } = store.getState();
  store.setState((state) => ({
    report: {
      ...state.report,
      summary: {
        ...summary,
        createdAt: 1e20,
        fingerprint: reportRootFingerprint(initialRoot.fen, getMainLine(initialRoot)),
      },
    },
  }));

  await renderPanel();

  expect(host.querySelector('[data-testid="report-provenance"]')).not.toBeNull();
  expect(mocks.t).toHaveBeenCalledWith(
    "Board.Analysis.Report.Provenance",
    expect.objectContaining({ date: "" }),
  );
});

describe("Debrief with the Coach (step 4, K3)", () => {
  type Writable = Parameters<ReturnType<typeof getDefaultStore>["set"]>[0];
  const setPersonalCoachOn = (on: boolean) =>
    getDefaultStore().set(mocks.coachUsableAtom as Writable, on as never);

  afterEach(() => {
    setPersonalCoachOn(false);
    if (mocks.explainRequestAtom) {
      getDefaultStore().set(mocks.explainRequestAtom as Writable, null as never);
    }
  });

  function currentSummary() {
    const { root } = store.getState();
    store.setState((state) => ({
      report: {
        ...state.report,
        summary: { ...summary, fingerprint: reportRootFingerprint(root.fen, getMainLine(root)) },
      },
    }));
  }

  test("is offered only with the personal coach on and a current review", async () => {
    currentSummary();
    await renderPanel();
    expect(host.querySelector('[data-testid="report-debrief"]')).toBeNull();
    await act(async () => setPersonalCoachOn(true));
    expect(host.querySelector('[data-testid="report-debrief"]')?.textContent).toBe(
      "Board.Analysis.Report.Debrief",
    );
    store.setState((state) => ({
      report: { ...state.report, summary: { ...summary, fingerprint: "another game" } },
    }));
    await renderPanel();
    expect(host.querySelector('[data-testid="report-debrief"]')).toBeNull();
  });

  test("places one debrief request with the moves' analysis key and shows the Coach panel", async () => {
    currentSummary();
    setPersonalCoachOn(true);
    await renderPanel();
    await act(async () =>
      (host.querySelector('[data-testid="report-debrief"]') as HTMLButtonElement).click(),
    );
    const { computeAnalysisKeyFromRoot } = await import("@/utils/coach/reviewDocuments");
    const key = await computeAnalysisKeyFromRoot(store.getState().root);
    await vi.waitFor(() =>
      expect(getDefaultStore().get(mocks.explainRequestAtom as never)).toMatchObject({
        kind: "debrief",
        analysisKey: key,
        documentId: store.getState().documentId,
        fen: store.getState().currentNode().fen,
        question: "PersonalCoach.Debrief.FirstMessage",
      }),
    );
    const { selectStripTab } = await import("@/state/stripTab");
    expect(selectStripTab).toHaveBeenCalledWith(expect.anything(), "tab-1", "coach");
  });

  test("a failed debrief click speaks only while it is the newest one", async () => {
    currentSummary();
    setPersonalCoachOn(true);
    await renderPanel();
    let failFirst!: (cause: unknown) => void;
    mocks.subtleDigest.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((_resolve, reject) => {
          failFirst = reject;
        }),
    );
    const button = () => host.querySelector('[data-testid="report-debrief"]') as HTMLButtonElement;
    await act(async () => button().click());
    await act(async () => button().click());
    await vi.waitFor(() =>
      expect(getDefaultStore().get(mocks.explainRequestAtom as never)).toMatchObject({
        kind: "debrief",
      }),
    );
    await act(async () => failFirst(new Error("digest failed")));
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();

    // The newest click's own failure is told.
    mocks.subtleDigest.mockImplementationOnce(() => Promise.reject(new Error("digest failed")));
    await act(async () => button().click());
    await vi.waitFor(() => expect(mocks.notifyUnlessCancelled).toHaveBeenCalledTimes(1));
  });
});
