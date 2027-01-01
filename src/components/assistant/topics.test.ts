import { afterEach, describe, expect, test, vi } from "vitest";
import {
    visibleSettingCategories,
    type SettingsBuildFacts,
} from "@/components/settings/settingsDescription";
import { supportedLocales, type SupportedLocale } from "@/i18n";
import deDE from "@/translation/de-DE.json";
import enUS from "@/translation/en-US.json";
import { buildHelpTargets } from "./targets";
import {
    HELP_TOPIC_GROUPS,
    HELP_TOPIC_ORDER,
    extractLabelRefs,
    extractTargetRefs,
    loadHelpTopics,
    loadLocalizedTopicFiles,
    parseHelpTopic,
    setHelpTopicsLoaderForTests,
} from "./topics";
import { rawHelpTopics } from "./topics/bundle";
import { parseTopicFrontmatter } from "./topics/format";

const PLATFORMS = ["darwin", "linux", "win32"] as const;
const PAGE_TARGETS = [
    "page:new-tab",
    "page:library",
    "page:coach",
    "page:personal-coach",
    "page:coach-notebook",
    "page:coach-training",
    "page:engines",
    "page:accounts",
    "page:settings",
] as const;

const enCatalogue = enUS.translation as Record<string, string>;
const deCatalogue = deDE.translation as Record<string, string>;

const enTranslator = (key: string) => enCatalogue[key] ?? key;
const deTranslator = (key: string) => deCatalogue[key] ?? key;

const REQUIRED_TRANSLATED_LOCALES = supportedLocales.filter(
    (locale): locale is Exclude<SupportedLocale, "en-US" | "en-GB"> =>
        locale !== "en-US" && locale !== "en-GB",
);

const englishTopicSources = import.meta.glob("./topics/*.md", {
    query: "?raw",
    import: "default",
    eager: true,
}) as Record<string, string>;

const localizedTopicSources = import.meta.glob("./topics/*/*.md", {
    query: "?raw",
    import: "default",
    eager: true,
}) as Record<string, string>;

async function topicSourceHash(source: string): Promise<string> {
    const digest = await globalThis.crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(source),
    );
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"))
        .join("")
        .slice(0, 16);
}

function sortedMultiset(values: readonly string[]): string[] {
    return [...values].sort();
}

describe("help topics", () => {
    test("topics have unique kebab-case ids and non-empty fields", () => {
        expect(rawHelpTopics.length).toBeGreaterThan(0);
        const ids = new Set<string>();
        const duplicates: string[] = [];
        for (const topic of rawHelpTopics) {
            expect(topic.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
            if (ids.has(topic.id)) duplicates.push(topic.id);
            ids.add(topic.id);
            expect(topic.title.trim().length).toBeGreaterThan(0);
            expect(topic.summary.trim().length).toBeGreaterThan(0);
            expect(topic.body.trim().length).toBeGreaterThan(0);
        }
        expect(duplicates).toEqual([]);
    });

    test("parseTopicFrontmatter rejects missing delimiters and colon-less frontmatter lines", () => {
        expect(() => parseTopicFrontmatter("No frontmatter here", "broken.md")).toThrow(
            "Help topic broken.md is missing frontmatter delimiters",
        );
        expect(() =>
            parseTopicFrontmatter("---\nid: ok\ninvalid line\n---\nBody", "malformed.md"),
        ).toThrow("Invalid frontmatter line in malformed.md: invalid line");
    });

    test("every label reference names a key present in en-US.json", () => {
        const problems: string[] = [];
        for (const topic of rawHelpTopics) {
            const combined = `${topic.title}\n${topic.summary}\n${topic.body}`;
            const keys = extractLabelRefs(combined);
            for (const key of keys) {
                if (!Object.prototype.hasOwnProperty.call(enCatalogue, key)) {
                    problems.push(`${topic.id}: missing en-US key ${key}`);
                } else if (enCatalogue[key].trim().length === 0) {
                    problems.push(`${topic.id}: empty en-US key ${key}`);
                }
            }
            // No malformed label placeholders left outside valid {{label:...}} syntax.
            const stripped = combined.replace(/\{\{label:[A-Za-z0-9._-]+\}\}/g, "");
            if (stripped.includes("{{label:")) {
                problems.push(`${topic.id}: malformed label reference`);
            }
        }
        expect(problems).toEqual([]);
    });

    test("every [[target]] exists in the registry on every platform when Coach is available", () => {
        const registries = PLATFORMS.map((platform) => {
            const facts: SettingsBuildFacts = { platform, coachEnabled: true };
            return { platform, targets: buildHelpTargets(enTranslator, facts) };
        });

        const unknownTargets: string[] = [];
        for (const topic of rawHelpTopics) {
            const targets = extractTargetRefs(topic.body);
            for (const target of targets) {
                for (const { platform, targets: registry } of registries) {
                    if (!registry.has(target)) {
                        unknownTargets.push(
                            `${topic.id}: unknown target [[${target}]] on ${platform}`,
                        );
                    }
                }
            }
        }
        expect(unknownTargets).toEqual([]);
    });

    test("every page target, settings category target, and feedback target is named by at least one topic", () => {
        const referencedTargets = new Set<string>();
        for (const topic of rawHelpTopics) {
            for (const target of extractTargetRefs(topic.body)) {
                referencedTargets.add(target);
            }
        }

        const missing: string[] = [];
        for (const pageTarget of PAGE_TARGETS) {
            if (!referencedTargets.has(pageTarget)) missing.push(`page target ${pageTarget}`);
        }

        for (const category of visibleSettingCategories({ coachEnabled: true })) {
            const categoryTarget = `settings-category:${category}`;
            if (!referencedTargets.has(categoryTarget)) {
                missing.push(`settings category target ${categoryTarget}`);
            }
        }

        if (!referencedTargets.has("feedback")) missing.push("feedback target");
        expect(missing).toEqual([]);
    });

    test("resolving topics with the German catalogue yields German labels and no unresolved references", async () => {
        const resolved = await loadHelpTopics(deTranslator);
        expect(resolved.length).toBe(rawHelpTopics.length);

        const unresolved: string[] = [];
        for (const topic of resolved) {
            const combined = `${topic.title}\n${topic.summary}\n${topic.body}`;
            if (combined.includes("{{label:") || extractLabelRefs(combined).length > 0) {
                unresolved.push(topic.id);
            }
        }
        expect(unresolved).toEqual([]);

        const feedbackTopic = resolved.find((topic) => topic.id === "feedback");
        expect(feedbackTopic).toBeDefined();
        expect(feedbackTopic!.body).toContain(deCatalogue["Menu.Help.SendFeedback"]);
        expect(feedbackTopic!.body).toContain(deCatalogue["Menu.Help.OpenLogs"]);
        expect(feedbackTopic!.body).toContain(deCatalogue["Menu.Help.ClearSavedData"]);
        expect(deCatalogue["Menu.Help.OpenLogs"]).not.toBe(enCatalogue["Menu.Help.OpenLogs"]);
    });

    describe("locale loading and caching", () => {
        afterEach(() => {
            setHelpTopicsLoaderForTests(null);
        });

        test("reading order lists every shipped topic id exactly once", () => {
            expect(new Set(HELP_TOPIC_ORDER).size).toBe(HELP_TOPIC_ORDER.length);
            expect([...HELP_TOPIC_ORDER].sort()).toEqual(
                rawHelpTopics.map((topic) => topic.id).sort(),
            );
        });

        test("flattened topic groups equal HELP_TOPIC_ORDER and every topic has a unique non-empty emoji (apart from shared coach concept)", () => {
            const entries = HELP_TOPIC_GROUPS.flatMap((group) => [...group.topics]);
            expect(entries.map((entry) => entry.id)).toEqual([...HELP_TOPIC_ORDER]);

            const emojis = entries.map((entry) => entry.emoji);
            expect(emojis.every((emoji) => emoji.trim().length > 0)).toBe(true);
            const byEmoji = new Map<string, string[]>();
            for (const entry of entries) {
                byEmoji.set(entry.emoji, [...(byEmoji.get(entry.emoji) ?? []), entry.id]);
            }
            const unexpectedDuplicates = [...byEmoji]
                .filter(
                    ([emoji, ids]) =>
                        ids.length > 1 &&
                        !(
                            emoji === "💬" &&
                            ids.length === 2 &&
                            ids.includes("coach") &&
                            ids.includes("ai-connections")
                        ),
                )
                .map(([emoji, ids]) => `${emoji}: ${ids.join(", ")}`);
            expect(unexpectedDuplicates).toEqual([]);
        });

        test("en-GB and en-US resolve to the English bundle", async () => {
            const [usTopics, gbTopics] = await Promise.all([
                loadHelpTopics(enTranslator, "en-US"),
                loadHelpTopics(enTranslator, "en-GB"),
            ]);
            expect(usTopics.length).toBe(rawHelpTopics.length);
            expect(gbTopics).toEqual(usTopics);
            expect(usTopics.map((topic) => topic.id)).toEqual([...HELP_TOPIC_ORDER]);
        });

        test("rejected locale load rejects without English fallback, evicts cache, and retries", async () => {
            let calls = 0;
            const loader = vi.fn(async (locale: string) => {
                calls += 1;
                if (calls === 1) {
                    throw new Error(`load failed for ${locale}`);
                }
                return [
                    {
                        id: "settings",
                        title: `Title (${locale})`,
                        summary: "Summary",
                        body: "Body",
                    },
                ];
            });
            setHelpTopicsLoaderForTests(loader);

            await expect(loadHelpTopics(deTranslator, "de-DE")).rejects.toThrow(
                "load failed for de-DE",
            );
            expect(loader).toHaveBeenCalledTimes(1);
            expect(loader).toHaveBeenCalledWith("de-DE");

            const retried = await loadHelpTopics(deTranslator, "de-DE");
            expect(loader).toHaveBeenCalledTimes(2);
            expect(retried).toEqual([
                {
                    id: "settings",
                    title: "Title (de-DE)",
                    summary: "Summary",
                    body: "Body",
                },
            ]);
        });

        test("per-locale caches are independent", async () => {
            const loader = vi.fn(async (locale: string) => {
                if (locale === "de-DE") {
                    throw new Error("de-DE unavailable");
                }
                return [
                    {
                        id: "feedback",
                        title: `Title ${locale}`,
                        summary: "Summary",
                        body: "Body",
                    },
                ];
            });
            setHelpTopicsLoaderForTests(loader);

            const frFirst = await loadHelpTopics(enTranslator, "fr-FR");
            const frSecond = await loadHelpTopics(enTranslator, "fr-FR");
            expect(frFirst).toEqual(frSecond);
            expect(loader).toHaveBeenCalledTimes(1);

            await expect(loadHelpTopics(deTranslator, "de-DE")).rejects.toThrow(
                "de-DE unavailable",
            );
            expect(loader).toHaveBeenCalledTimes(2);

            const esTopics = await loadHelpTopics(enTranslator, "es-ES");
            expect(esTopics[0]?.title).toBe("Title es-ES");
            expect(loader).toHaveBeenCalledTimes(3);
            expect(loader.mock.calls.map(([locale]) => locale)).toEqual([
                "fr-FR",
                "de-DE",
                "es-ES",
            ]);
        });

        test("loadLocalizedTopicFiles rejects on empty or missing locale map and filters and orders matching files", async () => {
            await expect(loadLocalizedTopicFiles({}, "de-DE")).rejects.toThrow(
                "Help topics are not available for locale de-DE",
            );

            await expect(
                loadLocalizedTopicFiles(
                    {
                        "./topics/fr-FR/feedback.md": async () =>
                            "---\nid: feedback\ntitle: Retour\nsummary: Sum\n---\nBody",
                    },
                    "de-DE",
                ),
            ).rejects.toThrow("Help topics are not available for locale de-DE");

            const topics = await loadLocalizedTopicFiles(
                {
                    "./topics/de-DE/feedback.md": async () =>
                        "---\nid: feedback\ntitle: Feedback DE\nsummary: Sum DE\n---\nBody DE",
                    "./topics/de-DE/tabs-and-new-tab.md": async () =>
                        "---\nid: tabs-and-new-tab\ntitle: Tabs DE\nsummary: Sum Tabs\n---\nBody Tabs",
                    "./topics/fr-FR/settings.md": async () => {
                        throw new Error("other locale should not be loaded");
                    },
                },
                "de-DE",
            );

            expect(topics.map((topic) => topic.id)).toEqual(["tabs-and-new-tab", "feedback"]);
            expect(topics.map((topic) => topic.title)).toEqual(["Tabs DE", "Feedback DE"]);
        });

        test("real un-stubbed loader returns German topic bodies and German labels for de-DE", async () => {
            setHelpTopicsLoaderForTests(null);
            const deTopics = await loadHelpTopics(deTranslator, "de-DE");
            const enTopics = await loadHelpTopics(enTranslator, "en-US");

            expect(deTopics.length).toBe(rawHelpTopics.length);
            expect(deTopics.map((topic) => topic.id)).toEqual([...HELP_TOPIC_ORDER]);

            for (const deTopic of deTopics) {
                const enTopic = enTopics.find((candidate) => candidate.id === deTopic.id);
                expect(enTopic).toBeDefined();
                expect(deTopic.title).not.toBe(enTopic!.title);
                expect(deTopic.summary).not.toBe(enTopic!.summary);
                expect(deTopic.body).not.toBe(enTopic!.body);
                expect(deTopic.body).not.toContain("{{label:");
                expect(
                    extractLabelRefs(`${deTopic.title}\n${deTopic.summary}\n${deTopic.body}`),
                ).toEqual([]);
            }

            const feedbackTopic = deTopics.find((topic) => topic.id === "feedback");
            expect(feedbackTopic).toBeDefined();
            expect(feedbackTopic!.title).toBe(
                "Feedback, Protokolle, gespeicherte Daten löschen und Updates",
            );
            expect(feedbackTopic!.body).toContain("Fehler zu melden");
            expect(feedbackTopic!.body).toContain(deCatalogue["Menu.Help.SendFeedback"]);
            expect(feedbackTopic!.body).toContain(deCatalogue["Menu.Help.OpenLogs"]);
            expect(feedbackTopic!.body).toContain(deCatalogue["Menu.Help.ClearSavedData"]);
            expect(feedbackTopic!.body).not.toContain("report a bug");

            const aiTopic = deTopics.find((topic) => topic.id === "ai-connections");
            expect(aiTopic).toBeDefined();
            expect(aiTopic!.body).toContain("KI-Verbindungen versorgen den Coach");
            expect(aiTopic!.body).toContain(deCatalogue["Settings.AI"]);
            expect(aiTopic!.body).toContain(deCatalogue["SideBar.Engines"]);
        });

        test("real un-stubbed loader loads every required locale in HELP_TOPIC_ORDER with non-empty translated content", async () => {
            setHelpTopicsLoaderForTests(null);
            const enTopics = await loadHelpTopics(enTranslator, "en-US");
            const enById = new Map(enTopics.map((topic) => [topic.id, topic]));

            for (const locale of REQUIRED_TRANSLATED_LOCALES) {
                const topics = await loadHelpTopics(enTranslator, locale);
                expect(topics.map((topic) => topic.id)).toEqual([...HELP_TOPIC_ORDER]);
                for (const topic of topics) {
                    const enTopic = enById.get(topic.id);
                    expect(enTopic).toBeDefined();
                    expect(topic.summary.trim().length).toBeGreaterThan(0);
                    expect(topic.body.trim().length).toBeGreaterThan(0);
                    expect({ locale, id: topic.id, body: topic.body }).not.toEqual({
                        locale,
                        id: topic.id,
                        body: enTopic!.body,
                    });
                    expect({ locale, id: topic.id, title: topic.title }).not.toEqual({
                        locale,
                        id: topic.id,
                        title: enTopic!.title,
                    });
                    expect({ locale, id: topic.id, summary: topic.summary }).not.toEqual({
                        locale,
                        id: topic.id,
                        summary: enTopic!.summary,
                    });
                }
            }
        });
    });

    test("the Guide says how the Coach reads ratings and materials and repeats the notice list", () => {
        const aiConnections = englishTopicSources["./topics/ai-connections.md"];
        // Step 21: the Coach's memory lives on the Profile section, not in a Notebook tab.
        expect(aiConnections).toContain(
            "The Coach keeps its memory of you in [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}})",
        );
        expect(aiConnections).toContain("{{label:Coach.Notebook.Badge.ChangedByCoach}}");
        expect(aiConnections).toContain("it creates training materials from text you send it");
        expect(aiConnections).toContain(
            "the Coach saves training plans itself. When it is off, it only proposes them",
        );
        expect(aiConnections).not.toContain("Coach.Notebook.Tab.CoachNotes");
        expect(aiConnections).toContain(
            "For your rating it uses the newest rated game of each site and time control among the reviewed games it reads, each with the date of that game, so an old rating shows as old.",
        );
        expect(aiConnections).toContain(
            "Of each training material it knows the title, kind, area, note, source, series, status and the time you logged with it, never its location",
        );
        // One Coach: notice at first question, ShowNotice on the intro card, removal stops it.
        expect(aiConnections).toContain(
            "The first question you send with an AI connection opens the Coach notice; click {{label:PersonalCoach.Notice.Accept}} to send the question (nothing is sent before).",
        );
        expect(aiConnections).toContain(
            "You can also open the notice beforehand with {{label:PersonalCoach.ShowNotice}} on the introduction card at [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}})",
        );
        expect(aiConnections).toContain(
            "To stop the Coach for a connection, remove the connection under [[settings-category:coach]] ({{label:Settings.AI}}).",
        );
        expect(aiConnections).toContain(
            "When a new notice text changes what is sent, the Coach asks once more before your next question; the introduction card and the Coach panel say so.",
        );
        // Step 10, U7: the start card, skippable questions, the plan offer and the way back.
        expect(aiConnections).toContain(
            "a card offers to let the Coach get to know you: {{label:PersonalCoach.Setup.Start}} begins a few short questions about your goal, your time and how you train, any of which you can skip, and the Coach can then suggest a training plan. {{label:PersonalCoach.Setup.NotNow}} puts the card away, and {{label:PersonalCoach.Setup.Button}} starts the questions later.",
        );
    });

    test("the Guide names every write switch and the one place besides the provider that gets data (f-20261230-113)", () => {
        const switches = Object.keys(enCatalogue).filter(
            (key) => /^Coach\.WriteAccess\.\w+$/.test(key) && `${key}Hint` in enCatalogue,
        );
        expect(switches).toHaveLength(3);
        // The one line of the page that names the switch for games and repertoires.
        const byHandLine = (source: string) =>
            source
                .split("\n")
                .find((line) => line.includes("{{label:Coach.WriteAccess.GameComments}}")) ?? "";
        for (const locale of ["en-US", ...REQUIRED_TRANSLATED_LOCALES]) {
            const line = byHandLine(
                locale === "en-US"
                    ? englishTopicSources["./topics/ai-connections.md"]
                    : localizedTopicSources[`./topics/${locale}/ai-connections.md`],
            );
            expect({ locale, labels: extractLabelRefs(line) }).toEqual({
                locale,
                labels: expect.arrayContaining(["Coach.WriteAccess.Title", ...switches]),
            });
            expect(`${locale}: ${line}`).toContain("ChessDB");
        }

        const english = englishTopicSources["./topics/ai-connections.md"];
        const byHand = byHandLine(english);
        for (const sentence of [
            "your request is enough: principles in focus, archived entries, kinds of mistake, deleting notebook entries, opening a game, a page or a trainer, starting a practice session, and changing the settings of Studio that the list at the end of this page names.",
            "While {{label:Coach.WriteAccess.GameComments}} is on, the Coach writes comments, variations and move symbols into your stored games and repertoires when you ask",
            "It deletes game notes only while {{label:Coach.WriteAccess.GameNotes}} is on, and changes or deletes training materials only while {{label:Coach.WriteAccess.Training}} is on.",
            "it sends data out of Studio in one case only: when you ask it to check your repertoire, Studio sends positions from it to ChessDB, and nothing is sent before you accept a notice.",
        ]) {
            expect(byHand).toContain(sentence);
        }
        expect(english).not.toContain("sends anything out of Studio");
        // One Coach (d-20261215-05), and its notice before the first question told once.
        expect(english).not.toMatch(/personal Coach/i);
        expect(english.match(/first question/gi)).toHaveLength(1);
    });

    test("the Guide lists every item of the Coach's notice in every language, by the notice's own texts", () => {
        const noticeKeys = Object.keys(enCatalogue).filter((key) =>
            /^PersonalCoach\.Notice\.\w+\.\w+$/.test(key),
        );
        // Every section has its heading and at least one item.
        expect(noticeKeys.filter((key) => key.endsWith(".Title"))).toHaveLength(4);
        expect(noticeKeys.length).toBeGreaterThan(8);
        for (const locale of ["en-US", ...REQUIRED_TRANSLATED_LOCALES]) {
            const source =
                locale === "en-US"
                    ? englishTopicSources["./topics/ai-connections.md"]
                    : localizedTopicSources[`./topics/${locale}/ai-connections.md`];
            const refs = extractLabelRefs(source).filter((key) => noticeKeys.includes(key));
            expect({ locale, refs: sortedMultiset(refs) }).toEqual({
                locale,
                refs: sortedMultiset(noticeKeys),
            });
        }
    });

    test("the Guide names the context length a local model needs in every language", () => {
        for (const locale of ["en-US", ...REQUIRED_TRANSLATED_LOCALES]) {
            const source =
                locale === "en-US"
                    ? englishTopicSources["./topics/ai-connections.md"]
                    : localizedTopicSources[`./topics/${locale}/ai-connections.md`];
            const line = source
                .split("\n")
                .find((text) => text.startsWith("- {{label:Settings.Coach.Connections.Add}}"));
            expect(`${locale}: ${line}`).toMatch(/64[,.\s]?000/u);
        }
    });

    test("the Guide says in every language that Continue with ChatGPT needs Plus or Pro", () => {
        const chatGptLine = (source: string) =>
            source
                .split("\n")
                .find((line) => line.startsWith("- {{label:Settings.Coach.SignIn.ChatGpt}}"));
        expect(chatGptLine(englishTopicSources["./topics/ai-connections.md"])).toContain(
            "It needs a ChatGPT Plus or Pro plan: ChatGPT does not let other apps use a free account.",
        );
        for (const locale of REQUIRED_TRANSLATED_LOCALES) {
            const line = chatGptLine(localizedTopicSources[`./topics/${locale}/ai-connections.md`]);
            expect(`${locale}: ${line}`).toMatch(/: - .*\bPlus\b.*\bPro\b/u);
        }
    });

    test("the Guide names every way to start a game from a scoresheet photo", () => {
        const importGame = englishTopicSources["./topics/import-game.md"];
        for (const label of [
            "Import.PhotoGame",
            "Databases.NewGame",
            "Menu.File.GameFromPhoto",
            "Settings.Keybinds.Actions.PHOTO_GAME",
        ]) {
            expect(importGame).toContain(`{{label:${label}}}`);
        }
        expect(englishTopicSources["./topics/keyboard-shortcuts.md"]).toContain(
            "{{label:Settings.Keybinds.Actions.PHOTO_GAME}} (`Ctrl/Cmd+Shift+P`",
        );
    });

    test("the Guide says how to complete a photo game's players from the FIDE list", () => {
        const importGame = englishTopicSources["./topics/import-game.md"];
        for (const label of [
            "Scoresheet.Players",
            "Scoresheet.Players.FindInFide",
            "Databases.FIDE.UseForGame",
        ]) {
            expect(importGame).toContain(`{{label:${label}}}`);
        }
        expect(importGame).toContain("An Elo already in the game is kept.");
    });

    test("the Guide says how a repertoire's chapters and its tree relate and where its limits are", () => {
        // A repertoire is its chapters, seen as one tree or as a list (d-20261212-05).
        const topic = englishTopicSources["./topics/repertoires.md"];
        for (const label of [
            "Repertoire.Combine.Action",
            "Repertoire.AddLines.Action",
            "Notation.Focus.ShowLinesFromHere",
            "Notation.Name.NamePosition",
            "Board.Practice.Build.TrainPart",
        ]) {
            expect(topic).toContain(`{{label:${label}}}`);
        }
        for (const sentence of [
            "An edit in the tree is saved into the chapters: a new move goes into the last chapter that holds the position before it, a removed move leaves every chapter that held it, and a changed comment or mark is written into every chapter that holds the move.",
            "Chapters the edit does not touch, and chapters outside the tree, stay exactly as they were.",
            "Combining creates a new file. Your original files are not changed, moved or deleted. Nothing keeps them in step: an edit in the new repertoire does not reach the files, and an edit in a file does not reach the new repertoire.",
            "The first chapter taken from each file starts a section named after that file. Nothing is named and no comment is moved.",
            "A file that was kept as one tree in an earlier version is a repertoire with one chapter: it opens as the tree and takes new chapters like any other.",
            "While the old files exist too, practice and opponent preparation count those positions twice, until you remove the old files yourself.",
            "The website accepts at most 20,000 moves per game, 40 nested variations and 5 MB per file, and it shows no position names and no folding.",
            "The Coach reads at most about 8 KB of the repertoire below the position you ask about. Near the start of a large tree that is only a part, and the Coach is told so.",
            "An open tree is kept in the app's session storage as well. A tree close to 100,000 moves can exceed that storage; the app then warns, and the file itself stays saved.",
            "When more than 400 moves are in view, a named position opens folded",
            // The Library root combines too (f-20261202-01).
            "(or select nothing, for the files in the Library itself)",
            // Several replies of your own are normal (Felix, 2026-12-02).
            "A repertoire often holds more than one reply of yours in a position",
            "in practice every reply of yours that the repertoire holds in a position counts as correct",
            // A move marked as a mistake is the one way to keep a line you do not play.
            "mark it as a mistake (?, ?? or ?!): practice then counts it as wrong and never asks for it.",
        ]) {
            expect(topic).toContain(sentence);
        }
    });

    test("the Guide says what drag and drop does with PGN files and games", () => {
        expect(englishTopicSources["./topics/library-and-files.md"]).toContain(
            "Drag a PGN file or a single game onto a database to copy it. Drop PGN files from your file manager onto a database to import them, or anywhere else to open them as board tabs.",
        );
    });

    test("the Guide says that a searchable file stays the original", () => {
        const topic = englishTopicSources["./topics/library-and-files.md"];
        expect(topic).toContain("{{label:Collections.SearchGames}} shows the same games");
        expect(topic).toContain("The PGN file stays the original");
    });

    test("the Guide explains version history for PGN files, standalone databases, and deleted files in every language (f-20261230-71)", () => {
        const englishLib = englishTopicSources["./topics/library-and-files.md"];
        const parsedEnglishLib = parseHelpTopic(englishLib, "./topics/library-and-files.md");
        expect(parsedEnglishLib.summary).toContain("restore earlier versions");

        for (const sentence of [
            "Before the first change in each hour it saves the file as it was, and it keeps the newest 30 versions.",
            "{{label:VersionHistory.Restore}} puts a version back, for a repertoire with its practice progress, and saves the current state first.",
            "{{label:VersionHistory.RestoreAsCopy}} makes a separate file without practice progress.",
            "For a standalone database (not one linked to a PGN file, whose history stays with the PGN file), turn on {{label:VersionHistory.DatabaseSwitch}} in its {{label:VersionHistory.Open}}; Studio then keeps the newest 5.",
            "Once a file is deleted permanently, its versions appear under [[setting:version-history]], where restoring a deleted repertoire brings back its practice progress if it is still stored.",
        ]) {
            expect(englishLib).toContain(sentence);
        }

        const englishSettings = englishTopicSources["./topics/settings.md"];
        expect(englishSettings).toContain(
            "Under [[setting:version-history]], you can see how much space saved versions take, restore or delete versions of files that no longer exist, or delete all versions.",
        );

        const requiredVersionHistoryLabels = [
            "VersionHistory.Open",
            "VersionHistory.Restore",
            "VersionHistory.RestoreAsCopy",
            "VersionHistory.DatabaseSwitch",
        ];

        for (const locale of ["en-US", ...REQUIRED_TRANSLATED_LOCALES]) {
            const libSource =
                locale === "en-US"
                    ? englishLib
                    : localizedTopicSources[`./topics/${locale}/library-and-files.md`];
            const vhParagraph = libSource
                .split("\n\n")
                .find((paragraph) => paragraph.includes("{{label:VersionHistory.Open}}"));
            expect({ locale, hasParagraph: vhParagraph !== undefined }).toEqual({
                locale,
                hasParagraph: true,
            });
            const paragraph = vhParagraph ?? "";
            const labels = extractLabelRefs(paragraph);
            expect({ locale, labels }).toEqual({
                locale,
                labels: expect.arrayContaining(requiredVersionHistoryLabels),
            });
            expect(`${locale}: ${paragraph}`).toContain("[[setting:version-history]]");
            expect(`${locale}: ${paragraph}`).toMatch(/\b30\b/);
            expect(`${locale}: ${paragraph}`).toMatch(/\b5\b/);

            const settingsSource =
                locale === "en-US"
                    ? englishSettings
                    : localizedTopicSources[`./topics/${locale}/settings.md`];
            expect(`${locale}: ${settingsSource}`).toContain("[[setting:version-history]]");
        }
    });

    test("the Guide says how database folders work and where downloads go", () => {
        // The translations carry the same labels (checked below), so they say it too.
        const topic = englishTopicSources["./topics/library-and-files.md"];
        for (const label of [
            "Library.NewFolder.InDatabases",
            "Library.Folders.OnlineGames",
            "Library.Folders.Opponents",
        ]) {
            expect(topic).toContain(`{{label:${label}}}`);
        }
        expect(topic).toContain("Folders are real folders in your Databases folder.");
    });

    test("the Guide never calls a reopened or imported game's marks the player's (d-20261221-08)", () => {
        // The translations carry the same labels and source hash (checked below).
        const topic = englishTopicSources["./topics/game-report.md"];
        expect(topic).toContain(
            "the row says {{label:Board.Analysis.Report.JudgementGame}} instead.",
        );
        expect(topic).toContain("Studio shows the marks as the game's, not as yours.");
        expect(topic).not.toContain("every mark in the game counts as yours");
    });

    test("the Guide says the plan template splits equally and the Coach fits the plan to the player", () => {
        // The translations carry the same labels and source hash (checked below).
        const topic = englishTopicSources["./topics/coach-training.md"];
        expect(topic).toContain("The template splits the hours equally across four areas:");
        expect(topic).toContain("roughly how strong you are, unless it already knows");
    });

    test("the Guide says when new account games are fetched and where they are kept", () => {
        // The translations carry the same source hash (checked below).
        const topic = englishTopicSources["./topics/online-accounts.md"];
        expect(topic).toContain(
            "when it starts, when you come back to its window and every half hour while it is open",
        );
        expect(topic).toContain(
            "in the {{label:Library.Folders.OnlineGames}} folder of [[page:library]]",
        );
    });

    test("no text sends a player to a File menu, which only the macOS menu bar has (f-20261230-57)", () => {
        const topics = { ...englishTopicSources, ...localizedTopicSources };
        const wrongLines = Object.entries(topics).flatMap(([path, source]) =>
            source
                .split("\n")
                .filter(
                    (line) =>
                        line.includes("{{label:Menu.File}}") &&
                        (!line.includes("macOS") || /\{\{label:Menu\.File\}\}\s*(->|→)/.test(line)),
                )
                .map((line) => `${path}: ${line}`),
        );
        expect(wrongLines).toEqual([]);

        const catalogues = Object.entries(
            import.meta.glob<{ translation: Record<string, string> }>("@/translation/*.json", {
                eager: true,
                import: "default",
            }),
        );
        expect(catalogues).toHaveLength(supportedLocales.length);
        const wrong = catalogues.filter(([, { translation }]) => {
            const message = translation["Common.QuitListenerFailed"].toLowerCase();
            const namesBoth = ["Menu.File.Exit", "Menu.Application.Menu"].every((key) =>
                message.includes(translation[key].toLowerCase()),
            );
            return !namesBoth || /→|->/.test(message);
        });
        expect(wrong.map(([path]) => path)).toEqual([]);
    });

    describe("localized topic translations", () => {
        test("every required non-English locale translates every English topic with matching refs and source hash", async () => {
            expect(REQUIRED_TRANSLATED_LOCALES.length).toBe(supportedLocales.length - 2);
            const requiredLocaleSet = new Set<string>(REQUIRED_TRANSLATED_LOCALES);
            const englishEntries = await Promise.all(
                Object.entries(englishTopicSources).map(async ([filePath, raw]) => {
                    const filename = filePath.replace("./topics/", "");
                    const parsed = parseHelpTopic(raw, filePath);
                    const combined = `${parsed.title}\n${parsed.summary}\n${parsed.body}`;
                    return {
                        filename,
                        parsed,
                        sourceHash: await topicSourceHash(raw),
                        labels: sortedMultiset(extractLabelRefs(combined)),
                        targets: sortedMultiset(extractTargetRefs(combined)),
                    };
                }),
            );
            const englishByFilename = new Map(
                englishEntries.map((entry) => [entry.filename, entry]),
            );
            const problems: string[] = [];

            for (const locale of REQUIRED_TRANSLATED_LOCALES) {
                for (const english of englishEntries) {
                    const translatedPath = `./topics/${locale}/${english.filename}`;
                    const translatedRaw = localizedTopicSources[translatedPath];
                    if (translatedRaw === undefined) {
                        problems.push(`${translatedPath}: missing translation file`);
                        continue;
                    }
                    const parsed = parseHelpTopic(translatedRaw, translatedPath);
                    if (parsed.id !== english.parsed.id) {
                        problems.push(
                            `${translatedPath}: id ${parsed.id} does not match ${english.parsed.id}`,
                        );
                    }
                    const sourceHash = parseTopicFrontmatter(
                        translatedRaw,
                        translatedPath,
                    ).fields.get("source");
                    if (sourceHash !== english.sourceHash) {
                        problems.push(
                            `${translatedPath}: source hash ${sourceHash ?? "<missing>"} does not match ${english.sourceHash}`,
                        );
                    }
                    const combined = `${parsed.title}\n${parsed.summary}\n${parsed.body}`;
                    const labels = sortedMultiset(extractLabelRefs(combined));
                    const targets = sortedMultiset(extractTargetRefs(combined));
                    if (JSON.stringify(labels) !== JSON.stringify(english.labels)) {
                        problems.push(`${translatedPath}: label reference multiset mismatch`);
                    }
                    if (JSON.stringify(targets) !== JSON.stringify(english.targets)) {
                        problems.push(`${translatedPath}: target reference multiset mismatch`);
                    }
                }
            }

            for (const filePath of Object.keys(localizedTopicSources)) {
                const match = /^\.\/topics\/([^/]+)\/([^/]+\.md)$/.exec(filePath);
                if (!match) {
                    problems.push(`${filePath}: unexpected localized topic path`);
                    continue;
                }
                const [, locale, filename] = match;
                if (!requiredLocaleSet.has(locale)) {
                    problems.push(`${filePath}: unexpected translation locale ${locale}`);
                }
                if (!englishByFilename.has(filename)) {
                    problems.push(`${filePath}: translation exists without an English original`);
                }
            }

            expect(problems).toEqual([]);
        });

        test("keeps Library naming consistent in zh-TW, zh-CN and tr-TR Guide topics", () => {
            const problems: string[] = [];
            // f-20261230-96: each number is how many times that zh-TW topic names Studio's Library as 棋庫.
            // The minimum catches a reverted 棋庫; a 資料庫 newly used for the Library would not lower it.
            const zhTwCounts: Record<string, number> = {
                "analysis-board.md": 2,
                "coach.md": 1,
                "databases.md": 1,
                "library-and-files.md": 2,
                "repertoires.md": 4,
                "tabs-and-new-tab.md": 1,
            };
            for (const [filename, expected] of Object.entries(zhTwCounts)) {
                const raw = localizedTopicSources[`./topics/zh-TW/${filename}`];
                const count = raw.match(/棋庫/g)?.length ?? 0;
                if (count < expected) {
                    problems.push(`zh-TW/${filename}: expected >= ${expected} 棋庫, got ${count}`);
                }
            }
            expect(
                parseHelpTopic(
                    localizedTopicSources["./topics/zh-TW/library-and-files.md"],
                    "zh-TW/library-and-files.md",
                ).title,
            ).toContain("棋庫");
            expect(localizedTopicSources["./topics/zh-TW/chessriddle-account.md"]).toContain(
                "棋譜庫",
            );
            expect(localizedTopicSources["./topics/zh-TW/library-and-files.md"]).toContain(
                "棋譜庫",
            );

            expect(localizedTopicSources["./topics/zh-CN/chessriddle-account.md"]).toContain(
                "棋谱库",
            );
            expect(localizedTopicSources["./topics/zh-CN/library-and-files.md"]).toContain(
                "棋谱库",
            );
            for (const [path, raw] of Object.entries(localizedTopicSources)) {
                if (path.startsWith("./topics/zh-CN/") && raw.includes("棋库")) {
                    problems.push(`${path}: contains 棋库`);
                }
                if (path.startsWith("./topics/tr-TR/") && /kitaplı[kğ]/i.test(raw)) {
                    problems.push(`${path}: contains Kitaplık`);
                }
            }
            expect(problems).toEqual([]);
        });

        test("fr-FR Guide topics address the player with 'vous' and es-ES/pt-PT Coach topic titles use 'Coach'", () => {
            const frTopics = Object.entries(localizedTopicSources).filter(([path]) =>
                path.startsWith("./topics/fr-FR/"),
            );
            expect(frTopics.length).toBeGreaterThan(0);

            const informalPronoun =
                /(?<![\p{L}\p{N}_])(?:tu|ton|ta|tes|toi|te|tien|tienne|tiens|tiennes)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])t['’][aeiouyàâäéèêëîïôöùûüh]/iu;
            const imperative2sg =
                /(?:^|[.!?\n:,]\s+|\b(?:puis|ou)\s+)(?:clique|choisis|corrige|réessaie|colle)(?![\p{L}\p{N}_])/imu;

            const problems: string[] = [];
            for (const [path, raw] of frTopics) {
                if (informalPronoun.test(raw)) {
                    problems.push(`${path}: informal pronoun`);
                }
                if (imperative2sg.test(raw)) {
                    problems.push(`${path}: 2sg imperative`);
                }
            }
            expect(problems).toEqual([]);

            // Explicit assertions on converted French Guide topics.
            const analysisBoard = localizedTopicSources["./topics/fr-FR/analysis-board.md"];
            expect(analysisBoard).toContain("cliquez sur une partie");
            expect(analysisBoard).not.toContain("clique sur une partie");

            const importGame = localizedTopicSources["./topics/fr-FR/import-game.md"];
            expect(importGame).toContain("cliquez sur {{label:Scoresheet.Players.FindInFide}}");
            expect(importGame).toContain("Corrigez le nom");
            expect(importGame).toContain("puis cliquez sur {{label:Databases.FIDE.UseForGame}}");

            const coachNotebook = localizedTopicSources["./topics/fr-FR/coach-notebook.md"];
            expect(coachNotebook).toContain("collez le texte");
            expect(coachNotebook).toContain("activez ou désactivez chaque note et modifiez-la");
            expect(coachNotebook).not.toContain("colle le texte");
            expect(coachNotebook).not.toContain("active ou désactive chaque note");

            const libraryFiles = localizedTopicSources["./topics/fr-FR/library-and-files.md"];
            expect(libraryFiles).toContain(
                "connectez-vous avec le même compte et activez la synchronisation",
            );
            expect(libraryFiles).not.toContain("connecte-toi");

            // Spanish and Portuguese Coach Guide topic titles use "Coach:".
            const coachTitleTopics = [
                "./topics/es-ES/coach.md",
                "./topics/es-ES/coach-notebook.md",
                "./topics/es-ES/coach-training.md",
                "./topics/pt-PT/coach.md",
                "./topics/pt-PT/coach-notebook.md",
                "./topics/pt-PT/coach-training.md",
            ] as const;
            const titleProblems: string[] = [];
            for (const path of coachTitleTopics) {
                const { title } = parseHelpTopic(localizedTopicSources[path], path);
                if (!/^Coach:/.test(title)) {
                    titleProblems.push(`${path}: title does not start with Coach: (${title})`);
                }
                if (/entrenador|treinador/i.test(title)) {
                    titleProblems.push(`${path}: title still uses trainer word (${title})`);
                }
            }
            expect(titleProblems).toEqual([]);
        });

        test("the Guide explains the second window for board parts, engines and the Coach in every language (f-20261230-118)", () => {
            const englishBoard = englishTopicSources["./topics/analysis-board.md"];
            const englishEngines = englishTopicSources["./topics/engines.md"];
            const englishAi = englishTopicSources["./topics/ai-connections.md"];

            for (const snippet of [
                "To use a second screen, move parts of the analysis board into a second window and drag that window to the other screen.",
                "A panel shown as its own area, the notation and an engine shown as its own window have a {{label:Board.SecondWindow.Move}} button in their header (an engine window shows it only when it is wide enough); for an engine card in the {{label:Board.Tabs.Analysis}} tab, the entry is in the menu of its grip.",
                "The board, the tab strip and {{label:Board.Tabs.Practice}} stay in the main window.",
                "{{label:Board.SecondWindow.Return}} brings a part back to its place, and closing the second window brings all of them back.",
                "If the second window is still open when you exit Studio, it opens again at the next start with the same parts; if its screen is not connected then, they stay in the main window for that run.",
            ]) {
                expect(englishBoard).toContain(snippet);
            }

            expect(englishEngines).toContain(
                "To show an engine on another screen, choose {{label:Board.SecondWindow.Move}} in the menu of its grip or in the header of its window (widen a narrow window to see it); the topic “Analysis board, variations, comments, and arrows” explains the second window.",
            );

            // Keep "There" pointing to the board's Coach panel, not the second window.
            expect(englishAi).toContain(
                "opens the board's {{label:Board.Tabs.Coach}} panel. There it is the same Coach",
            );
            expect(englishAi).toContain(
                "When the Coach names a move of the game, click it to put the board on that move. With {{label:Board.SecondWindow.Move}} at the top of the side panel, the Coach moves to a second window and stays there while you change boards and pages.",
            );

            for (const locale of ["en-US", ...REQUIRED_TRANSLATED_LOCALES]) {
                const boardPath =
                    locale === "en-US"
                        ? "./topics/analysis-board.md"
                        : `./topics/${locale}/analysis-board.md`;
                const boardSource =
                    locale === "en-US" ? englishBoard : localizedTopicSources[boardPath];
                const boardTitle = parseHelpTopic(boardSource, boardPath).title;

                const swParagraph = boardSource
                    .split("\n\n")
                    .find((paragraph) => paragraph.includes("{{label:Board.SecondWindow.Return}}"));
                expect({ locale, hasParagraph: swParagraph !== undefined }).toEqual({
                    locale,
                    hasParagraph: true,
                });
                const labels = extractLabelRefs(swParagraph ?? "");
                expect({ locale, labels }).toEqual({
                    locale,
                    labels: expect.arrayContaining([
                        "Board.SecondWindow.Move",
                        "Board.SecondWindow.Return",
                        "Board.Tabs.Analysis",
                        "Board.Tabs.Practice",
                    ]),
                });
                expect(labels.filter((key) => key === "Board.SecondWindow.Move")).toHaveLength(2);

                const enginesSource =
                    locale === "en-US"
                        ? englishEngines
                        : localizedTopicSources[`./topics/${locale}/engines.md`];
                expect(`${locale}: ${enginesSource}`).toContain(
                    "{{label:Board.SecondWindow.Move}}",
                );
                expect(`${locale}: ${enginesSource}`).toContain(boardTitle);

                const aiSource =
                    locale === "en-US"
                        ? englishAi
                        : localizedTopicSources[`./topics/${locale}/ai-connections.md`];
                expect(`${locale}: ${aiSource}`).toContain("{{label:Board.SecondWindow.Move}}");
            }
        });
    });
});
