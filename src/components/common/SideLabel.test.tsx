import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import outline from "./pieceOutline.module.css";
import SideLabel from "./SideLabel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("each side shows its own king, decorative, and only Black's is outlined on a dark card", async () => {
  for (const color of ["white", "black"] as const) {
    await act(async () => root.render(<SideLabel color={color} label={`Side ${color}`} />));
    const icon = host.querySelector('[aria-hidden="true"]')!;
    expect(icon.firstElementChild!.className).toBe(`${color} king`);
    expect(icon.classList.contains(outline.blackPieces)).toBe(color === "black");
    expect(host.textContent).toBe(`Side ${color}`);
  }
});
