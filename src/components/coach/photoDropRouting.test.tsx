import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/platform/tauri", () => ({ tauriSubscriptions: {} }));

import {
  type PhotoDropHandler,
  photoDropConsumer,
  photoDropZoneAt,
  resetPhotoDropConsumersForTests,
  usePhotoDropConsumer,
} from "./photoDropRouting";

function Zone({ onDrop }: { onDrop: PhotoDropHandler }) {
  const zone = useRef<HTMLDivElement | null>(null);
  usePhotoDropConsumer(onDrop, { zone });
  return (
    <div ref={zone}>
      <span data-testid="inner">inside</span>
    </div>
  );
}

function Importer({ onDrop }: { onDrop: PhotoDropHandler }) {
  usePhotoDropConsumer(onDrop);
  return null;
}

const drop = { drop: "d-1", position: { x: 10, y: 20 } };

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetPhotoDropConsumersForTests();
});

const inner = () => host.querySelector('[data-testid="inner"]')!;

describe("photo drop routing: exactly one consumer per drop", () => {
  test("a zone takes a drop released over it, and nobody takes one released elsewhere", () => {
    const zoneDrop = vi.fn();
    act(() => root.render(<Zone onDrop={zoneDrop} />));
    expect(photoDropConsumer(drop, () => inner())).toBe(zoneDrop);
    expect(photoDropConsumer(drop, () => document.body)).toBeNull();
    expect(photoDropConsumer(drop, () => null)).toBeNull();
    // The zone a drag shows as its target is the one the drop would go to.
    expect(photoDropZoneAt(drop.position, () => inner())).toBe(inner().parentElement);
    expect(photoDropZoneAt(drop.position, () => document.body)).toBeNull();
  });

  test("the scoresheet import takes every drop while it is mounted, the zone none", () => {
    const zoneDrop = vi.fn();
    const importDrop = vi.fn();
    act(() =>
      root.render(
        <>
          <Zone onDrop={zoneDrop} />
          <Importer onDrop={importDrop} />
        </>,
      ),
    );
    expect(photoDropConsumer(drop, () => inner())).toBe(importDrop);
    expect(photoDropZoneAt(drop.position, () => inner())).toBeNull();
    act(() => root.render(<Zone onDrop={zoneDrop} />));
    expect(photoDropConsumer(drop, () => inner())).toBe(zoneDrop);
  });

  test("an unmounted zone takes nothing", () => {
    const zoneDrop = vi.fn();
    act(() => root.render(<Zone onDrop={zoneDrop} />));
    const target = inner();
    act(() => root.render(<></>));
    expect(photoDropConsumer(drop, () => target)).toBeNull();
  });
});
