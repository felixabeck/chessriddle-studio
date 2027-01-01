import { atom, createStore } from "jotai";
import i18n from "i18next";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { PersonalToolCall } from "@/bindings";
import { setHelpTopicsLoaderForTests } from "@/components/assistant/topics";
import type { LocalEngine } from "@/utils/engines";
import { rawHelpTopics } from "@/components/assistant/topics/bundle";

const mocks = vi.hoisted(() => ({ logFailureSafely: vi.fn(async () => {}) }));
vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    logFailureSafely: mocks.logFailureSafely,
}));

// The real list is read from and saved to the application's storage.
vi.mock("@/state/atoms", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    enginesAtom: atom<LocalEngine[] | undefined>(undefined),
}));

const { studioHelp, studioLinks } = await import("./studioHelp");
const { enginesAtom, referenceDbAtom } = await import("@/state/atoms");
const { bytes, MAX_HELP_ANSWER_BYTES, MAX_TOOL_ANSWER_BYTES } =
    await import("./personalToolAnswer");

type HelpRequest = Extract<PersonalToolCall, { kind: "studioHelp" }>;

async function help(request: Partial<HelpRequest>, store = createStore()): Promise<string> {
    const outcome = await studioHelp(store, {
        kind: "studioHelp",
        build: "ChessRiddle Studio 1.0 on linux",
        topics: [],
        settings: false,
        ...request,
    });
    if (outcome.kind !== "studioHelp") throw new Error(`answered ${outcome.kind}`);
    expect(bytes(outcome.text)).toBeLessThanOrEqual(MAX_HELP_ANSWER_BYTES);
    return outcome.text;
}

const engine = (name: string): LocalEngine => ({
    type: "local",
    id: name,
    name,
    version: "1",
    handle: { id: { id: "engine-ref" }, kind: "engine" } as never,
    filename: "engine",
});

const topic = (id: string, body: string) => ({ id, title: id, summary: id, body });

const catalogues = import.meta.glob("../../translation/*.json", { eager: true }) as Record<
    string,
    { default: { translation: Record<string, string> } }
>;
const locales = Object.entries(catalogues).map(([path, catalogue]) => ({
    locale: /([\w-]+)\.json$/.exec(path)![1],
    translation: catalogue.default.translation,
}));

beforeAll(async () => {
    await i18n.init({
        lng: "en-US",
        keySeparator: false,
        nsSeparator: false,
        resources: Object.fromEntries(
            locales.map(({ locale, translation }) => [locale, { translation }]),
        ),
    });
});
beforeEach(() => vi.clearAllMocks());
afterEach(() => setHelpTopicsLoaderForTests(null));

test("a topic comes with the interface's labels and its links as Studio marks, whatever they name", async () => {
    setHelpTopicsLoaderForTests(async () => [
        topic(
            "coach",
            "{{label:SideBar.Library}}: [[page:library]], [[setting:board-image]], [[settings-category:coach]], [[feedback]].",
        ),
        topic("engines", "Not asked for."),
    ]);
    const text = await help({ topics: ["coach"] });
    expect(text).toContain(
        "Library: [[studio:page:library]], [[studio:setting:board-image]], [[studio:settings-category:coach]], [[studio:feedback]].",
    );
    expect(text).not.toContain("Not asked for.");
    expect(text).toContain("Installed engines:");
    expect(text).toContain("Reference database chosen: no");
});

test("the largest shipped topic arrives whole, beyond the bound of the other tools", async () => {
    // The labels of this language are the longest.
    await i18n.changeLanguage("hi-IN");
    const largest = [...rawHelpTopics].sort((a, b) => b.body.length - a.body.length)[0];
    const text = await help({ topics: [largest.id] });
    await i18n.changeLanguage("en-US");
    expect(bytes(text)).toBeGreaterThan(MAX_TOOL_ANSWER_BYTES);
    expect(text).not.toContain("Left out");
    const lastLine = largest.body.trimEnd().split("\n").at(-1)!.slice(0, 40).split(/[[{]/)[0];
    expect(text).toContain(lastLine);
});

test.each(locales)("every topic, and all settings, fit alone in $locale", async ({ locale }) => {
    const store = createStore();
    // More engines than are named, with the longest names in the widest script.
    store.set(enginesAtom as never, Array(21).fill(engine("ह".repeat(61))) as never);
    await i18n.changeLanguage(locale);
    const leftOut: string[] = [];
    for (const { id } of rawHelpTopics) {
        if ((await help({ topics: [id] }, store)).includes("Left out")) leftOut.push(id);
    }
    const settings = await help({ settings: true }, store);
    await i18n.changeLanguage("en-US");
    expect(leftOut).toEqual([]);
    expect(settings).not.toContain("Left out");
    expect(settings).toContain(`Installed engines: ${Array(20).fill("ह".repeat(60)).join(", ")}\n`);
    expect(settings).toContain("[[studio:setting:board-image]]");
    expect(settings).toContain("[[studio:page:library]]");
    expect(settings).toContain("[[studio:settings-category:board]]");
});

test("the setup facts say what is installed and chosen, and in which language", async () => {
    const store = createStore();
    expect(await help({ settings: true }, store)).toContain("Installed engines: not known");
    store.set(enginesAtom as never, [] as never);
    expect(await help({ settings: true }, store)).toContain("Installed engines: none");
    store.set(enginesAtom as never, [engine(" Stock\nfish 17 "), engine("Lc0")] as never);
    store.set(referenceDbAtom, { id: "db", kind: "database" } as never);
    await i18n.changeLanguage("de-DE");
    const text = await help({ settings: true }, store);
    await i18n.changeLanguage("en-US");
    expect(text.split("\n").slice(0, 3)).toEqual([
        "ChessRiddle Studio 1.0 on linux.",
        "Installed engines: Stock fish 17, Lc0",
        "Reference database chosen: yes",
    ]);
    expect(text).toContain("Interface language: de-DE");
});

test("a topic the bundle does not have is said to be missing", async () => {
    setHelpTopicsLoaderForTests(async () => [topic("engines", "Here.")]);
    const text = await help({ topics: ["coach", "engines"] });
    expect(text).toContain("The help topics (coach) could not be loaded.");
    expect(text).toContain("Here.");
});

test("what does not fit is named and nothing is cut", async () => {
    setHelpTopicsLoaderForTests(async () => [
        topic("coach", "a".repeat(40 * 1024)),
        topic("engines", "b".repeat(40 * 1024)),
    ]);
    const text = await help({ topics: ["coach", "engines"] });
    expect(text).toContain("a".repeat(40 * 1024));
    expect(text).not.toContain("bbb");
    expect(text).toContain("Left out, too long together: topic engines.");
});

test("topics that cannot be loaded are said to be missing, and the settings still come", async () => {
    setHelpTopicsLoaderForTests(async () => {
        throw new Error("chunk missing");
    });
    const text = await help({ topics: ["coach"], settings: true });
    expect(text).toContain("The help topics (coach) could not be loaded.");
    expect(text).toContain("[[studio:setting:board-image]]");
    expect(mocks.logFailureSafely).toHaveBeenCalledTimes(1);
});

test("an answer's targets are named from the registry and an unknown one is left out", () => {
    expect(studioLinks(createStore(), ["page:library", "setting:none", "feedback"])).toEqual({
        kind: "studioLinks",
        links: [
            { target: "page:library", label: "Library" },
            { target: "feedback", label: expect.stringMatching(/feedback/i) },
        ],
    });
});

test("a topic the bundle no longer has is said to be missing and logged", async () => {
    setHelpTopicsLoaderForTests(async () => rawHelpTopics.filter(({ id }) => id !== "engines"));
    const text = await help({ topics: ["coach", "engines"] });
    expect(text).toContain("The help topics (engines) could not be loaded.");
    expect(mocks.logFailureSafely).toHaveBeenCalledTimes(1);
    expect(mocks.logFailureSafely).toHaveBeenCalledWith(
        expect.stringContaining("engines"),
        expect.objectContaining({ operation: "coach-help-topics-load" }),
        expect.anything(),
    );
});

test("an answer's links stay within the native bound", () => {
    const label = vi.spyOn(i18n, "t").mockReturnValue("x".repeat(MAX_TOOL_ANSWER_BYTES / 2));
    const outcome = studioLinks(createStore(), ["page:library", "page:engines", "page:accounts"]);
    label.mockRestore();
    if (outcome.kind !== "studioLinks") throw new Error(outcome.kind);
    expect(outcome.links.map(({ target }) => target)).toEqual(["page:library"]);
});

test("studio_help returns the analysis-board second-window instructions with resolved labels (f-20261230-118)", async () => {
    const text = await help({ topics: ["analysis-board"] });
    expect(text).toContain("Move to second window");
    expect(text).toContain("Return to the main window");
    expect(text).toContain(
        "if its screen is not connected then, they stay in the main window for that run.",
    );
});
