---
paths:
  - "src/utils/treeReducer.ts"
  - "src/utils/chess.ts"
  - "src/utils/chessops.ts"
  - "src/utils/repertoire*.ts"
  - "src/utils/namedPosition*.ts"
  - "src/utils/practiceScope.ts"
  - "src/utils/preparationGraph.ts"
  - "src/utils/gameReviewRepertoire.ts"
  - "src/state/store/tree.ts"
  - "src/state/store/treeHistory.ts"
  - "src/state/store/shownTree.ts"
  - "src/state/repertoireDocument.ts"
  - "src/state/repertoireIndex.ts"
  - "src/state/chapterScan.ts"
  - "src/state/openVariations.ts"
  - "src/state/transpositionTarget.ts"
  - "src/components/files/opening.ts"
  - "src/components/common/notationRows.ts"
  - "src/components/common/GameNotation.tsx"
  - "src/components/common/NotationVirtualRow.tsx"
  - "src/components/common/useNotationScroll.ts"
  - "src/components/panels/practice/**"
  - "src-tauri/src/chess.rs"
  - "src-tauri/src/game.rs"
---

# Chess Tree Semantics Rule

> **Relevant when working on:** the in-memory game tree, position comparison, move paths, move
> numbering, or anything deriving side to move from an index.
>
> *Path-scoped: this file loads automatically when Claude Code touches the paths in the frontmatter
> above. Other agents never auto-load it — read it directly, as the rules table in the
> repo-root `CLAUDE.md` instructs. On-disk and database encoding is a different rule:
> `pgn-scanning.md`.*

## The single rule

**Position identity comes from `getBoardState` in `src/utils/treeReducer.ts` — never from a new
`split` of a FEN string. Move numbers and colours are anchored to the root FEN's side to move and
fullmove number (`rootHalfMoves`) — never to ply 0 being White. A `number[]` path is re-derived after any mutation
that can insert, delete, promote or reorder nodes — never reused across it.**

## Why

The defining property of this failure class is that the code is *reasonable TypeScript and wrong
chess*: type-checking, linting and a green test suite say nothing about whether the right FEN
fields were compared. Every incident below survived review at the time.

* **Which fields define "the same position".** `5bccdc06` — threefold repetition compared
  `fen.split(" - ")[0]`, which breaks the moment castling rights are non-empty and ignores the
  en-passant square. The fix introduced `getBoardState` in `src/utils/treeReducer.ts`, then the
  plain first four fields; today it also normalises them (below). `242d01df` — the 50-move rule walked the tree instead of reading
  the halfmove clock out of the FEN. `8f85fef3` cached transpositions under a third key,
  `stripClock(fen)`, which was removed on 2026-11-24 when the
  transposition marker moved to `getBoardState`.
* **A path outliving the tree it indexed.** `0de7cc43` —
  `while (!promoteVariation(state, path)) {}` never refreshed `path` from `state.position` and
  looped forever (issue #496). `a59b561c` — `deleteMove` only corrected `state.position` when the
  path lengths matched exactly, leaving the cursor inside a deleted subtree. `7ff0646f` replaced
  `PositionMove.childIndex: number` with `path: number[]` and rebuilt repertoire coverage around FEN
  keys, because a single path cannot represent a transposed node.
* **Parity assumed from the standard start position.** `10a49bab` — `defaultTree` hardcoded
  `halfMoves: 0` and PGN parsing hardcoded ply 0, giving wrong move numbers from a Black-to-move
  FEN. `2f96637a` — annotation colour came from `i % 2 === 1`, ignoring the root FEN. `274dad07` —
  `floor(halfMoves / 2) + 1` where `ceil(halfMoves / 2)` was correct.
* **Board and tree drifting apart on an edit.** `637b9f88` — `SET_HEADERS` stored a new `fen`
  without rebuilding the root. `9ba36493` — toggling orientation spread the headers without `fen`
  and wiped a custom setup. `050acb57` — editing the board pasted the old FEN fields 2–6 back on,
  keeping impossible castling rights.
* **"Child 0" assumed to be the intended continuation.** `1337c8bf` — `goToNext` always took
  `children[0]`, so practice navigated into the wrong variation.
* **Metadata lost across a round trip.** `d4efe5fa` (non-standard headers dropped), `167d8cf0`
  (`[%timestamp]` survived in comment text because chessops only strips `[%clk]`).

Note that `7ff0646f` and `d250925f` *re-fix* the first two classes rather than closing them.

## Two helpers, three questions

`getBoardState` (the first four FEN fields, with castling rights normalised and an en-passant
square dropped when no pawn can legally capture there) and the full FEN answer these questions. Pick by what is
being asked, and never introduce another truncation:

| Question | Key |
| --- | --- |
| Is this the same position for repetition or repertoire coverage? | `getBoardState(fen)` |
| Is this the same node for a transposition cache? | `getBoardState(fen)` |
| Can the 50-move rule fire? | the halfmove field of the FEN, read directly |

Two different truncations coexisting in one flow is a defect even if both are individually
defensible.

## Marked mistakes in a repertoire

A move of the repertoire's own side marked `?`, `??` or `?!` is a line the player does not play:
neither it nor anything below it is prepared, asked, covered or missing (`d-20261202-79`,
f-20261224-10). Walk the repertoire with `repertoireNodes(root, color)` and test one move with
`isOwnMistake`; the workspace index has `onOwnMistakeLine` for the same rule. Marked opponent moves
stay, and so does the same position reached by a line without the mark. Whether a card may be
**removed** is a different question: `anyScopeBoardStates` ignores marks, so a mark never costs a
card its history.

## Paused lines in a repertoire

A move with `trainingPaused` (`[%crpause]`) and everything below it stays part of the repertoire but
is not trained (`d-20261227-02`). Training code walks `trainedNodes(root, color)` and tests one move
with `isTrainedMove`; the workspace index has `onPausedLine`. Coverage, gaps, lists and Game Review
keep `repertoireNodes`. The mark covers the subtree, so ask `isPausedLine`, never the node's own
field, whether a move is paused.

Leaving one own move per position in training goes through `decideOneReply` and `pauseChangesFor`
(`src/utils/oneReplyTraining.ts`, `d-20261229-08`), for the panel and the Coach alike. A merged tree
does not show a chapter's `[Training "paused"]`: pass `nodesOfPausedChapters` as `inactive`, or a
paused chapter's move is kept and the active one paused. Settling many positions at once goes through
`decideMainMoves`, which leaves a position alone where a chapter's main line would be paused.

## DO

* Anchor every move number, side to move and annotation colour to the root FEN. Mentally run new
  code against a game that starts from a Black-to-move FEN.
* Refresh the path from `state.position` on every iteration of a loop that mutates the tree.
* Let the chess library decide legality — promotion, en passant, castling including Chess960,
  stalemate versus checkmate — instead of re-implementing the rule ad hoc.
* Rebuild or invalidate derived caches (transposition and board-state maps) wherever the tree is
  mutated or rehydrated.

## DO NOT

* Write a new `fen.split(...)` for position comparison.
* Take `children[0]` or `candidates[0]` as the intended continuation without a defined reason that
  the order is meaningful.
* Rebuild a tree, header set or comment without checking what is silently dropped on the way back:
  non-standard headers, clock and timestamp annotations, NAGs, the starting FEN.

Reviewed by the `review-chess-semantics` lens, which carries the adversarial questions for this
area and treats a violation of the rule above as a blocker.
