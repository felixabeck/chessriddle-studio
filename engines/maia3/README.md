# Maia 3 as a self-contained UCI engine

A chess engine that plays the move a human of a given rating would play. ChessRiddle Studio offers
it as a download, and it runs in any other chess program that speaks UCI.

Maia 3 is the work of the Computational Social Science Lab at the University of Toronto: Daniel
Monroe, George Eilender, Philip Chalmers, Zhenwei Tang and Ashton Anderson, *Chessformer: A
Unified Architecture for Chess Modeling* (ICLR 2026), <https://github.com/CSSLab/maia3>. This
package is not made or endorsed by them.

## What is different from the original

The original runs on Python and PyTorch. This is a port of its network and its UCI program to
Rust: one executable with the 5M model inside, which needs no other files, no graphics card and no
internet connection. The weights are stored as 16-bit floats; `cargo test` compares the result with
the original on a set of positions (`tests/golden.json`).

It also behaves differently in a few points:

- `UCI_Elo` (600 to 2600, Lichess ratings) is the rating of both players.
- `Temperature` is in percent. At 100 the engine plays each move as often as people of that rating
  do, so games differ. At 0 it always plays their most common move, which is stronger than the
  rating says.
- It always uses the moves before the current position.
- `MultiPV` lines come in the order in which people choose the moves, not from best to worst. The
  score is the expected result among players of that rating, converted to centipawns with
  Lichess's formula. The engine does not calculate variations.

## Build

```bash
python3 convert_weights.py weights/maia3-5m.weights   # needs PyTorch; downloads the checkpoint
cargo build --release
./smoke.sh target/release/maia3
```

`.github/workflows/maia-engine.yml` builds the published archives. How to publish a version:
`docs/catalog-databases.md`.

## Licence

GNU Affero General Public License, version 3 (`LICENSE`), like the original code and weights. The
rest of this repository has its own licence. Studio starts the engine as a separate program.
