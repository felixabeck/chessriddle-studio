import type { ReactNode, Ref } from "react";
import { useMeasuredElementSize } from "@/hooks/useMeasuredElementSize";
import classes from "./FitRuler.module.css";

/**
 * Whether content fits on one line: `room` goes on an element whose width does not depend on the
 * answer, `ruler` on a `FitRuler` that holds the content at its natural width.
 */
export function useFits() {
  const room = useMeasuredElementSize<HTMLDivElement>();
  const ruler = useMeasuredElementSize<HTMLDivElement>();
  return { room: room.ref, ruler: ruler.ref, fits: ruler.width <= room.width };
}

/** An invisible copy of content at its natural width. Texts in it are `RulerText`. */
export function FitRuler({ ref, children }: { ref: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <div className={classes.clip} aria-hidden="true">
      <div ref={ref} className={classes.ruler}>
        {children}
      </div>
    </div>
  );
}

export function RulerText({ children }: { children: string }) {
  return <span className={classes.text} data-text={children} />;
}
