import { act, useRef } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/platform/tauri", () => ({ tauriSubscriptions: {} }));

import { openSecondDocument } from "@/tests/secondDocument";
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

const drop = { drop: "d-1", position: { window: "main", x: 10, y: 20 } } as const;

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

  test("a drop on the second window goes to the zone there, never to the import here", () => {
    const second = openSecondDocument();
    const zoneDrop = vi.fn();
    const importDrop = vi.fn();
    const there = { drop: "d-2", position: { window: "second", x: 10, y: 20 } } as const;
    try {
      act(() =>
        root.render(
          <>
            {createPortal(<Zone onDrop={zoneDrop} />, second.page.body)}
            <Importer onDrop={importDrop} />
          </>,
        ),
      );
      const target = second.page.querySelector('[data-testid="inner"]');
      second.page.elementFromPoint = (x, y) => (x === 10 && y === 20 ? target : null);
      expect(photoDropConsumer(there)).toBe(zoneDrop);
      expect(photoDropZoneAt(there.position)).toBe(target!.parentElement);
      second.page.elementFromPoint = () => second.page.body;
      expect(photoDropConsumer(there)).toBeNull();
    } finally {
      act(() => root.render(<></>));
      second.close();
    }
    expect(photoDropConsumer(there)).toBeNull();
  });

  test("an unmounted zone takes nothing", () => {
    const zoneDrop = vi.fn();
    act(() => root.render(<Zone onDrop={zoneDrop} />));
    const target = inner();
    act(() => root.render(<></>));
    expect(photoDropConsumer(drop, () => target)).toBeNull();
  });
});
