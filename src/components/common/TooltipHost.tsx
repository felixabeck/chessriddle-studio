import { Tooltip, type TooltipProps } from "@mantine/core";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { secondWindowViewAtom } from "@/state/secondWindow";

/** The tooltip of a longer text: it wraps, and a line break in the text shows as one. */
export const LONG_TOOLTIP = {
  multiline: true,
  maw: "min(24rem, calc(100vw - 2rem))",
  style: { whiteSpace: "pre-line", overflowWrap: "anywhere" },
} satisfies Partial<TooltipProps>;

/** A pointer only passing over a list of moves or games shows nothing. */
export const TOOLTIP_DELAY_MS = 400;

const HINTED = '[data-tooltip]:not([data-tooltip=""])';

type Hint = { hinted: Element; anchor: HTMLElement; text: string };

/** The hinted element itself, or what the pointer is on when it has no box (`display: contents`). */
function anchorOf(hinted: Element, under: Element): HTMLElement | null {
  let anchor: Element | null = hinted.getClientRects().length > 0 ? hinted : under;
  // The pointer may be on a part of an icon, and the tooltip attaches to HTML elements only.
  while (anchor && !(anchor instanceof HTMLElement)) anchor = anchor.parentElement;
  return anchor;
}

/**
 * The one tooltip of every element with a `data-tooltip` attribute, in the look of Mantine's
 * `Tooltip`. It replaces the `title` attribute, whose tooltip the system draws in its own style.
 * An attribute rather than a `Tooltip` around each element: the notation and the tables hold
 * hundreds of them, and a hint that comes and goes must not remount the element it is on.
 * The text is not announced; where it says more than the element does, set `aria-description` too.
 */
export function TooltipHost() {
  // Kept while closed, so the text stays put as the tooltip fades out.
  const [hint, setHint] = useState<Hint | null>(null);
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    let hinted: Element | null = null;
    let timer: number | undefined;

    const close = () => {
      window.clearTimeout(timer);
      setOpened(false);
    };
    const leave = () => {
      hinted = null;
      close();
    };
    const over = (event: PointerEvent) => {
      const under = event.target instanceof Element ? event.target : null;
      // A held button is a drag, and touch has no hover.
      const next =
        under && event.pointerType !== "touch" && event.buttons === 0
          ? under.closest(HINTED)
          : null;
      if (next === hinted) return;
      leave();
      if (!next || !under) return;
      hinted = next;
      timer = window.setTimeout(() => {
        const text = next.getAttribute("data-tooltip");
        const anchor = next.isConnected && under.isConnected ? anchorOf(next, under) : null;
        if (!text || !anchor) return;
        setHint({ hinted: next, anchor, text });
        setOpened(true);
      }, TOOLTIP_DELAY_MS);
    };

    const root = document.documentElement;
    document.addEventListener("pointerover", over, true);
    root.addEventListener("pointerleave", leave);
    // A press or a key closes it until the pointer comes back.
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", close, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", over, true);
      root.removeEventListener("pointerleave", leave);
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("keydown", close, true);
    };
  }, []);

  // Under a resting pointer a list can replace the row and a hint can change (an engine's depth),
  // and neither fires a pointer event: the open tooltip follows the text, or closes with its element.
  useEffect(() => {
    if (!opened || !hint) return;
    const follow = () => {
      const text = hint.hinted.getAttribute("data-tooltip");
      if (!text || !hint.hinted.isConnected || !hint.anchor.isConnected) setOpened(false);
      else if (text !== hint.text) setHint({ ...hint, text });
    };
    const observer = new MutationObserver(follow);
    observer.observe(hint.anchor.ownerDocument.body, {
      attributeFilter: ["data-tooltip"],
      childList: true,
      subtree: true,
    });
    // What changed between the render of this hint and now.
    follow();
    return () => observer.disconnect();
  }, [opened, hint]);

  // A hint belongs to the window its element is in.
  const secondWindow = useAtomValue(secondWindowViewAtom);
  const portalTarget =
    secondWindow && hint?.anchor.ownerDocument === secondWindow.window.document
      ? secondWindow.portalRoot
      : undefined;
  return (
    <Tooltip
      {...LONG_TOOLTIP}
      portalProps={{ target: portalTarget }}
      target={hint?.anchor}
      label={hint?.text}
      opened={opened}
    />
  );
}
