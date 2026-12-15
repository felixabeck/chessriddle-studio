"""Write golden.json: what the original Maia 3 code says about a set of positions.

Usage: python3 tests/make_golden.py <checkout of github.com/CSSLab/maia3> <maia3-5m.pt> tests/golden.json

Needs PyTorch and python-chess. Only needed again when the model or the positions change.
"""

import json
import sys

import torch

sys.path.insert(0, sys.argv[1])
from maia3.dataset import get_legal_moves_mask  # noqa: E402
from maia3.uci import Maia3UCIEngine, parse_args  # noqa: E402

START = "startpos"
CASES = [
    (START, 600),
    (START, 2600),
    (START + " moves e2e4", 1500),
    (START + " moves e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 a7a6", 1900),
    (START + " moves g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8 g1f3 g8f6", 1200),
    ("fen r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R w KQkq - 4 8", 1500),
    ("fen r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R b KQkq - 4 8", 1500),
    ("fen rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3", 1100),
    ("fen 1r5k/P7/8/8/8/8/7p/K5R1 w - - 0 1", 1500),
    ("fen 1r5k/P7/8/8/8/8/7p/K5R1 b - - 0 1", 2200),
    ("fen 8/8/4k3/8/4P3/4K3/8/8 b - - 0 1 moves e6e5 e3d3 e5f4", 1000),
]

engine = Maia3UCIEngine(
    parse_args(["--model", "maia3-5m", "--checkpoint-path", sys.argv[2], "--device", "cpu",
                "--no-use-amp", "--use-uci-history"])
)
engine.ensure_model_loaded()
golden = []
for position, rating in CASES:
    engine.cmd_position("position " + position)
    ratings = torch.tensor([rating])
    with torch.no_grad():
        tokens = engine._tokens_from_history(engine.history).unsqueeze(0)
        moves, value, _ = engine.model(tokens, ratings, ratings)
    mask = get_legal_moves_mask(engine.board, engine.all_moves_dict)
    probabilities = torch.softmax(moves[0].masked_fill(~mask, float("-inf")), dim=-1)
    golden.append({
        "position": position,
        "rating": rating,
        "moves": {
            engine._move_from_index(i).uci(): round(probabilities[i].item(), 6)
            for i in mask.nonzero().flatten().tolist()
        },
        "lossDrawWin": [round(v, 6) for v in torch.softmax(value[0], dim=-1).tolist()],
    })
with open(sys.argv[3], "w") as file:
    json.dump(golden, file, indent=1)
    file.write("\n")
