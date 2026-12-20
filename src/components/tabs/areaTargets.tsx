import { useCallback } from "react";
import {
  type BoardAreaId,
  isEngineArea,
  isPanelArea,
  type StaticBoardAreaId,
} from "@/state/boardArrangement";
import classes from "./BoardsPage.module.css";

/** DOM id of the portal destination for a static board area. Base areas keep their existing ids. */
export function boardAreaTargetId(area: StaticBoardAreaId): string {
  return isPanelArea(area) ? `board-area-${area}` : area;
}

/** Creates the element the board draws `id` into, in the document of the window that shows it. */
export function createAreaTarget(id: BoardAreaId, owner: Document = document): HTMLDivElement {
  const element = owner.createElement("div");
  if (!isEngineArea(id)) {
    element.id = boardAreaTargetId(id);
  }
  element.dataset.boardArea = id;
  element.className = classes.portalTarget;
  return element;
}

export function TargetHost({
  target,
  direct = false,
}: {
  target: HTMLDivElement;
  direct?: boolean;
}) {
  const attach = useCallback(
    (host: HTMLElement | null) => {
      if (host) (direct ? host.parentElement : host)?.appendChild(target);
    },
    [target, direct],
  );
  // Keep desktop destinations directly inside Mosaic's tile, as before.
  return direct ? (
    <span hidden ref={attach} />
  ) : (
    <div
      ref={attach}
      className={`mosaic-tile ${classes.targetHost}`}
      data-board-slot={target.id || target.dataset.boardArea}
    />
  );
}
