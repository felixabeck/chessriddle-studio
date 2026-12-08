"""Draws the accuracy fixture of the native reader: pages of diagrams the model never saw.

Run from the repository root with the training requirements installed:

    python scripts/diagram-model/fixture_sheets.py public/pieces src-tauri/src/book/fixtures

Writes sheet-1.png … sheet-3.png (1448 × 2048 px, the size a page renders at) with six diagrams
each, one per training set, and expected.txt with their placements in reading order (top to bottom,
left to right). The boards come from a seed the training never uses.
"""

from __future__ import annotations

import random
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import train  # noqa: E402

SEED = 777_000_001
PAGE = (1448, 2048)
COLUMNS, ROWS = 2, 3
LARGEST_BOARD = 600


def placement(board: list[int]) -> str:
    letters = " PNBRQKpnbrqk"
    ranks = []
    for rank in range(8):
        row, empty = "", 0
        for file in range(8):
            piece = board[rank * 8 + file]
            if piece == 0:
                empty += 1
                continue
            if empty:
                row += str(empty)
                empty = 0
            row += letters[piece]
        ranks.append(row + (str(empty) if empty else ""))
    return "/".join(ranks)


def main() -> None:
    pieces, out = Path(sys.argv[1]), Path(sys.argv[2])
    sets = {name: train.load_piece_set(pieces / f"{name}.css") for name in train.PRINT_SETS}
    names = [name for name in train.PRINT_SETS if sets[name]]
    rng = random.Random(SEED)
    expected = []
    per_sheet = COLUMNS * ROWS
    for sheet in range((len(names) + per_sheet - 1) // per_sheet):
        page = Image.new("L", PAGE, 255)
        cell_w, cell_h = PAGE[0] // COLUMNS, PAGE[1] // ROWS
        for slot, name in enumerate(names[sheet * per_sheet : (sheet + 1) * per_sheet]):
            board = train.random_board(rng)
            image, _, _, _ = train.draw_diagram(board, sets, name, rng)
            if image.width > LARGEST_BOARD:
                image = image.resize((LARGEST_BOARD, LARGEST_BOARD), Image.LANCZOS)
            column, row = slot % COLUMNS, slot // COLUMNS
            left = column * cell_w + (cell_w - image.width) // 2
            top = row * cell_h + (cell_h - image.height) // 2
            page.paste(image, (left, top))
            expected.append(f"{name} {placement(board)}")
        page.save(out / f"sheet-{sheet + 1}.png", optimize=True)
    (out / "expected.txt").write_text("\n".join(expected) + "\n")


if __name__ == "__main__":
    main()
