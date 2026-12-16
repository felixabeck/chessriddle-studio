import { Portal } from "@mantine/core";
import { type RefObject, useEffect, useState } from "react";
import { type DrawingColor, heldDrawingColor, pgnDrawingBrushes } from "@/utils/drawings";
import { isTextField } from "@/utils/textField";
import classes from "./DrawingColorHint.module.css";

interface Hint {
  x: number;
  y: number;
  color: DrawingColor;
}

/**
 * While a drawing modifier is held over the board, a dot beside the pointer shows the colour a
 * right-click draws. It hides while a button is pressed: the arrow itself then shows its colour,
 * which the modifiers no longer change.
 */
export function DrawingColorHint({ boardRef }: { boardRef: RefObject<HTMLDivElement | null> }) {
  const [hint, setHint] = useState<Hint | null>(null);

  useEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    // Where the mouse rests on the board, so that a key press alone can show the dot there.
    let pointer: { x: number; y: number; pressed: boolean } | null = null;

    const updateHint = (event: PointerEvent | KeyboardEvent) => {
      const color = pointer && !pointer.pressed ? heldDrawingColor(event) : null;
      setHint(pointer && color ? { x: pointer.x, y: pointer.y, color } : null);
    };
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      pointer = { x: event.clientX, y: event.clientY, pressed: event.buttons !== 0 };
      updateHint(event);
    };
    const onKey = (event: KeyboardEvent) => {
      // Shift and Alt in a text field type letters, also while the mouse rests on the board.
      // A dot shown before the focus moved there goes with the next key.
      if (isTextField(event.target)) setHint(null);
      else updateHint(event);
    };
    const onLeave = () => {
      pointer = null;
      setHint(null);
    };
    // A key released in another window, as after Alt+Tab, never reports its keyup here.
    const onBlur = () => setHint(null);

    const listeners = new AbortController();
    const { signal } = listeners;
    board.addEventListener("pointermove", onPointer, { signal });
    board.addEventListener("pointerdown", onPointer, { signal });
    board.addEventListener("pointerup", onPointer, { signal });
    board.addEventListener("pointerleave", onLeave, { signal });
    window.addEventListener("keydown", onKey, { signal, capture: true });
    window.addEventListener("keyup", onKey, { signal, capture: true });
    window.addEventListener("blur", onBlur, { signal });
    return () => listeners.abort();
  }, [boardRef]);

  if (!hint) return null;
  return (
    <Portal>
      <div
        aria-hidden="true"
        data-drawing-color-hint={hint.color}
        className={classes.dot}
        style={{ left: hint.x, top: hint.y, background: pgnDrawingBrushes[hint.color].color }}
      />
    </Portal>
  );
}
