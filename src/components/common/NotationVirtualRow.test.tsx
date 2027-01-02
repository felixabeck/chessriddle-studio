import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { showEvaluationsAtom } from "@/state/atoms";
import { createTreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type CompleteMoveCell from "./CompleteMoveCell";
import { buildNotationRows } from "./notationRows";
import { NotationVirtualRow } from "./NotationVirtualRow";
import { TreeStateContext } from "./TreeStateContext";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cell = vi.hoisted(() => vi.fn((_props: ComponentProps<typeof CompleteMoveCell>) => null));
vi.mock("./CompleteMoveCell", () => ({ default: cell }));

let root: Root;
beforeEach(() => {
  installMatchMediaStub();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
});

test("an engine's score renders only the cell of its move", async () => {
  const tree = createTreeStore();
  for (const payload of ["e4", "e5", "Nf3", "Nc6"]) tree.getState().makeMove({ payload });
  const state = tree.getState();
  const model = buildNotationRows(state.root, {
    showVariations: true,
    showComments: false,
    showDiagrams: false,
    tableView: true,
  });
  const rows = model.rows.filter((row) => row.type === "table");
  expect(rows).toHaveLength(2);
  const atoms = createStore();
  atoms.set(showEvaluationsAtom, true);
  const noop = () => undefined;
  await act(async () =>
    root.render(
      <Provider store={atoms}>
        <MantineProvider>
          <TreeStateContext.Provider value={tree}>
            {rows.map((row, index) => (
              <NotationVirtualRow
                key={row.moveNumber}
                row={row}
                result="*"
                index={model.index}
                root={state.root}
                currentNode={state.currentNode()}
                startNode={state.root}
                showComments={false}
                hasScoresheetReview={false}
                orientation="white"
                currentBlocks={new Set()}
                onToggleLine={noop}
                onToggleFold={noop}
                onRevealVariation={noop}
                measureRef={noop}
                style={{}}
                dataIndex={index}
              />
            ))}
          </TreeStateContext.Provider>
        </MantineProvider>
      </Provider>,
    ),
  );
  cell.mockClear();

  await act(async () => state.setEngineScore({ value: { type: "cp", value: 31 }, wdl: null }));
  expect(cell.mock.calls.map(([{ move, scoreText }]) => [move, scoreText])).toEqual([
    ["Nc6", "+0.3"],
  ]);

  // The same text needs no render at all.
  cell.mockClear();
  await act(async () => state.setEngineScore({ value: { type: "cp", value: 32 }, wdl: null }));
  expect(cell).not.toHaveBeenCalled();

  await act(async () => atoms.set(showEvaluationsAtom, false));
  expect(cell.mock.calls.map(([{ move, scoreText }]) => [move, scoreText])).toEqual([
    ["Nc6", undefined],
  ]);
});
