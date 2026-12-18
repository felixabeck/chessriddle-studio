import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TrainingSettings } from "@/bindings";
import {
    type TrainingSession,
    chessRiddleTrainingSessions as sessions,
} from "@/state/chessRiddleTraining";
import { trainingSettings } from "@/state/chessRiddleTrainingSettings";
import {
    colorToSpeech,
    pieceToSpeech,
    sanToSpeech,
    type SpeechLocale,
    speechLocale,
} from "@/utils/moveSpeech";
import { announcedFrom, pieceList, visualizationType } from "@/utils/trainingVisualization";
import { prepareSpeech, speak, type SpeechFailure } from "@/utils/voice";
import { useTrainingTree } from "./useTrainingSession";

/** The website's time from one announcement to the next at normal speed; a longer one ends first. */
export const ANNOUNCEMENT_INTERVAL_MS = 2667;

export type TrainingVoice = {
    enabled: boolean;
    /** Speed in percent of the normal one. */
    speed: number;
    /** The spoken item, from 1; 0 before the first. An opening blunder's is its half-move. */
    index: number;
    count: number;
    playing: boolean;
    failed: SpeechFailure | null;
    /** The app's language has no recordings, so the voice speaks English. */
    englishFallback: boolean;
    /** The previous and next move keys step through the items, until a move is entered. */
    ownsMoveKeys: boolean;
    toggle: () => void;
    togglePlaying: () => void;
    /** Speaks one item and stays there. */
    goTo: (index: number) => void;
};

/** What a visualization puzzle gives instead of its position, one announcement per item. */
function announcements(
    { puzzle, game, opening }: TrainingSession,
    preMoves: number,
    locale: SpeechLocale,
): string[] {
    const type = visualizationType(puzzle?.kind);
    if (!puzzle || !type) return [];
    if (type === "pieceless") {
        const pieces = pieceList(puzzle.decisionFen);
        return (["white", "black"] as const).flatMap((color) => [
            colorToSpeech(color, locale),
            ...pieces[color].map((piece) => pieceToSpeech(piece, locale)),
        ]);
    }
    const steps =
        type === "preMoves"
            ? game?.slice(announcedFrom(game, preMoves) + 1)
            : game?.slice(1, (opening?.limit ?? 0) + 1);
    return (steps ?? []).map(({ san }) => sanToSpeech(san, locale));
}

/**
 * Reads a visualization puzzle aloud while it is being solved, or null for any other puzzle. The
 * switch and the speed are the account's; nothing is spoken until the user asks for it.
 */
export function useTrainingVoice(
    id: string,
    state: TrainingSession,
    values: TrainingSettings,
): TrainingVoice | null {
    const { i18n } = useTranslation();
    const recorded = speechLocale(i18n.resolvedLanguage || i18n.language);
    const locale = recorded ?? "en";
    const items = announcements(state, values.preMoves, locale);
    const tree = useTrainingTree(state.treeStore);
    const hasLine = (tree?.root.children.length ?? 0) > 0;
    const { opening, puzzle } = state;
    const available = state.phase === "solving" && items.length > 0;
    const enabled = available && values.voiceOutput;
    // Other announcements start from the beginning: another puzzle, number of moves or language.
    const key = JSON.stringify([puzzle?.id, locale, items]);
    const [cursor, setCursor] = useState({ key, index: 0 });
    const [playing, setPlaying] = useState(false);
    const [failed, setFailed] = useState<SpeechFailure | null>(null);
    const index = opening?.selected ?? (cursor.key === key ? cursor.index : 0);
    // What the running announcement reads when it ends: the speed and place may have changed.
    const latest = useRef({ index, speed: values.voiceSpeed });
    useEffect(() => {
        latest.current = { index, speed: values.voiceSpeed };
    });
    const running = useRef<{ stop: () => void } | null>(null);
    const silence = () => {
        running.current?.stop();
        running.current = null;
    };
    const stop = () => {
        silence();
        setPlaying(false);
    };
    // A new puzzle, an answer, the switch and leaving the tab end the reading.
    useEffect(
        () => () => {
            running.current?.stop();
            running.current = null;
            setPlaying(false);
            setFailed(null);
        },
        [key, enabled],
    );
    // So does the first entered move: the reading would move an opening on under the line.
    useEffect(() => {
        if (!hasLine) return;
        running.current?.stop();
        running.current = null;
        setPlaying(false);
    }, [hasLine]);

    const announce = (target: number, goOn: boolean) => {
        // A move key at either end of the list.
        if (target < 0 || target > items.length) return;
        silence();
        if (opening) sessions.browseOpening(id, target);
        else setCursor({ key, index: target });
        setPlaying(goOn);
        setFailed(null);
        if (target === 0) return;
        const started = Date.now();
        const rate = latest.current.speed / 100;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const silenceSpeech = speak(
            { text: items[target - 1], locale, rate },
            {
                onEnd: () => {
                    if (!goOn) return;
                    // The user may have moved on in an opening meanwhile, even to its end.
                    const goOnOrEnd = () => {
                        const { index } = latest.current;
                        if (index < items.length) announce(index + 1, true);
                        else setPlaying(false);
                    };
                    if (target >= items.length) setPlaying(false);
                    else {
                        const due = started + ANNOUNCEMENT_INTERVAL_MS / rate;
                        timer = setTimeout(goOnOrEnd, Math.max(0, due - Date.now()));
                    }
                },
                onError: (failure) => {
                    setPlaying(false);
                    setFailed(failure);
                },
            },
        );
        running.current = {
            stop: () => {
                clearTimeout(timer);
                silenceSpeech();
            },
        };
        if (target < items.length) prepareSpeech(items[target], locale);
    };

    if (!available) return null;
    return {
        enabled,
        speed: values.voiceSpeed,
        index,
        count: items.length,
        playing,
        failed,
        englishFallback: recorded === null,
        ownsMoveKeys: enabled && !hasLine,
        toggle: () => trainingSettings.change({ voiceOutput: !values.voiceOutput }),
        togglePlaying: () => {
            if (playing) stop();
            else announce(index >= items.length ? 1 : index + 1, true);
        },
        goTo: (target) => announce(target, false),
    };
}
