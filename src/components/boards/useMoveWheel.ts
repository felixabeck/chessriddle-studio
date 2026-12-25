import { useAtomValue } from "jotai";
import { useState, type WheelEvent } from "react";
import { enableBoardScrollAtom } from "@/state/atoms";
import { WHEEL_PAUSE_MS, wheelPixels } from "@/components/boards/wheelMovement";

/**
 * An event this large is a whole notch of a mouse wheel and takes a step by itself. Measured in
 * WebKitGTK, where a notch grows with the window: 62 px at a height of 500 px, 125 px at 1400 px.
 */
const NOTCH_PIXELS = 50;
/** The distance of one step for smaller events: a touchpad's, or a finely divided wheel's. */
const STEP_PIXELS = 100;

/**
 * Decides when a wheel steps through moves: at once when a movement starts, then with every event
 * of `NOTCH_PIXELS` or more, and once per `STEP_PIXELS` of smaller ones. So the notches of a mouse
 * wheel all count, and a touchpad's stream of small events does not run through the game. A pause
 * since the last event or a change of direction starts a new movement.
 * `pixels` is `wheelPixels` of the event, `time` its time stamp.
 */
export function createMoveStepper() {
    let direction = 0;
    let gathered = 0;
    let last = Number.NEGATIVE_INFINITY;
    return (pixels: number, time: number): -1 | 0 | 1 => {
        if (pixels === 0) return 0;
        const sign = pixels > 0 ? 1 : -1;
        const starts = sign !== direction || time - last > WHEEL_PAUSE_MS;
        direction = sign;
        last = time;
        const distance = Math.abs(pixels);
        if (starts || distance >= NOTCH_PIXELS) {
            gathered = 0;
            return sign;
        }
        gathered += distance;
        if (gathered < STEP_PIXELS) return 0;
        gathered -= STEP_PIXELS;
        return sign;
    };
}

/**
 * The wheel over a board: down steps to the next move, up to the previous one, while "Scroll
 * Through Moves" is on. A sideways movement and a wheel with Ctrl or Cmd (a zoom, or a pinch on a
 * touchpad) step nothing.
 */
export function useMoveWheel({
    goToNext,
    goToPrevious,
}: {
    goToNext: () => void;
    goToPrevious: () => void;
}) {
    const enabled = useAtomValue(enableBoardScrollAtom);
    const [stepper] = useState(createMoveStepper);
    return (event: WheelEvent<HTMLElement>) => {
        if (!enabled || event.ctrlKey || event.metaKey) return;
        const pixels = wheelPixels(event, event.currentTarget.clientHeight);
        const step = stepper(pixels, event.timeStamp);
        if (step > 0) goToNext();
        else if (step < 0) goToPrevious();
    };
}
