import type { PersonalToolCall, PersonalToolOutcome } from "@/bindings";
import { buildAssistantTargets } from "@/components/assistant/targets";
import { loadHelpTopics, TARGET_REF_PATTERN } from "@/components/assistant/topics";
import {
    describeSettings,
    settingCategoryTitle,
    type SettingsBuildFacts,
    settingsBuildFacts,
} from "@/components/settings/settingsDescription";
import i18n from "@/i18n";
import { logFailureSafely, safeFailureContext } from "@/platform/errors";
import type { Atoms } from "@/state/aiTurnController";
import { enginesAtom, referenceDbAtom } from "@/state/atoms";
import { coachEnabledAtom } from "@/state/coachAvailability";
import {
    bytes,
    clean,
    fittingLinks,
    MAX_HELP_ANSWER_BYTES,
} from "@/utils/coach/personalToolAnswer";
import { studioMark } from "@/utils/coach/studioMarks";

/** Engines the help names at most, and how much of a name: they must leave room for a topic. */
const MAX_NAMED_ENGINES = 20;
const MAX_ENGINE_NAME_CHARS = 60;
/** Room for the line that names what did not fit. */
const LEFT_OUT_BYTES = 512;

const translate = (key: string) => i18n.t(key);

const buildFacts = (atoms: Atoms) => settingsBuildFacts(atoms.get(coachEnabledAtom));

/** What the Coach needs to know of this installation to explain Studio. */
function setupFacts(atoms: Atoms, build: string): string {
    const engines = atoms.get(enginesAtom);
    const names = engines
        ?.map((engine) => Array.from(clean(engine.name)).slice(0, MAX_ENGINE_NAME_CHARS).join(""))
        .filter(Boolean)
        .slice(0, MAX_NAMED_ENGINES);
    return [
        `${build}.`,
        `Installed engines: ${names ? names.join(", ") || "none" : "not known"}`,
        `Reference database chosen: ${atoms.get(referenceDbAtom) === null ? "no" : "yes"}`,
        `Interface language: ${i18n.language}. The names of buttons, menus and settings below are written as the player sees them; keep them as they are.`,
    ].join("\n");
}

type HelpPart = { name: string; text: string };

const notLoaded = (ids: readonly string[]): HelpPart => ({
    name: "topics",
    text: `The help topics (${ids.join(", ")}) could not be loaded. Say so, and do not describe them from memory.`,
});

/** Logs once per answer which topics the Coach could not read, and why. */
function logTopicsMissing(ids: readonly string[], cause: unknown) {
    const primaryFailure = safeFailureContext(cause);
    void logFailureSafely(
        `Help topics for the Coach (${ids.join(", ")}) failed to load: ${primaryFailure.message}`,
        { operation: "coach-help-topics-load", primaryFailure },
        "coach-help-topics-load",
    );
}

async function topicParts(ids: readonly string[]): Promise<HelpPart[]> {
    try {
        const topics = await loadHelpTopics(translate);
        const missing = ids.filter((id) => !topics.some((topic) => topic.id === id));
        if (missing.length > 0) logTopicsMissing(missing, new Error("not among the topics"));
        return ids.map((id) => {
            const topic = topics.find((candidate) => candidate.id === id);
            if (!topic) return notLoaded([id]);
            const body = topic.body.replace(TARGET_REF_PATTERN, (_mark, target: string) =>
                studioMark(target),
            );
            return { name: `topic ${id}`, text: `# ${topic.title}\n\n${body}` };
        });
    } catch (cause) {
        logTopicsMissing(ids, cause);
        return [notLoaded(ids)];
    }
}

function settingsParts(facts: SettingsBuildFacts): HelpPart[] {
    const settings = describeSettings(translate, facts)
        .filter((setting) => setting.shown)
        .map((setting) => {
            const category = settingCategoryTitle(translate, setting.category);
            const description = setting.description ? `: ${setting.description}` : "";
            return `- ${studioMark(`setting:${setting.id}`)} ${category} → ${setting.title}${description}`;
        });
    const places = [...buildAssistantTargets(translate, facts).values()]
        .filter((entry) => !entry.id.startsWith("setting:"))
        .map((entry) => `- ${studioMark(entry.id)} ${entry.label}`);
    return [
        { name: "the pages", text: `# Pages\n\n${places.join("\n")}` },
        { name: "the settings", text: `# Settings\n\n${settings.join("\n")}` },
    ];
}

/**
 * Studio's help for the Coach (`studio_help`): what is installed, the asked topics in English with
 * the interface's own labels, and on request every setting and page with its link mark. Whole
 * parts within the native bound; what does not fit is named.
 */
export async function studioHelp(
    atoms: Atoms,
    request: Extract<PersonalToolCall, { kind: "studioHelp" }>,
): Promise<PersonalToolOutcome> {
    const parts = [
        ...(request.topics.length > 0 ? await topicParts(request.topics) : []),
        ...(request.settings ? settingsParts(buildFacts(atoms)) : []),
    ];
    let text = setupFacts(atoms, request.build);
    const leftOut: string[] = [];
    for (const part of parts) {
        const longer = `${text}\n\n${part.text}`;
        if (bytes(longer) > MAX_HELP_ANSWER_BYTES - LEFT_OUT_BYTES) leftOut.push(part.name);
        else text = longer;
    }
    if (leftOut.length > 0) {
        text += `\n\nLeft out, too long together: ${leftOut.join(", ")}. Ask for it alone.`;
    }
    return { kind: "studioHelp", text };
}

/** What the Studio targets of an answer are called; an unknown one is left out. */
export function studioLinks(atoms: Atoms, targets: readonly string[]): PersonalToolOutcome {
    const registry = buildAssistantTargets(translate, buildFacts(atoms));
    const links = targets.flatMap((target) => {
        const entry = registry.get(target);
        return entry ? [{ target, label: entry.label }] : [];
    });
    return { kind: "studioLinks", links: fittingLinks("Studio", links) };
}
