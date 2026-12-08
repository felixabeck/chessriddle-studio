"""Draws the book page used as a test fixture: serif text around one Merida diagram.

Run from the repository root with the training requirements installed:

    python scripts/diagram-model/fixture_page.py scripts/diagram-model public/pieces \
        e2e/book-page.jpg src-tauri/src/book/fixtures/book-page.pdf

The diagram's placement is FEN below; the e2e spec and the native test expect exactly it.
"""
import sys, random
sys.path.insert(0, sys.argv[1])
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import train
pieces = train.load_piece_set(Path(sys.argv[2]) / "merida.css")
FEN = "r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N2N2/PP2BPPP/R2QKB1R"
letters = {"P": "white-pawn", "N": "white-knight", "B": "white-bishop", "R": "white-rook", "Q": "white-queen", "K": "white-king"}
letters.update({k.lower(): v.replace("white", "black") for k, v in letters.items()})
W, H = 700, 990
page = Image.new("L", (W, H), 255)
d = ImageDraw.Draw(page)
body = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 15)
bold = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf", 15)
head = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf", 22)
d.text((70, 60), "Chapter 3  The isolated queen's pawn", font=head, fill=0)
lines = [
    "After 9.Be2 the position has reached one of the most important",
    "structures of the Queen's Gambit. White's pawn on d4 will soon be",
    "isolated, and both sides must decide where their pieces belong.",
    "Black's plan is simple: blockade d5 and exchange minor pieces.",
]
y = 110
for line in lines:
    d.text((70, y), line, font=body, fill=0); y += 24
d.text((70, y + 4), "9...dxc4 10.Bxc4 Nb4!", font=bold, fill=0)
sq, frame = 40, 2
x0, y0 = (W - 8 * sq) // 2, 260
for r in range(8):
    for f in range(8):
        if (r + f) % 2 == 1:
            d.rectangle([x0 + f * sq, y0 + r * sq, x0 + (f + 1) * sq - 1, y0 + (r + 1) * sq - 1], fill=185)
for r, row in enumerate(FEN.split("/")):
    f = 0
    for ch in row:
        if ch.isdigit():
            f += int(ch); continue
        glyph = train.raster_piece("merida", letters[ch], pieces[letters[ch]], sq - 4)
        page.paste(glyph.convert("L"), (x0 + f * sq + 2, y0 + r * sq + 2), glyph.split()[3])
        f += 1
for k in range(frame):
    d.rectangle([x0 - 1 - k, y0 - 1 - k, x0 + 8 * sq + k, y0 + 8 * sq + k], outline=0)
d.text((x0, y0 + 8 * sq + 12), "Diagram 14: White to move", font=body, fill=0)
y = y0 + 8 * sq + 56
more = [
    "The knight jump to b4 is the point. White cannot keep the bishop pair",
    "and must choose between 11.Ne5 and 11.a3, both of which give Black",
    "comfortable equality. In the game White continued with a calm",
    "developing move, and the pressure on d4 decided the middlegame.",
    "",
    "11.a3 Nbd5 12.Qd3 b6 13.Ne5 Bb7 14.Rd1 Rc8",
]
for line in more:
    d.text((70, y), line, font=body if "11.a3 N" not in line else bold, fill=0); y += 24
d.text((W // 2 - 10, H - 50), "47", font=body, fill=0)
page.convert("RGB").save(sys.argv[3], "JPEG", quality=82)
if len(sys.argv) > 4:
    # The same page as a one-page PDF (the JPEG embedded at 100 dpi) for the native reader's test.
    Image.open(sys.argv[3]).save(sys.argv[4], "PDF", resolution=100.0)
print("area", [round(v * 1000 / s) for v, s in ((x0 - frame, W), (y0 - frame, H), (x0 + 8 * sq + frame, W), (y0 + 8 * sq + frame, H))])
