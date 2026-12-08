"""Trains the square classifier that reads printed chess diagrams on the device.

Offline and reproducible; not a gate and not run in CI. Requirements: Python 3.14 with torch,
numpy, pillow and cairosvg (see requirements.txt). Run from the repository root:

    python scripts/diagram-model/train.py --out src-tauri/assets/diagram-model.bin
    python scripts/diagram-model/train.py --holdout alpha,leipzig   # held-out accuracy only

Training data is generated from the piece sets shipped in public/pieces: whole 8x8 diagrams are
drawn with print-like squares (white, grey or hatched dark squares), degraded like a printed and
rendered page (blur, noise, ink thickness, JPEG), then cut into 64 tiles along a slightly wrong
grid, exactly as the native detector cuts them. Every tile is reduced to 32x32 grey values with the
same area-average resampling the native reader uses (`src-tauri/src/book/recognize.rs`).

The weights file layout (little endian) is read by `recognize.rs`:
    b"CRDM", u32 version (1), then every tensor of `Net` in definition order as f32.
"""

from __future__ import annotations

import argparse
import base64
import io
import multiprocessing
import os
import random
import re
import struct
from pathlib import Path

# One BLAS thread per worker: the dataset is built by one process per core.
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import cairosvg
import numpy as np
import torch
from PIL import Image, ImageDraw, ImageFilter
from torch import nn

TILE = 32
# Class order shared with recognize.rs: empty, then White P N B R Q K, then Black p n b r q k.
PIECES = ["pawn", "knight", "bishop", "rook", "queen", "king"]
CLASSES = ["empty"] + [f"white-{p}" for p in PIECES] + [f"black-{p}" for p in PIECES]
# Sets whose shapes resemble printed diagram fonts. Toy, letter and pixel sets are left out, and
# so are libra and pirouetti (white pieces without an outline vanish on white paper), spatial
# (abstract shapes, a circle for a pawn), and dubrovny and riohacha (silhouettes in which king,
# queen and bishop differ only in fine detail): their tiles would teach wrong labels.
PRINT_SETS = [
    "alpha", "california", "cardinal", "cburnett", "chess7", "chessnut", "companion", "fresca",
    "gioco", "governor", "icpieces", "kosal", "leipzig", "maestro", "merida", "reillycraig",
    "staunty", "tatiana",
]
WEIGHTS_MAGIC = b"CRDM"
WEIGHTS_VERSION = 1


def load_piece_set(css_path: Path) -> dict[str, bytes]:
    text = css_path.read_text()
    found = {}
    for piece in PIECES:
        for color in ("white", "black"):
            match = re.search(
                rf"\.{piece}\.{color}\s*\{{[^}}]*url\('data:image/svg\+xml;base64,([^']+)'\)", text
            )
            if match is None:
                return {}
            found[f"{color}-{piece}"] = base64.b64decode(match.group(1))
    return found


_raster_cache: dict[tuple[str, str], Image.Image] = {}
# Pieces are rasterised once at this size and scaled down per diagram.
MASTER_SIZE = 160


def raster_piece(set_name: str, key: str, svg: bytes, size: int) -> Image.Image:
    master = _raster_cache.get((set_name, key))
    if master is None:
        png = cairosvg.svg2png(bytestring=svg, output_width=MASTER_SIZE, output_height=MASTER_SIZE)
        master = Image.open(io.BytesIO(png)).convert("RGBA")
        _raster_cache[(set_name, key)] = master
    return master.resize((size, size), Image.LANCZOS)


def print_like(piece: Image.Image, rng: random.Random) -> Image.Image:
    """Turns a coloured piece into black-and-white print: luminance, optional hard threshold.

    The threshold stays high enough that a grey outline prints black: print never loses a
    white piece's outline, only the shading of its fill.
    """
    rgba = np.asarray(piece).astype(np.float32)
    lum = 0.299 * rgba[..., 0] + 0.587 * rgba[..., 1] + 0.114 * rgba[..., 2]
    if rng.random() < 0.7:
        threshold = rng.uniform(150, 200)
        lum = np.where(lum < threshold, 0.0, 255.0)
    alpha = rgba[..., 3]
    out = np.stack([lum, lum, lum, alpha], axis=-1).clip(0, 255).astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def dark_square(size: int, style: dict) -> Image.Image:
    square = Image.new("L", (size, size), 255)
    if style["kind"] == "grey":
        square.paste(style["grey"], (0, 0, size, size))
        return square
    draw = ImageDraw.Draw(square)
    spacing, width, angle = style["spacing"], style["width"], style["angle"]
    for offset in range(-2 * size, 2 * size, spacing):
        if angle == 45:
            draw.line([(offset, size), (offset + size, 0)], fill=0, width=width)
        elif angle == 135:
            draw.line([(offset, 0), (offset + size, size)], fill=0, width=width)
        elif angle == 0:
            draw.line([(0, offset), (size, offset)], fill=0, width=width)
        else:
            draw.line([(offset, 0), (offset, size)], fill=0, width=width)
    return square


def random_board(rng: random.Random) -> list[int]:
    board = [0] * 64
    count = rng.randint(2, 32)
    squares = rng.sample(range(64), count)
    for square in squares:
        board[square] = rng.randint(1, 12)
    return board


def silhouette(glyph: Image.Image) -> Image.Image:
    """The piece's outline with its holes filled: a printed piece covers the square beneath it,
    even where its set leaves the inside transparent."""
    ink = glyph.split()[3].point(lambda a: 255 if a > 32 else 0)
    padded = Image.new("L", (ink.width + 2, ink.height + 2), 0)
    padded.paste(ink, (1, 1))
    ImageDraw.floodfill(padded, (0, 0), 128)
    return padded.crop((1, 1, ink.width + 1, ink.height + 1)).point(lambda v: 0 if v == 128 else 255)


def draw_diagram(board, sets, set_name, rng: random.Random):
    """Returns (grey image, square size, origin, whether ink spread keeps the squares readable)."""
    # Pages render at 2048 px on the long edge, so a book diagram's squares measure about 30 to
    # 100 px; with degrade()'s rescale this draws 24 to 103 px squares.
    square = rng.randint(28, 90)
    frame = rng.choice([0, 1, 2, 3, 4])
    margin = rng.randint(4, 20)
    size = 8 * square + 2 * frame + 2 * margin
    image = Image.new("L", (size, size), 255)
    style = (
        {"kind": "grey", "grey": rng.randint(130, 225)}
        if rng.random() < 0.45
        else {
            "kind": "hatch",
            "spacing": rng.randint(3, 7),
            "width": rng.randint(1, 2),
            "angle": rng.choice([45, 45, 135, 0, 90]),
        }
    )
    # Printed hatching covers at most about half of a dark square, or black pieces would vanish.
    if style["kind"] == "hatch":
        style["spacing"] = max(style["spacing"], 2 * style["width"] + 1)
    dark = dark_square(square, style)
    origin = margin + frame
    shrink = rng.uniform(0.78, 1.0)
    piece_size = max(8, int(square * shrink))
    for index, piece in enumerate(board):
        file, rank_from_top = index % 8, index // 8
        x, y = origin + file * square, origin + rank_from_top * square
        if (file + rank_from_top) % 2 == 1:
            image.paste(dark, (x, y))
        if piece:
            key = CLASSES[piece]
            glyph = print_like(raster_piece(set_name, key, sets[set_name][key], piece_size), rng)
            dx = (square - piece_size) // 2 + rng.randint(-1, 1)
            dy = (square - piece_size) // 2 + rng.randint(-1, 1)
            image.paste(255, (x + dx, y + dy), silhouette(glyph))
            image.paste(glyph.convert("L"), (x + dx, y + dy), glyph.split()[3])
    if frame:
        draw = ImageDraw.Draw(image)
        for k in range(frame):
            draw.rectangle(
                [margin + k, margin + k, size - margin - 1 - k, size - margin - 1 - k], outline=0
            )
    # Spreading ink by a pixel closes hatching whose gaps are less than about three lines wide.
    spreadable = style["kind"] == "grey" or style["spacing"] >= style["width"] + 4
    return image, square, origin, spreadable


def degrade(image: Image.Image, square: int, spreadable: bool, rng: random.Random) -> Image.Image:
    # Ink spread or thinning by one pixel only where the squares survive it.
    if square >= 40 and spreadable and rng.random() < 0.3:
        image = image.filter(ImageFilter.MinFilter(3) if rng.random() < 0.5 else ImageFilter.MaxFilter(3))
    if rng.random() < 0.6:
        image = image.filter(ImageFilter.GaussianBlur(rng.uniform(0.2, 1.0)))
    scale = rng.uniform(0.85, 1.15)
    image = image.resize(
        (max(64, int(image.width * scale)), max(64, int(image.height * scale))), Image.BILINEAR
    )
    if rng.random() < 0.5:
        array = np.asarray(image).astype(np.float32)
        array += np.random.default_rng(rng.randint(0, 2**31)).normal(0, rng.uniform(2, 14), array.shape)
        image = Image.fromarray(array.clip(0, 255).astype(np.uint8), "L")
    if rng.random() < 0.8:
        buffer = io.BytesIO()
        image.save(buffer, "JPEG", quality=rng.randint(45, 92))
        image = Image.open(io.BytesIO(buffer.getvalue())).convert("L")
    return image, scale


def axis_weights(start: float, length: float, size: int) -> np.ndarray:
    """Overlap weights of TILE output cells over `size` pixels for the span [start, start+length).

    Pixels outside the image count as the nearest edge pixel. Row i sums to 1. Mirrors
    `axis_weights` in recognize.rs.
    """
    weights = np.zeros((TILE, size), dtype=np.float64)
    step = length / TILE
    for i in range(TILE):
        s0, s1 = start + i * step, start + (i + 1) * step
        for p in range(int(np.floor(s0)), int(np.ceil(s1))):
            w = min(s1, p + 1) - max(s0, p)
            if w > 0:
                weights[i, min(max(p, 0), size - 1)] += w
        total = weights[i].sum()
        if total > 0:
            weights[i] /= total
    return weights


def area_resize(gray: np.ndarray, x0: float, y0: float, x1: float, y1: float) -> np.ndarray:
    """Area average of the box [x0,x1)x[y0,y1) onto TILE x TILE cells, scaled to 0..1."""
    height, width = gray.shape
    wy = axis_weights(y0, y1 - y0, height)
    wx = axis_weights(x0, x1 - x0, width)
    rows = np.flatnonzero(wy.any(axis=0))
    cols = np.flatnonzero(wx.any(axis=0))
    patch = gray[rows[0] : rows[-1] + 1, cols[0] : cols[-1] + 1].astype(np.float64)
    wy = wy[:, rows[0] : rows[-1] + 1]
    wx = wx[:, cols[0] : cols[-1] + 1]
    return (wy @ patch @ wx.T / 255.0).astype(np.float32)


def tiles_of(board, sets, set_name, rng: random.Random):
    image, square, origin, spreadable = draw_diagram(board, sets, set_name, rng)
    image, scale = degrade(image, square, spreadable, rng)
    gray = np.asarray(image).astype(np.float32)
    # The detector's grid is never exact: jitter the board's corners by a few percent of a square.
    side = 8 * square * scale
    left = origin * scale + rng.uniform(-0.06, 0.06) * square * scale
    top = origin * scale + rng.uniform(-0.06, 0.06) * square * scale
    side *= rng.uniform(0.985, 1.015)
    cell = side / 8
    tiles = []
    for index in range(64):
        file, rank_from_top = index % 8, index // 8
        x0, y0 = left + file * cell, top + rank_from_top * cell
        tiles.append(area_resize(gray, x0, y0, x0 + cell, y0 + cell))
    return tiles


def _make_chunk(job):
    sets, set_names, boards, seed = job
    rng = random.Random(seed)
    xs, ys = [], []
    for _ in range(boards):
        set_name = rng.choice(set_names)
        board = random_board(rng)
        xs.extend(tiles_of(board, sets, set_name, rng))
        ys.extend(board)
    # Kept as bytes: 640,000 float tiles would take 2.6 GB. Batches convert back to 0..1.
    return np.rint(np.stack(xs) * 255.0).clip(0, 255).astype(np.uint8), ys


def make_dataset(sets, set_names, boards, seed, workers=os.cpu_count() or 1):
    chunks = max(1, min(workers, boards))
    jobs = [(sets, set_names, boards // chunks + (i < boards % chunks), seed * 1000 + i) for i in range(chunks)]
    xs, ys = [], []
    with multiprocessing.Pool(chunks) as pool:
        for chunk_x, chunk_y in pool.imap(_make_chunk, jobs):
            xs.append(chunk_x)
            ys.extend(chunk_y)
    return np.concatenate(xs)[:, None, :, :], np.array(ys, dtype=np.int64)


def as_input(batch: torch.Tensor) -> torch.Tensor:
    return batch.float() / 255.0


class Net(nn.Module):
    """Must match the forward pass in recognize.rs exactly."""

    def __init__(self):
        super().__init__()
        self.conv1 = nn.Conv2d(1, 16, 3, padding=1)
        self.conv2 = nn.Conv2d(16, 32, 3, padding=1)
        self.conv3 = nn.Conv2d(32, 64, 3, padding=1)
        self.fc1 = nn.Linear(64 * 4 * 4, 64)
        self.fc2 = nn.Linear(64, len(CLASSES))

    def forward(self, x):
        pool = nn.functional.max_pool2d
        relu = nn.functional.relu
        x = pool(relu(self.conv1(x)), 2)
        x = pool(relu(self.conv2(x)), 2)
        x = pool(relu(self.conv3(x)), 2)
        x = relu(self.fc1(x.flatten(1)))
        return self.fc2(x)


def predict(net, xs, batch=2048):
    """Class per tile, in batches: one pass over 64,000 tiles would need 4 GB of activations."""
    net.eval()
    out = []
    with torch.no_grad():
        for start in range(0, len(xs), batch):
            out.append(net(as_input(torch.from_numpy(xs[start : start + batch]))).argmax(1).numpy())
    return np.concatenate(out)


def report(net, xs, ys):
    """Square accuracy, whole-diagram accuracy (64 tiles per diagram) and the worst confusions."""
    predicted = predict(net, xs)
    right = predicted == ys
    boards = right.reshape(-1, 64).all(axis=1).mean()
    confusion = np.zeros((len(CLASSES), len(CLASSES)), dtype=np.int64)
    np.add.at(confusion, (ys, predicted), 1)
    np.fill_diagonal(confusion, 0)
    worst = np.dstack(np.unravel_index(np.argsort(confusion, axis=None)[::-1][:6], confusion.shape))[0]
    pairs = ", ".join(f"{CLASSES[a]}->{CLASSES[b]} {confusion[a, b]}" for a, b in worst if confusion[a, b])
    return f"squares {right.mean():.4f} diagrams {boards:.4f} | {pairs}"


def export(net: Net, path: Path):
    with path.open("wb") as out:
        out.write(WEIGHTS_MAGIC)
        out.write(struct.pack("<I", WEIGHTS_VERSION))
        for tensor in net.state_dict().values():
            out.write(tensor.detach().numpy().astype("<f4").tobytes())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pieces", default="public/pieces")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--holdout", default="", help="comma-separated sets kept out of training")
    parser.add_argument("--boards", type=int, default=10000)
    parser.add_argument("--epochs", type=int, default=10)
    parser.add_argument("--seed", type=int, default=20261208)
    args = parser.parse_args()

    torch.manual_seed(args.seed)
    torch.set_num_threads(os.cpu_count() or 1)
    sets = {}
    for name in PRINT_SETS:
        loaded = load_piece_set(Path(args.pieces) / f"{name}.css")
        if loaded:
            sets[name] = loaded
    holdout = [name for name in args.holdout.split(",") if name]
    train_sets = [name for name in sets if name not in holdout]
    print(f"training sets: {train_sets}\nheld out: {holdout}")

    train_x, train_y = make_dataset(sets, train_sets, args.boards, args.seed)
    test_x, test_y = make_dataset(sets, holdout or train_sets, max(200, args.boards // 10), args.seed + 1)
    print(f"tiles: train {len(train_y)}, test {len(test_y)}", flush=True)

    net = Net()
    optimizer = torch.optim.Adam(net.parameters(), lr=2e-3)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, args.epochs)
    loader = torch.utils.data.DataLoader(
        torch.utils.data.TensorDataset(torch.from_numpy(train_x), torch.from_numpy(train_y)),
        batch_size=256,
        shuffle=True,
    )
    for epoch in range(args.epochs):
        net.train()
        for batch_x, batch_y in loader:
            optimizer.zero_grad()
            loss = nn.functional.cross_entropy(net(as_input(batch_x)), batch_y)
            loss.backward()
            optimizer.step()
        scheduler.step()
        print(f"epoch {epoch + 1}: loss {loss.item():.4f} test {report(net, test_x, test_y)}", flush=True)

    if args.out:
        export(net, args.out)
        print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
