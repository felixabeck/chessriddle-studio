# Plan: One repertoire, three views (tree, games, folders)

Status: DIRECTION PLAN, reviewed in six rounds (2026-12-12), every lens APPROVED in its last round.
Felix approved it and its seven user-visible points on 2026-12-12: "Yes to all of this. File
everything like you recommend. I will start the drain later myself." Recorded as d-20261212-05
(Felix's decision) and d-20261212-06 (the technical rules). This file is the durable copy
the package runs load (the working copy under `tasks/plans/` is git-ignored). Raw lens reports
stayed in the planning checkout under `tasks/plans/.reviews-2026-12-12-repertoire-three-views/`;
the Reviews section below carries every issue, its disposition and the verdicts. Base: `91474a196` (master, 2026-12-12).

This plan fixes the contracts and the split into packages. Each package is built later by its own
run, which writes its own detailed plan against the obligations below and has it reviewed again.

## Goal

A repertoire is one kind of thing: a PGN file holding a collection of games. The player looks at it
in three views and switches between them: the opening tree (all games merged), the games exactly as
they were imported or saved, and folders of single lines. Looking at the repertoire never changes
it; changes are made on purpose. Today's split into "chapter repertoires" and "single-tree
repertoires" disappears.

## MANDATE

M1. Felix, 2026-12-12 (first message of the session, verbatim): "In the Google Sheet there are many
numbers still open about repertoire. And the last tab about repertoire description, I'm not sure if
you got this one wrong. It's called repertoirefunktion. This was meant to be the three different
modes. He wanted them all together as a parallel view. So that he could switch between them. That's
actually what he said now at number 38. 38. So I'm not sure what is up to date and what still needs
fixing here but review all of those and give me the next sensible steps." and "Investigate all of
this carefully and give me a recommendation. Are there any open questions that you have? Make a plan
of how to continue."

M2. Felix, 2026-12-12, after the recommendation "one kind of repertoire, stored as a collection of
games as in ChessBase, with three views on it" (verbatim): "Yes, I approve this direction. Make a
final plan, review it with anti-gravity until both you and anti-gravity agree and then present me
the final conclusion with the things you want to build and the way to build them. Whether with hand
over prompts or with a ledger, a drain, you decide this also in the plan." Later the same day: "The
anti-gravity quarter is reached soon. When this happens continue the plan review with Grok."

M3. The friend, WhatsApp 2026-12-12 (pasted by Felix, verbatim): "Modus 1: Die Baumansicht wie sie
gerade implementiert ist mit meinen Verbesserungen die ich ins Doc geschrieben habe passt das
soweit. Modus 2: Dazu kannst du vielleicht mehr sagen. Das ist die Datei Ansicht wie in chessbase.
Alle Dateien die ich importiert oder reingespeichert habe sind genau in dem Zustand zu sehen. Ich
persönlich würde die Ansicht gerne dazu verwenden Teile meines Repertoires, die ich hinzugefügt habe
gesammelt zu löschen und nicht alle einzelnen Züge raussuchen zu müssen. Modus 3: Eine einfache
Ordner Struktur. In jedem Ordner sind einzelne Varianten aufgelistet. Diese Funktion würde ich gerne
für meine Vorbereitungen verwenden. Ein Ordner pro Gegner und dann damit die lernen und trainieren
Funktion nutzen. Diese Option wäre auch für Trainingsdatenbanken mit Aufgaben interessant. Aber das
kann man sich dann anschauen, wenn es grundsätzlich da ist." and "Und zwischen diesen Modi würde ich
gerne hin und her schalten können. Die PGN-Ansicht ist sowieso ursprünglich da gewesen, die
Baum-Ansicht kann er schon generieren, also fehlt nur noch die Ordneransicht und da reicht es
erstmal alles in einen Main-Ordner zu schieben und der User muss dann eh erstmal Ordner anlegen und
Varianten da Reinpacken."

M4. Feedback sheet, open rows of area Repertoire (verbatim):

- Row 33: "In der Vorgabe hatte ich geschrieben, dass ich für die Ansicht des Repertoire 3 Modi
  haben will. Umgesetzt hat er einen, der alles irgendwie mischt. Im Großteil ist es der Modus
  Eröffnungsbaum. Wo sind die anderen 2 Modi?"
- Row 36 (open part): "Zusätzlich will ich in der Notation der Repertoire-Übersicht nicht alle
  vorherigen und zukünftigen Züge aller Varianten sehen. Das verwirrt nur. Ich will nur alle
  gespielten/eingegebenen Züge bis zum aktuellen Zug sehen mit den entsprechenden Kommentaren aus
  der aktuell selektierten Variante. Die aktuel selektiere Variante sollte immer die am häufigsten
  gespielte sein. Das hat auswirkungen auf die Kommentare, weil die ja nicht identisch sind. Der
  Kommentar zu 1.Sf3 kann sich zB je nach Variante ändern. Wenn ich tief in einer Variante drin bin
  und nach oben scrolle will ich auch die Kommentare dieser Variante zu den ersten Zügen sehen."
  The friend on 2026-12-11: "Was ist eigentlich mit 36? Der zweite Teil wäre mir schon ziemlich
  wichtig."
- Row 38: "Ich will zwischen den drei Modi der Repertoire-Ansicht hin und herschalten können. Hat
  den Hintergrund, dass ich im normalen Altag die Eröffnungsbaum-Ansicht haben will, aber wenn ich
  zB ein Kapitel/eine Partie aus dem importierten Repertoire löschen will, brauche ich die
  Partie/Kapitel Ansicht. [...] Jetzt habe ich in der Eröffnungsbaum-Ansicht aber keine Möglichkeit
  die Modelpartien als ganzes zu löschen. Im Original-PGN das ich importiert habe sind diese
  aberextra gruppiert und ich kann sie einfach gesammelt löschen."
- Row 67: "In der Liste meiner Benannten Stellungen will ich die EInträge per Drag & Drop anordnen
  können."
- Row 73: "Ich will in der normalen Repertoireübersicht nicht alle Züge die ich mal eingebe/im Tree
  anklicke sofort ins Repertoire aufnehmen. Manchmal will ich einfach schauen, was ich schon drin
  habe und welche Zugfolgen ich gegen Gegnerzüge spiele und Stand jetzt legt er mir dabei immer
  sofort jeden Zug im Repertoire ab. Änderungen würde ich explizit nur machen, wenn ich PGNs
  importiere, einen Zug lösche, eine Partie aus dem Analysebrett in dem Repertoire speichere oder
  wenn ich auf einen Zug rechtsklicke und sage "Varianten bearbeiten". Dann öffnen sich alle
  Varianten die mit diesem Zug starten in einem Analysebrett als normales PGN mit Variantenbaum.
  Wenn ich mit den änderungen fertig bin, kann ich sagen "Varianten speichern". Ich würde damit
  gerne das reine anschauen/verwalten/nutzen des Repertoires von der Bearbeitung der Varianten
  trennen. Die andere Methode, die ich mir vorstellen könnte wäre ein read/edit toggle. Wenn der auf
  read steht, werden keinen neu eingegeben Züge aufgenommen, sondern nur angezeigt was an der Stelle
  schon drin ist. Wenn er auf edit steht, kann ich wie jetzt alles ändern."

M5. Sheet tab "Repertoire-Funktion", the parts this plan takes over (verbatim): 1.1 "Die
Organisation in Partien/PGN-Files so wie es aktuell gelöst ist."; 1.2 "Die Organisation in Ordnern.
Dabei liegt jede Variante in einem Ordner. [...] Zu jedem Ordner werden Informationen angezeigt (
Wie viele Varianten enthalten, Wie viele daovn gelernt, Wie viele davon zum Training fällig).
[...] In jedem Ordner soll man mehrere Varianten markieren können und die Funktion "Varianten
löschen" [...] Werden Züge auf dem Brett ausgeführt, werden nur noch die Ordner angezigt, die
Varianten mit diesen Zügen enthalten [...] Für die Spaced Repition funktion soll es Möglich sein
Ordner komplett zu lernen und zu trainieren."; 2.1 "können PGNs direkt importiert und dem Repertoire
hinzugefügt werden. Diese werden Standardmäßig als neue Partie innerhalb des Repertoirs angelegt.";
2.2 "Auch dabei werden die Varianten als neue Partie im Repertoire abgelegt".

Not in this mandate: sheet rows 68 (current move outside the visible notation) and 70 (coverage
misses a transposition through the opponent's move). Both are independent defects with traced
causes and go to the ledger as two separate entries (see Route).

## Threat model and non-goals

No adversary. Inputs are the player's own PGN files and names: malformed, very large, written by
other programs, with games from other start positions or the other colour. Environments: Linux,
macOS, Windows. Failure cases in scope: another tab of the same file with unsaved work, the file
changing on disk between read and write (website sync, another program, another device), a crash or
power loss during a write, a restart with unsaved work, a file that exceeds the tab bounds.
Out of scope: two Studio processes on one profile (instance lock), deliberately crafted PGN meant to
defeat the merge, simultaneous editing of one file on two devices beyond what Library sync's
conflict choice already covers.

## Traced premises

Traced 2026-12-12 at `91474a196` (three read-only traces plus own reads). Paths relative to the repo
root.

- T1. A single-tree repertoire is a file of type repertoire with exactly one game tagged
  `[RepertoireLayout "tree"]`; a second game silently makes it a chapter repertoire
  (`src/utils/repertoireLayout.ts:31-41`). Only combining writes the tag
  (`src/components/tabs/combineRepertoireFiles.ts:190`).
- T2. Merging (`createRepertoireMerger`, `src/utils/repertoireImport.ts:493-717`) matches moves by
  the move itself, anchors a game from another start position at the first node with the same board
  state (`:566-577`) or counts it as unplaced, appends a new reply beside existing ones, and on a
  shared move joins comments as `existing + " " + incoming` unless already contained, unions NAGs
  and shapes, and keeps the first position name (`mergeAnnotationsOntoExistingNode`, `:303-386`).
  It enforces `MAX_TREE_NODES` 100,000, `MAX_TREE_DEPTH` 2,048 and `PGN_TEXT_MAX` 10 MiB
  (`src/state/store/tabStorage.ts:63-78`). Nothing records which game a node or comment came from.
- T3. A move played on the board or a database move clicked in the Repertoire table is added to the
  tree at once (`src/state/store/tree.ts:1943-2010`, `RepertoireInfo.tsx:290-303`) and autosaved
  (`autoSaveAtom` defaults to true, `src/state/atoms/preferences.ts:197-200`). `makeMove` on an
  existing child only moves the cursor and does not set `dirty`. The tree store has no read-only
  flag; every undoable edit passes one wrapper (`recordingEditActions`, `tree.ts:1645`; list
  `UNDOABLE_EDITS`, `tree.ts:1567-1598`).
- T4. The notation of a repertoire tab shows the whole tree, or with a focus a plain lead-in line
  followed by the subtree (`buildNotationRows`, `src/components/common/notationRows.ts:937-955`).
  The Repertoire panel, its lists, coverage and the Practice panel work on any repertoire tab's
  tree; the only single-tree gate inside the panel is the Start hint (`RepertoireInfo.tsx:589`).
- T5. A file tab holds one game: `gameOrigin { kind: "file", file, gameNumber }`. The game's `stamp`
  is the SHA-256 of its bytes, kept as `sourceStamp` in the persisted tree; the file's `revision`
  is kept in memory per tab (`src/state/fileFreshness.ts:161-169`). A save writes one game with
  `WriteExpectation` `game {stamp}` after a lossy-source check (`src/utils/tabs.ts:1730-1822`).
- T6. Freshness: one poll per file every 2 s, on focus and after every app write
  (`fileFreshness.ts:430`). A changed revision marks every tab of the file "unverified"; the mounted
  tab re-reads its game: same stamp verifies, a changed stamp reloads a clean tab silently and puts
  a dirty tab into conflict `changed` (`src/components/tabs/FileFreshnessGate.tsx:422-512`). Only
  the active tab is mounted (`src/components/tabs/BoardsPage.tsx:23-24,82`).
- T7. Native PGN writes change one byte range per call (`PgnMutation`, `src-tauri/src/pgn.rs:2376`;
  `commit_pgn_mutation`, `:3085`) and replace the file atomically (temp file, fsync, rename, parent
  fsync). `transform_file_core` (`pgn.rs:2456`, crate-private) rewrites a whole file atomically
  under an expected revision. No renderer-facing command changes several games in one call. Every
  mutation captures a version first (throttled, `capture_pgn_version`, `pgn.rs:2171`). Deleting a
  game from the board's game list has no blocking-tab check
  (`src/components/panels/info/GameSelectorAccordion.tsx:212`).
- T8. Practice progress is stored natively per `(fileId, game)` (`PracticeDeckIdentity`,
  `src-tauri/src/practice.rs:157-160`). A per-file deck map turns a game ordinal into a stable deck
  number and is journalled against game reorder and delete (`practice.rs:44-54`, `:627-657`,
  `:814-849`); a negative ordinal is refused (`:884-893`); version capture and restore copy the map
  and the decks (`:1884-2030`). A card's key is the board state (`getBoardState`, first four FEN
  fields, en passant only when a capture is legal, `src/utils/treeReducer.ts:766-790`). Sessions
  accept an explicit key set (`usePracticeSession.ts:540-560`). `syncDeck` drops a card that is in
  no scope of the tab's tree unless another open tab of the same `(file, game)` retains it
  (`src/components/files/opening.ts:224-287`).
- T9. Readers that assume one deck per game: Library and Home due counts
  (`src/components/library/useLibraryDueCounts.ts:57-213`), timed runs
  (`src/components/panels/practice/runPlanner.ts:105-127`, `TimedRunOwner.tsx:432`), opponent
  preparation runs (`src/utils/preparationRun.ts:56-273`), the Coach's practice figures
  (`src/utils/coach/personalToolHandlers.ts:128-158`). Combining already folds several decks into
  one, latest review wins, review logs not copied (`src/utils/repertoireCombine.ts:290-317`).
- T10. The repertoire index holds every file's chapters and nodes
  (`src/state/repertoireIndex.ts:53-113`, bounds 50 files, 2,000 games, 32 MB, 300,000 entries).
  Game review, opponent preparation and "Show in repertoire" deduplicate positions across chapters;
  the Coach overview sums nodes per chapter, the Coach context fills its game slots per chapter, and
  the preparation timed run makes one candidate per chapter for the same position. The open
  variation rule skips another chapter's occurrence reached by the same moves from the same root
  (`src/state/transpositionTarget.ts:56-97`), so a one-move side line counts as open even when
  another chapter continues it in the same move order.
- T11. The Library card of a tree file lists named positions and no games; a chapter repertoire's
  card lists games with sections and drag reorder (`src/components/files/FileCard.tsx:134-152,
  396-424`). No multi-select delete of games exists. Named positions are listed in tree order; no
  user order is stored (`src/utils/namedPositionNesting.ts:31-140`).
- T12. Library sync treats the PGN as opaque bytes and depends neither on the layout tag nor on the
  number of games (`src-tauri/src/library_sync/`); limits 5 MB and 5,000 games per file.
- T13. "Lines from here" lists every line below the current position, opens a line as an unsaved
  copy and deletes selected lines as one undoable edit (`src/utils/repertoireLines.ts:23-202`,
  `RepertoireLinesList.tsx:103-137`).

- T14. Uses of the kind helpers outside tests: `src/state/repertoireIndex.ts:304-308` (stores the
  tag), `src/utils/openFile.ts:47-67` (reopening activates the tab),
  `src/components/boards/useSingleTreeTab.ts` with `BoardAnalysis.tsx:416-417,693` (no "Add game"),
  `RepertoireInfo.tsx:214-218,589` (no Start hint), `src/components/files/repertoireColor.ts:75-137`
  (second game refused, lines target), `src/components/boards/NewGameButton.tsx:27-28`,
  `src/utils/tabs.ts:1386` ("Save to file" refused),
  `src/components/tabs/AddLinesToRepertoireModal.tsx:107-139`, `FileCard.tsx:134-152,307-321`,
  `src/utils/opponentPreparation.ts:200-215,295-301` (line titles),
  `combineRepertoireFiles.ts:34,190`.
- T15. Readers of the tab origin union: `src/state/workspaceTypes.ts:83-97` (schema),
  `src/state/pathOwners.ts:197-224` (capability ids kept at startup for `file`, `temp_file`,
  `fileDraft`), `src/utils/tabs.ts:183-203` (sidecar patch), `src/utils/tabFiles.ts` (helpers; 32
  files use them), `src/state/fileFreshness.ts:435-446` (poll), `src/state/quitSave.ts`,
  `src/state/quitGate.ts:178`, `FileFreshnessGate.tsx` (gate choice), and readers that test the kind
  directly: `src/state/coachGameTabs.ts:40-67` (tabs with unsaved work per game, for the Coach's
  writes), `src/components/tabs/BoardTab.tsx:126-128`, `src/components/panels/info/FileInfo.tsx:55`,
  `isCurrentOriginDestination` (`src/utils/tabs.ts:1062-1065`), and the next-game and previous-game
  steps (`src/components/boards/FileChapterSwitch.tsx:432-443`). The persisted tree holds one
  `sourceStamp` (64 hex characters) and no file revision.
- T16. Further deck readers: the Coach's review results read epochs and review pages per chapter
  (`src/utils/coach/personalToolHandlers.ts:460-536`); startup capability retention reads the deck
  inventory (`src/state/pathOwners.ts:329-366`); timed-run weights load one game
  (`src/components/panels/practice/prepareTimedRun.ts:46-90`,
  `TrainOpeningsPopover.tsx:120-165`); combining reads per-game decks and writes game 0
  (`combineRepertoireFiles.ts:213,244-267`); the legacy browser-storage migration is per
  `(file, game)` (`src/state/practiceStorage.ts:681-725`); deck sync keeps a whole deck when a tab
  of the same game cannot be inspected (`retainedPositions.ts:10-53`).
- T17. `transform_file_core` commits with no per-game expectation over the whole file and does not
  rescan the assembled result (`src-tauri/src/pgn.rs:2608`); the single-game paths guard a range
  holding several games (`refuse_multi_game_range`, `pgn.rs:3141-3143`), the byte-order mark and
  the separators (`edit_existing`, `pgn.rs:1842-1872`), and reordering rescans its result
  (`validate_move_boundaries`, `pgn.rs:3463-3464`). Per-game limit 10 MiB, line limit 1 MiB
  (`pgn.rs:225-227`). Deleting the only game of a file is possible today
  (`src/components/panels/info/GameSelector.tsx:482`).
- T18. `makeMove` on an existing continuation can still adjudicate the result and set the unsaved
  flag (`src/state/store/tree.ts:1960-1981`). A game's Start mark is a child-index path into its
  own tree (`src/utils/chess.ts:821,937`).
- T19. A missing colour reads as white everywhere a single game is asked: `headers.orientation ||
  "white"` in the panels and practice (`RepertoireInfo.tsx:203`, `useDeckSync.ts:87,132`) and
  `chapterOrientation` for the index readers (`src/utils/opponentPreparation.ts:118`).
  `sharedChapterColor` is `null` when no chapter has a colour or two disagree
  (`src/components/files/repertoireColor.ts:25-34`); the colour notice lists only files with
  uncoloured chapters and never one whose chapters are all coloured and disagree
  (`RepertoireColorNotice.tsx:31-44`). `resolvePracticeCard` finds a card only among the tab's own
  cards under the tab's colour and Start (`src/components/files/opening.ts:65-77`).

## Approach

Every obligation ends with its proof: the level, and one assertion that fails when the obligation
is reverted.

### O1. One kind of repertoire

Every file of type repertoire is a collection of games and has all three views. Behaviour never
depends on the `RepertoireLayout` tag or on the number of games; the tag stays in existing files
untouched and is no longer written. Every use of the kind helpers goes (T14): a second game, "New
game" and "Save to file" are allowed for every repertoire, opponent preparation titles a line by
its nearest named position and else by its game's title, and the Library card shows the named
positions and the games. Existing single-tree files work unchanged as a repertoire with one game;
existing chapter repertoires gain the tree and folder views without a conversion.

Proof: component tests per former gate (a second game is accepted in a file carrying the tag; the
card of a one-game file with the tag lists its game). The existing single-tree e2e spec and the
`--repertoire-combine` real-app scenario are rewritten in package C to assert that a file with the
tag opens and saves unchanged and that no write adds the tag.

### O2. The repertoire document

For a repertoire file the renderer builds its document: the file's games as read from disk at one
file revision, and the merge of the games that are part of the tree, in file order, by the existing
merge rules for moves and annotations (T2).

A game is usable when it can be read and rewritten without loss (no unparseable text, no move the
parser had to skip, no content the tree cannot keep, within the read bounds). Colour and start
position are decided among usable games only.

The repertoire's colour is one value per file and always defined: the colour the usable coloured
games carry; when they carry both colours, the one more of them carry, white on a tie; when none
carries a colour, or the file has no usable game, white (today's reading of a missing colour,
T19). A game without a colour has the repertoire's colour, in the tree and in its own tab alike.
Everything that asks for a file's or a game's colour uses this value: the tree, the practice cards
(O8), the colour given to a new game, the default colour of Combine over the chosen files, the
readers of the repertoire index (game review, opponent preparation, the Coach, "Show in
repertoire"), and the suggestion of the existing colour notices, which keep offering to write the
colour into games that lack one; the tree does not wait for them.

The tree's colour is the repertoire's colour. Its start position is decided among the usable games
of that colour, compared as the board state (the position key of T8): the standard position when
one of them starts there, otherwise the one position all of them start from. When they start from
different positions and none is the standard one, no tree is built and the tab says so. A file
with no usable game of that colour gives an empty tree at the standard position.

A game is part of the tree when it is usable and has the tree's colour and start position. Every other game (another start position, the other colour, unparseable,
over a read bound, holding content a rewrite would lose) is listed with its reason, shown as such
in the games view, contributes no move to the tree, and is never touched by a tree save; one bad
game never fails the document. For every merged node the document records which games contain it
(membership).

Bounds: at most 2,000 games and 32 MB of game text per document (the repertoire index's bounds,
T10), applied while the games are read so that nothing beyond them is loaded, and the tab bounds
for the merged tree (T2). In every "no tree" case (a bound, differing start positions) the tree tab
stays usable: it says why there is no tree and offers the games view, so
the player can remove games. A file that cannot be read at all gives the existing "unavailable"
state.

Owner: one document per file, held while a tree tab, a practice sync or the Library card of the
selected file uses it, rebuilt when the file revision changes, released when the last user goes.
Parsed games are kept by stamp inside it, so a rebuild parses only changed games.

Proof: unit tests of the builder (a file with a game of the other colour, one from another start
position and one unparseable game yields a tree that holds none of their moves and three listed
reasons; a start position differing only in its move counters is the same start; a game without a
colour joins a black file's tree as black; three black games and one white game give a black tree
that lists the white game, and its cards are black's moves; one white and one black game give a
white tree; a file whose games carry no colour gives a white tree; a file without games gives an
empty tree; two white games from the same non-standard position give a tree at that position; two
from different non-standard positions give no tree; a game with an illegal move, and one holding
content a rewrite would lose, take part neither in the colour nor in the start position (one white
game from a non-standard position beside such a standard game gives a tree at the non-standard
position; one usable white game beside two unusable black games gives a white tree); a file whose
games are all unusable gives an empty tree, not the "no tree" state; component tests assert that in
a file of three black games, one white game and one game without a colour the colour notice
suggests black, the uncoloured game's own tab asks black's moves, a new game is created black, and
the game-review comparison reads the uncoloured game as black; 2,001 games, and game text of 32 MB plus one byte, stop the read and give no tree); a
component test counting parses asserts that a rebuild after one game changed parses one game.

### O3. Read and Edit

The tree tab opens in Read. In Read the repertoire changes only through a command that names the
change: delete a move or lines, import a PGN, add lines from a board, name or rename a position,
move lines to a folder, reorder named positions, and undo or redo of these. Playing a move,
clicking a move in a table, drawing on the board, the Annotate panel, promoting a variation and
every other edit action do not change it. This is enforced in the tree store by an allow-list of
actions, not per control; controls that cannot act in Read are disabled with the reason. In Read,
the move actions only move the cursor to an existing continuation: they create no node, adjudicate
no result and never mark the tab unsaved. A move that is not in the repertoire is not played; a
notice says so and offers "Add this move", which switches to Edit and plays it.

A command in Read saves at once, whatever the autosave setting. When that save is refused, blocked
or fails before anything was written, the change is taken back in the tab and the reason is shown.
When the outcome of the write is uncertain, nothing is taken back and the tab follows the existing
handling of an uncertain write (O5). Otherwise a tab in Read holds no unsaved changes.

Edit is today's behaviour, including autosave. "Edit lines from here" in a move's menu switches to
Edit and focuses the notation on that move's part (the existing focus). "Done" saves if needed and
returns to Read; when the save does not succeed the tab stays in Edit with the reason shown. The
mode is per tab and not persisted: a tab opens in Read, a tab restored with unsaved changes opens
in Edit. "Mark as start" and the game headers are not offered in the tree tab (O8). Game tabs are
ordinary boards without this mode.

Proof: store tests that call every undoable action in Read and assert the document, the unsaved
flag and the history are unchanged for each one outside the allow-list (fails when the guard is
removed while controls stay disabled); a component test of a failed command save asserting the
change is gone and the reason shown, one of a command whose write outcome is uncertain asserting
the change is kept and the tab unverified, and one of a failed "Done" asserting the tab is still in
Edit with its changes; a Playwright spec: play an unknown move in Read, see the notice, "Add this move",
reload, the move is there.

### O4. Line notation in Read

In Read the notation shows only the moves from the start to the current move, with their comments,
no side lines and no later moves; Edit shows the tree as today. Where the document has several
games, a move on the line shows the comment of the current line's game: the first game, in file
order, that contains the current move; for a move that game does not contain, the merged comment.
With several continuations and no practice drill running, the right arrow follows the move played
most often in the reference database when its figures are loaded, else the first move (assumption
A1); during a drill the arrow keeps today's rule.

Proof: unit tests of the row builder (Read rows of a tree with side lines hold exactly the path);
a Playwright snapshot of a repertoire in Read replacing today's whole-tree default snapshot of the
focus spec; a component test with two games commenting 1.Nf3 differently, the cursor on a later
move only the second game contains, asserts the second game's comment at 1.Nf3; store tests assert
that without a drill the arrow goes to the continuation with the most games in loaded figures
although it is not the first, and that during a drill it follows the drill's path.

### O5. Saving the tree back into the games

A save of the tree tab writes exactly the games the edit touches and leaves every other game
byte-identical. With T the merge of the games on disk and T' the edited tree:

1. A node of T' that existed in T stays in the games that contained it. A removed node disappears
   from every game that contained it. A game left without moves is deleted, unless it is the last
   game that is part of the tree; that one stays as an empty game.
2. A new node goes into one game: the last game, in file order, that contains its parent; a new
   node under a new node follows its parent. In a tree without games the first new move creates
   the first game.
3. Every annotation of a node that the merge reads (T2: comments, symbols, drawings, diagram mark,
   clock and other commands, evaluation, position name, Coach comment and marks, folder and order
   marks) and that differs between T and T' is written with its new value into every game that
   contains the node. An annotation that did not change keeps each game's own text.
4. Child order stays each game's own. The tree tab refuses, with the reason, a reorder that the
   games' own orders cannot produce (the moves belong to different games); nothing is written.
5. A touched game's Start mark is kept on the same move: it is re-anchored by move sequence after
   the write and removed when its move is gone.
6. Invariant, tested as a property over generated games and edit sequences on real PGN text
   (non-standard tags, CRLF, a byte-order mark, brackets inside comments): parsing and merging the
   written games yields T' (same moves, same order, same merged annotations), every game the edit
   did not touch is byte-identical, and games that are not part of the tree are byte-identical.

A save reads the file again and decides: the games are no longer the ones the tab was built from →
conflict (O7); a touched game has an open tab with unsaved work → blocked, naming the tab; a
touched game holds content a rewrite would lose, or the result exceeds a bound → refused with the
reason. In these cases nothing is written and the tab keeps its work; a blocked save is tried again
on the next edit or user save, a refused one only after the player changed something; the same
reason is shown once, not per edit. A write whose outcome is uncertain follows the existing mapping
for a file tab (T5): the tab becomes unverified and reconciles, it is not retried blindly.

Proof: the property test of rule 6, which also asserts that no game gains a move that existed in T
(fails when a new node goes into the first instead of the last game, and when sibling moves are
copied into a game to produce an order); a unit test of rule 4 (promoting a move of the second
game above one of the first is refused and issues no write); a test on the written PGN text of
rule 5 (the Start mark names the same move sequence after a write that shifts indices, and is
absent when its move was deleted); unit tests of the four refusal paths asserting no write call.

### O6. One atomic file change per save

A tree save, a multi-game delete and an import of several games each reach the file as one native
command that replaces, deletes and appends games in one atomic replacement, pinned to the file
revision it was computed from. It keeps the guarantees of today's PGN writes: operation lease, edit
lock, version capture, typed errors, the practice journal for per-game decks, refusal for sources
of a linked collection and for a range holding several games. Every replacement and appended text
must scan as exactly one game within the per-game size and line limits; the assembled file is
scanned before it replaces the original and must hold exactly the expected games, keeping a
byte-order mark and the separators between games; otherwise nothing is replaced and a typed error
names the game. The renderer uses no sequence of single-game writes for these three operations.

Proof: native tests (a batch with a text holding two games, an unclosed comment, a line over the
limit or a stale revision replaces nothing; a file with a byte-order mark and CRLF keeps both; a
crash injected before the rename leaves the original; the file's practice deck is intact after a
batch that deletes and replaces games); renderer tests asserting that a tree save
touching three games, a five-game delete and a three-game import each issue one batch command and
no single-game write.

### O7. Freshness, tabs and restore

The tree tab is a new kind of tab origin naming the file, handled by every reader of the origin
(T15): its file capability is kept at startup, the freshness poll and the file gate cover it, the
quit gate and the Coach's check for unsaved tabs count it as unsaved work on every game of its
file, it is a save destination of its file and shows as a file tab with the file's current number
of games, and it is not one of the games the next-game and previous-game steps move through. It
persists the tree and one stamp of the document it was built from (the digest of its games'
stamps, in file order) in the existing stamp field.

The tree tab is fresh when the file's games are the ones it was built from. After a change on disk
a clean tree tab rebuilds and keeps its place by move sequence; a dirty one enters the existing
conflict state and offers reloading from disk or saving its tree as a new PGN file; it is never
overwritten and never reloaded without the player's choice. A file that disappeared or became
unreadable gives the existing unavailable state with the reason; a file that no longer yields a
tree (O2) puts a clean tree tab into the "no tree" state and a dirty one into the conflict state.
A game tab
keeps today's rules. Writes that delete games shift the game numbers of open tabs through the
existing rebind.

Showing a position (from the Library, a named position, the Coach, a line of opponent preparation)
goes to the file's one tree tab, activating it when it exists, when the position is in the tree; a
position only in a game outside the tree, and opening one game, go to a game tab. Opening a tab to
train a card (timed run, preparation run, a due count) follows O8's rule instead: the tab in which
that position is a card. A
tab restored from before this change stays a game tab when it holds unsaved work; a clean restored
tab on the only game of a repertoire file is reopened as that file's tree tab.

Proof: Playwright specs with two tabs and a reload (a game tab saves, the clean tree tab shows the
new move; a dirty tree tab shows the conflict panel and keeps its tree; after a reload a dirty tree
tab is restored in Edit and saves; a tree tab whose file grew past a bound shows the reason and
the games view after a reload); a startup test asserting a restored tree tab's file capability is
retained; a test asserting the Coach's busy check reports a dirty tree tab for a game of its file;
a test asserting the next-game step leaves a tree tab alone; a test asserting "Save to file" from
another board offers and accepts the file of an open tree tab, and that the tree tab's game count
follows a game added to its file; unit tests of the restore rule for
old tabs.

### O8. One practice deck per repertoire file

Practice progress of a repertoire file lives in one deck addressed by the file, not by a game. Game
reorder and delete leave it alone; version capture and restore include it; the inventory lists it,
told apart from per-game decks, and every reader of the inventory handles both (T9, T16).

Its cards are the union of every game's cards, each game under its own colour (the repertoire's
colour where it carries none, O2) and Start mark, one card per position, whether or not the game is
part of the tree. The tree tab has no Start mark of
its own. A card leaves the deck only when its position is a card in no game of the file, counting
the unsaved trees of open tabs; when any game of the file cannot be read or parsed, or any open tab
of the file cannot be inspected, no card is removed.

A card is trained in a tab that can ask it: the tree tab when the position is a card of the merged
tree under the repertoire's colour, else the first game in which it is a card under that game's own
colour and Start mark. Until package C adds the tree tab, every card is routed to such a game; a
timed run and a preparation run group their cards by that tab.
Reach weights are computed on the merged tree. Reset always resets the whole file's deck and says
so.

The file deck is created by one native step from the file's per-game decks: for each position the
most recently reviewed card wins. The step is atomic, runs once the legacy browser-storage
migration of that file is complete, and refuses with the existing typed anomaly when the inventory
reports any anomaly for one of the file's per-game decks (every kind the inventory knows: orphan
shard, damaged, unreadable, identity mismatch, not a regular file, stranded migration), leaving practice of that file on the existing repair path.
The per-game decks stay on disk. At startup the renderer runs the step file by file for every
repertoire file of the inventory: each file's due count appears when its step has ended, a file
whose step failed shows the existing practice-problem state instead of a count, one file's failure
never holds back another's, and the pass ends when the workspace changes or the app quits; a
result that arrives after the workspace changed is not shown (results carry the workspace and the file they were
started for, and only the result of a file's latest step is used).

Readers moved to the file deck in the same package: tab deck identity, Library and Home due counts,
the train-openings popover and timed runs, opponent preparation runs, the Coach's practice figures
and its review results (per file from then on), Combine's reading of source decks and writing of
the new file's deck, startup capability retention. Review history shown in the Logs and reported
by the Coach starts with the file deck.

Proof: native tests (the file deck survives a game delete and a reorder, is captured and restored
with a version, is refused for each anomaly kind of a source deck, and an interrupted creation
leaves no file deck); a committed fixture of a three-game file with overlapping positions and per-game decks,
asserting after the step: one card per distinct position, each with the most recent schedule, the
per-game decks unchanged, a second run changing nothing; a component test opening one game tab of
that file and asserting no card of the other games is dropped (fails when sync prunes by the tab's
tree); a component test of a timed run over a white game and a black game sharing their first
moves, asserting each card is presented in a tab of its own colour; a test asserting the Home due
count of a repertoire that was never opened equals its fixture's due cards after startup, and that
a file whose step failed shows the problem state while the others show counts; a test asserting
Reset from a game tab empties the cards of the other games too; a component test asserting Combine
writes the carried cards into the new file's deck (package B); a test delivering a file's result
after the workspace changed asserts the new workspace shows no count from it, and one delivering
an earlier step's result for a file after a later step of the same file asserts the later one
stands; in package C, tests
asserting that a card of the merged tree opens the tree tab and that a card of a black game whose
position also stands in a white tree opens that game's tab.

### O9. Games view; adding lines creates games

The repertoire tab has a view switch: Tree, Games, Folders; the chosen view is per tab, kept while
the tab lives and not persisted. Games is the existing game list component (titles, sections, drag
reorder), extended to select several, to mark games that are not part of the tree with the reason,
and to delete the selection in one step (O6) after a confirmation naming the count; the board's
existing game list uses the same delete path. Opening a game opens it in its own tab.

Delete, reorder and import from this view are refused, naming the tab, while the tree tab holds
unsaved changes or a game they touch has a tab with unsaved work. An uncertain outcome follows the
existing handling of a game delete. Deleting every game is allowed, as deleting the only game is
today.

"Import PGN" adds every imported game as its own game, in one step; a game that cannot be read is
left out and named in the report, and nothing is written when the result would exceed a bound.
Creating a repertoire from a PGN keeps the PGN's games in the same way instead of merging them,
under O13's rule for a new file.
"Add lines to a repertoire…" adds the board as a new game; merging into a chosen game is removed.

Proof: component tests (multi-select delete issues one batch; refusal while the tree tab is dirty;
import of three games of which one is malformed adds two and reports one; a repertoire created
from a PGN with three games holds three games); a Playwright spec:
import a PGN with model games, switch to Games, select and delete them, switch to Tree, their moves
are gone and the rest is unchanged; the `--repertoire-lists` real-app scenario extended to a file
with 60 games. The Add-lines assertions of the existing single-tree e2e spec move to the
new-game contract in package D.

### O10. Folder view

Folders is the existing lines list ("Lines from here") grouped by folder: the lines below the
current board position, starting with one folder "Main" for every line without a folder. Each
folder shows its number of lines, how many are learned (every card position on the line reviewed)
and how many are due. Lines are selected, moved to a folder that exists or is named on the spot,
deleted, opened and trained; a folder is trained as the set of card positions on its lines, asked
by the existing practice rules. A line is in exactly one folder. Membership is a mark in the PGN on
a node: it covers every line through that node unless a deeper mark says otherwise, so a line added
later lands in the folder of the line it branches from. A folder exists while a line is in it;
there is no folder list and no empty folder. A folder name is 1 to 80 characters, not "Main", and
is stored encoded like a position name; an unreadable or repeated mark in a file is ignored and
the line counts as Main.

Proof: unit tests of the grouping (a mark on a node covers both lines below it, a deeper mark wins,
a malformed mark falls back to Main); a component test moving two lines to a new folder asserts one
save and the folder's counts; a Playwright spec: create a folder from two lines, train it, only
its positions are asked.

### O11. Order of named positions (row 67)

Entries of the named-position list are dragged among their siblings. The order is stored as a mark
in the PGN beside the name and applies wherever the list is shown. Entries without a stored order
keep tree order after the ordered ones; an unreadable order mark is ignored.

Proof: unit tests of the ordering; a Playwright spec: drag an entry, reload, the order holds in the
panel and on the Library card.

### O12. Readers of repertoire files under overlap

With imports kept as games, the same opening moves occur in many games. The Coach overview and
context count and choose by position, not by game; the open-variation rule treats a continuation
in another game of the same colour as a continuation also when it is reached by the same moves.

Proof: unit tests with two games sharing their first ten moves (the overview counts each position
once; a one-move side line continued in the other game is not open, and stays open when the other
game has the other colour).

### O13. Combine

"Combine into one repertoire…" creates a new repertoire whose games are the chosen files' chapters,
in order, with one section per source file, still skipping chapters of the other colour (its
default colour is O2's rule applied to the games of the chosen files), and
carries practice progress into the new file's deck. It merges nothing and names nothing; chapter
titles stay the games' titles. The originals stay unchanged. The new file, like one created from a
PGN (O9), is assembled within the document bounds of O2 (2,000 games, 32 MB, counted while
assembling) and is only kept when it scans to exactly the games written, each within the per-game
limits; otherwise nothing is created and a typed error names the game at which the scan differs. Its other failures stay as today: an unreadable source or a result
over a bound creates nothing; when the file was created but its progress could not be written, the
file is kept and the report says so.

Proof: the `--repertoire-combine` real-app scenario asserts the new file's game count equals the
chapters taken, no tag, no position name that the sources did not hold, the originals' bytes, and
the carried deck in the file deck; a test combining a source whose last game ends without a line
break with a second source asserts both games are separate in the new file; a test in which the
scan of the new file yields another number of games than written asserts no file remains and the
error names the game, for Combine and for a repertoire created from a PGN; a test
with sources of 32 MB plus one byte in sum asserts nothing is created.

### O14. Text

Each package updates the Guide topic `repertoires.md` in all its languages, the release notes and
the user-facing strings for what it changes.

Proof: the Guide translation hash check and `pnpm i18n:extract` leave no difference.

### O15. Verification levels

Each obligation's proof above is part of its package. Real-app runs (`pnpm verify:app`): packages A
and F extend the existing single-game `--repertoire-scale` scenario; from package C on, a generated
repertoire of at least 6,000 moves in at least 60 games is opened as a tree, edited, saved and
restarted. Runtime proof on Windows and macOS comes from CI for the native packages B and C; local
runs prove Linux. A run on a copy of Felix's own repertoire folders is an additional manual check
after packages B and C, not a gate.

## Decisions and trade-offs

- D1 (Felix, M2): games are the stored truth; the tree and the folders are views.
- D2 (agent): editing happens in the tree tab itself through Read and Edit, not on a separate board
  that is synchronised back. One document and one save rule serve the friend's toggle and his
  "Varianten bearbeiten"; a second kind of tab is avoided. Precedent: Felix chose one board tab over
  a separate window on 2026-12-01.
- D3 (agent): explicit commands work in Read (row 73 lists them) and save at once; drawing,
  annotating and promoting count as editing.
- D4 (agent): one practice deck per file. Keeping decks per game would count and ask the same
  position once per game as soon as imports stay games.
- D5 (agent): folders are marks on nodes with inheritance, without a stored folder list. A file-level
  list has no safe home in a multi-game PGN, and the sidecar is not synced.
- D6 (agent): a move order across games is not editable in the tree; it follows the order of the
  games. Round 1 showed that producing such an order needs helper moves copied into another game,
  which then misattribute comments and survive the deletion of their game.
- D7 (agent): no learn mode beside practice (decided 2026-12-01, D2 of the single-tree plan);
  "lernen und trainieren" is today's practice with new and due cards.
- D8 (agent): only games from the tree's start position are part of the tree. Placing a game from
  another start position inside the tree, as combining does today, makes its place depend on the
  order of other games' lines.
- D9 (agent): Read shows the line only, without a switch to the whole tree; the whole tree is Edit.
- D10 (agent): Combine keeps the chapters as games and no longer names positions from chapter
  titles; "Add lines" only adds a new game.
- D11 (agent): one colour per repertoire by majority, white on a tie (O2). It replaces the
  "shared colour or none" of d-20261128-08 for files whose games disagree; a game added to such a
  file now gets the repertoire's colour instead of none. For files whose coloured games agree,
  nothing changes.

## Risks / open questions

- R1. O5 writes into the player's files; a wrong rule loses moves. Mitigation: the property test,
  the revision pin, the version capture before every write, the lossy-source refusal, O6's scan
  before replacement.
- R2. O8 moves practice progress; a wrong step loses schedules. Mitigation: per-game decks stay on
  disk, the step is atomic and repeatable, the fixture of O8.
- R3. Speed: a save rebuilds the document; O2 keeps parsed games by stamp and its proof asserts it.
- R4. Review history in the Logs and in the Coach's results restarts for existing repertoires (O8).
- R5. Known limit kept: a position reached by two move orders is asked where it comes first in the
  tree (d-20261201-15), and only the replies stored there count (d-20261202-79); a folder holding
  only the second move order is still asked at the first.
- A1. Meaning of "die am häufigsten gespielte" (row 36): confirmed by the friend on 2026-12-12
  ("Ja. Und immer den entsprechenden Kommentar aus dieser Variante anzeigt."); O4 is built as
  written. His answers on the games view, the folders and row 73 also match the plan and are
  recorded on f-20261212-11, f-20261212-07 and f-20261212-06.
- Q1 to Q7, answered by Felix on 2026-12-12 with "Yes to all of this" (what users see): Read as the default for every tree tab; no drawing,
  annotating or promoting in Read; line notation in Read without a switch; opening any repertoire
  file goes to its tree tab; one deck per file with the Logs restarting; "Add lines" only as a new
  game; Combine without position names and games from another start position outside the tree.

## Not part of this task

- Rows 68 and 70 (separate ledger entries).
- A separate learn mode; Chessable-style replay of whole lines; subfolders; empty folders; a line
  in several folders; folders across repertoire files.
- Showing a move that is not in the repertoire on the board in Read without adding it (a preview
  that is no tree node does not exist on the main board).
- Changing the order of moves that belong to different games from the tree tab; a Start mark for
  the tree; placing games from another start position inside the tree.
- Converting existing files, splitting a file into several, trash for originals.
- Changes to the website, to Library sync, to coverage figures, to the statistics store, to the
  practice rules for transposed positions.
- Training databases with exercises (M3: "wenn es grundsätzlich da ist").

## Route

Ledger entries built by the drain, one after the other, each as its own `build` run that loads this
plan's durable copy (`tasks/handoffs/2026-12-12-repertoire-three-views.md`, committed when the
entries are filed) and writes and reviews its own detailed plan. Each closing run releases the next
entry. Not handover prompts: the packages are sequential, each needs the full gates and an
independent review, and the drain does that without Felix starting sessions. Rows 68 and 70 are two
ordinary entries, pickable at once.

## Phases

Each package is one ledger entry of entry type `build`. Proof for every package: the proofs of its
obligations, its tests through the push skill's related-tests command, `pnpm checks:pre-review`,
then the push gates.

- Package A — Read and Edit, line notation (rows 73, 36 view part). O3 and O4 on today's
  single-tree tabs, O14: commands in Read save through today's single-game save, and O4's sentence
  about several games does not apply yet. Renderer only: tree store, Board, Repertoire panel, notation rows, move menu.
  Pickable at once.
- Package F — Order of named positions (row 67). O11, O14. Renderer only. After A.
- Package B — One practice deck per file. O8 with every reader it names, O2 without the per-node
  record of which games contain a node (the repertoire's colour, which games are part of the tree,
  their merge, bounds, owner), O14. Native practice store and its commands,
  renderer practice, Library and Home counts, timed runs, preparation runs, Coach figures and
  results, Combine's deck handling. Sensitive: persistence, IPC, user data. After F.
- Package C — The tree tab for every repertoire. O1, the rest of O2, O5, O6, O7, O8's routing to
  the tree tab, O9's view switch with the existing game list (open, reorder, sections) and its
  refusal rule for unsaved tabs, O13 and the same rule for a repertoire created from a PGN, O3 on
  the tree tab of every repertoire (commands save through O5), O14. Native PGN command, tab origin and save path, freshness, open
  routing, removal of the kind split. Sensitive: persistence, concurrency, IPC, PGN index. After B.
- Package D — Games view complete and lines as games (rows 38, 33, 36 comment part). The rest of
  O9, the several-games sentence of O4, O12, O14. After C.
- Package E — Folder view. O10, O14. After D.

Releases are Felix's separate orders; sensible points are after A and F (with rows 68 and 70), after
D, and after E.

## Carried to diff review

- CR-1 (package C, O13): a test in which three black source files and one white source file are
  chosen asserts that Combine's default colour is black.
- CR-2 (package C, O2): a test in which a file holds two unusable black games and one usable game
  without a colour asserts that the index readers read that game as white, as the tree does.

## Reviews

Raw reports: `tasks/plans/.reviews-2026-12-12-repertoire-three-views/r<N>/`. Locate ran as three
read-only traces on Claude (to keep the anti-gravity quota for the lenses); the orchestrator plans
and arbitrates in one context.

### Round 1 (2026-12-12, agy, 11 lenses: plan, minimalism, correctness, error-handling, tests, chess-semantics, persisted-state, pgn-index, ipc-contract, platform-semantics, tauri-security)

Verdicts: REVISE ×9, APPROVED ×2 (platform-semantics, tauri-security). 31 distinct issues, all
adopted as Fix (30 plan-level, 1 nit). Evidence for each is the reviewer's cited path:line, checked
against the traces T1 to T18.

| ID | Lens(es) | Claim | Disposition and correction (revision r2) |
| --- | --- | --- | --- |
| P1 | plan, correctness | Package B before C leaves timed runs unable to present cards of other games | Fix: O8 routing rule (first game holding the position until C) |
| P2 | plan, correctness, ipc-contract | Combine reads per-game decks and writes game 0 across B and C; writes the tag in C | Fix: Combine's deck handling in O8 and package B; O13 moved to package C |
| P3 | plan, ipc-contract | Coach review results read per-chapter epochs and review pages | Fix: named in O8, T16 |
| P4 | plan | Kind-helper consumers opponentPreparation and NewGameButton unaddressed | Fix: O1 covers every use, T14 |
| P5 | plan | O8: due counts before first open, reach weights, Reset undefined | Fix: O8 (step run for every file of the inventory, weights on the merged tree, Reset whole file) |
| P6 | plan, correctness, chess-semantics | O5 rule 3 omits annotation fields and headers; empty-tree-games edge | Fix: O5 rule 3 by the merge's field set, rule 1 "last game of the tree", rule 2; headers and Start not offered in the tree tab (O3) |
| P7 | plan | Store allow-list does not match makeMove (adjudicates, sets unsaved) and undo | Fix: O3 states the Read behaviour of the move actions and of undo/redo, T18 |
| P8 | plan | Source of the Library card's named positions for several games | Fix: O2 names the card as a user of the document |
| P9 | plan | nit: wrong path of ImportIntoRepertoireModal in the prompt's FILES | Fix (prompt) |
| M1 | minimalism | Read-mode whole-tree switch and its preference are outside the mandate | Fix: dropped (O4, D9); package A no longer touches preferences |
| M2 | minimalism | "Add lines" merge-into-game branch is outside the mandate | Fix: removed (O9, D10) |
| M3 | minimalism | Combine keeps merge-only naming of positions | Fix: Combine names nothing (O13, D10) |
| M4 | minimalism | Games and Folder views risk second copies of the game list and the lines list | Fix: O9 and O10 extend the existing components; one delete path |
| C2 | correctness | File deck versus games outside the tree; outOfScope and Start with a shared deck | Fix: O8 union over every game under its own colour and Start, routing by where the position is held, no Start for the tree |
| C4 | correctness, chess-semantics | Bare sibling moves misattribute comments and survive their game's deletion | Fix: rule removed; cross-game reorder refused (O5 rule 4, D6) |
| C6 | correctness | Rule 1 can delete the last game of the tree's colour | Fix: O5 rule 1 |
| C7 | correctness, persisted-state, error-handling | Games-view delete, reorder and import versus unsaved tabs | Fix: O9 refusal rule |
| E1 | error-handling, persisted-state | O8 pruning and migration not fail-closed or atomic; legacy migration order | Fix: O8 (no removal when anything is unreadable; one atomic native step after the legacy migration; refusal on a damaged deck) |
| E2 | error-handling | "Done" and Read commands without a failure branch | Fix: O3 (commands save at once and are taken back on failure; Done stays in Edit) |
| E3 | error-handling | Import partial failure, uncertain outcome, delete all | Fix: O9 |
| E4 | error-handling | O2 and O7 read and rebuild failures | Fix: O2 (one bad game never fails the document), O7 (unavailable states) |
| E5 | error-handling | O5 failure classes and repeated notices | Fix: O5 closing paragraph |
| E6 | error-handling | Combine failure contract | Fix: O13 |
| E7 | error-handling | Folder and order marks: malformed marks, invalid names | Fix: O10, O11 |
| T1 | tests | Obligations without a verification level and revert-failing assertion | Fix: a Proof paragraph per obligation |
| T2 | tests | O15 scale run infeasible before C; timings assert nothing | Fix: O15 split by package; parse-count assertion in O2 |
| T3 | tests | Schedule comparison on Felix's folders is no gate | Fix: committed fixture in O8; the private run is a manual extra |
| T4 | tests | Property test lacks real PGN bytes and refusal paths | Fix: O5 rule 6 and proof |
| T5 | tests | Existing e2e and real-app checks assert the old contract | Fix: O1, O9, O13 proofs name the rewrites |
| S1 | chess-semantics | Games from another start position: anchor drift and root seeding by file order | Fix: O2 start-position rule, D8 |
| S2 | chess-semantics | Per-game Start is an index path; merged tree has one Start | Fix: O5 rule 5, O8 (no Start for the tree), O3 |
| S5 | chess-semantics | Right arrow by database frequency during a drill | Fix: O4 |
| S6 | chess-semantics | Folder training versus first-occurrence ownership | Fix: O10 trains by card positions under the existing rules; the limit is recorded as R5 |
| PS1 | persisted-state | New tab origin: capability retention, persisted identity, old restored tabs | Fix: O7, T15 |
| PS4 | persisted-state | View switch state scope | Fix: O9 |
| G1 | pgn-index | Document unbounded in games and bytes | Fix: O2 bounds |
| G2 | pgn-index | O6 lacks boundary and size guarantees of the single-game paths | Fix: O6, T17 |
| I3 | ipc-contract | Inventory must tell file decks from per-game decks; pathOwners reads it | Fix: O8, T16 |
| PL1 | platform-semantics | nit: Windows and macOS runtime proof comes from CI | Fix: O15 |

Premises T14 to T18 were added in r2 from the reviewers' cited evidence.

### Round 2 (2026-12-12, Grok, 9 lenses: plan, minimalism, correctness, error-handling, tests, chess-semantics, persisted-state, pgn-index, ipc-contract)

Felix ordered Grok for this and every further round. Verdicts: APPROVED ×3 (minimalism,
error-handling, ipc-contract), REVISE ×6. Every round-1 row was reported CLOSED by its witnesses
except S1, C2 and E1 (residuals below, same IDs). 17 issues adopted as Fix in revision r3.

| ID | Lens(es) | Claim | Disposition and correction (revision r3) |
| --- | --- | --- | --- |
| S1 (residual) | chess-semantics, plan, correctness | The merge still took every game; start vote over all colours; no position key named; differing non-standard starts undefined; uncoloured games | Fix: O2 (merge of member games only; colour first with uncoloured games counted; start decided by board state among that colour; explicit "no tree") |
| C2 (residual) | correctness, chess-semantics | Routing by position presence sends a card of the other colour to a tab that cannot ask it | Fix: O8 routes by "is a card in that tab" |
| E1 (residual) | error-handling | Creation refused only for a damaged deck | Fix: O8 refuses on any inventory anomaly of a source deck |
| Q1 | plan, persisted-state | Origin readers that test the kind directly (Coach busy check, BoardTab, FileInfo, destination check, game stepping) | Fix: O7 and T15 |
| Q2 | correctness | Games reorder ships in C, its refusal rule in D | Fix: refusal rule moved to package C |
| Q3 | tests | Rule 4 has no assertion that fails when helper moves return | Fix: O5 proof (no game gains an existing move; refusal test) |
| Q4 | tests | Rule 5 (Start) is outside the merge oracle | Fix: O5 proof on the written PGN |
| Q5 | tests, plan | O8 proof misses startup counts, tree-tab routing, Combine in B, Reset | Fix: O8 proof |
| Q6 | tests, plan | O4: no visible proof of the line, none for A1, weak comment test | Fix: O4 proof |
| Q7 | tests | O13 proof passes with invented names | Fix: O13 proof |
| Q8 | tests | Batch command versus file deck unproven | Fix: O6 proof |
| Q9 | tests | nit: failed "Done" unasserted | Fix: O3 proof |
| Q10 | persisted-state | O2 and O7 disagree for a file over a bound | Fix: one "no tree" state in O2, O7 follows it |
| Q11 | pgn-index | Combine's new multi-game file bypasses O6's scans | Fix: O13 (and O9 for a repertoire created from a PGN) keeps the file only when it scans to the games written |
| Q12 | pgn-index | The 32 MB bound must apply while reading | Fix: O2 |
| Q13 | error-handling | Read command with an uncertain write outcome | Fix: O3 |
| Q14 | error-handling | The startup pass over the inventory has no error path or end | Fix: O8 |

### Round 3 (2026-12-12, Grok, 8 lenses: plan, minimalism, correctness, error-handling, tests, chess-semantics, persisted-state, pgn-index)

Verdicts: APPROVED ×6 (minimalism, error-handling, tests, chess-semantics, persisted-state,
pgn-index), REVISE ×2 (plan, correctness). All round-2 rows CLOSED by their witnesses except S1 and
C2 (second failed closure each; traced judgment below). 10 issues adopted as Fix in revision r4,
plus one nit.

Traced judgment for the two lineages that failed closure twice:

- S1. Invariant: which games form the tree must be defined for every file, without depending on
  file order or on a prompt that may never appear. Previous answers: r2 "start position rule";
  r3 "colour first, the existing notice asks on disagreement". New evidence (T19): the notice lists
  only files with uncoloured chapters, `sharedChapterColor` is null both for "none" and for
  "disagree", and a missing colour reads as white everywhere. Judgment: the simplest correct
  mechanism is a total rule with no waiting state: the colour most coloured games carry, white on
  a tie or when none is coloured, uncoloured games counting as the tree's colour. Changed: O2.
- C2. Invariant: a card is only ever opened in a tab that can ask it. Previous answers: r2 "tab
  whose tree holds the position"; r3 fixed O8 but left O7's opening rule on position presence. New
  evidence (T19): `resolvePracticeCard` looks only among the tab's own cards under its colour and
  Start. Judgment: two different actions were written as one; showing a position goes by presence,
  training a card goes by O8's rule. Changed: O7.

| ID | Lens(es) | Claim | Disposition and correction (revision r4) |
| --- | --- | --- | --- |
| S1 (residual) | plan, correctness | No colour when no game is coloured; the notice does not cover all-coloured disagreement | Fix: O2 total colour rule, T19 |
| C2 (residual) | correctness | O7 still opens training by position presence | Fix: O7 separates showing from training |
| U1 | correctness | A file without games: empty tree or "no tree" | Fix: O2 (empty tree at the standard position, white) |
| U2 | plan, tests | E1: orphan shard missing; proof names only "damaged" | Fix: O8 text and proof |
| U3 | plan | Tree origin as save destination, game count, file tab | Fix: O7 and proof |
| U4 | plan | Startup pass without a stale-result guard | Fix: O8 |
| U5 | plan | Package wording "several-games sentence of O3" names no sentence | Fix: Phases |
| U6 | tests | Uncertain write of a Read command unasserted | Fix: O3 proof |
| U7 | tests | Creating from a PGN unasserted | Fix: O9 proof |
| U8 | tests | Scan-and-discard of a new file unasserted | Fix: O13 proof |
| U9 | pgn-index | New files have no bound while assembling | Fix: O13 |
| U10 | correctness | nit: T15 line reference of the game stepping | Fix: T15 |

### Round 4 (2026-12-12, Grok, 6 lenses: plan, correctness, tests, chess-semantics, pgn-index, error-handling)

Verdicts: APPROVED ×5, REVISE ×1 (chess-semantics). S1 and C2 CLOSED by their witnesses; all round-3
rows CLOSED. 9 issues adopted as Fix in revision r5, plus two nits.

| ID | Lens(es) | Claim | Disposition and correction (revision r5) |
| --- | --- | --- | --- |
| V1 | chess-semantics, correctness, plan | "Tree's colour" (majority) and "file's colour" (shared or none) are two keys; an uncoloured game is white in its own tab and the tree's colour in the tree; the notice suggests white | Fix: O2 defines one value, the repertoire's colour, used by the tree, the cards, new games and the notices; O8 uses it |
| V2 | correctness | Start rule wording gives an empty tree for games sharing one non-standard start | Fix: O2 wording and proof |
| V3 | chess-semantics | Unreadable games take part in deciding the start | Fix: O2 |
| V4 | chess-semantics | Package B's merge without the member filter | Fix: Phases (B builds O2 except the per-node record) |
| V5 | correctness | O12: a game of the other colour closes an open variation | Fix: O12 |
| V6 | plan, tests | Tie rule and stale-result guard unasserted | Fix: O2 and O8 proofs |
| V7 | tests | Training-versus-showing has no disagreeing case | Fix: O8 proof |
| V8 | tests | nit: rescan test only for Combine | Fix: O13 proof covers both |
| V9 | error-handling | Scan mismatch on a new file without a typed error | Fix: O13 |
| V10 | plan | nit: T19 before T18 | Fix: reordered |

### Round 5 (2026-12-12, Grok, 4 lenses: plan, correctness, tests, chess-semantics)

Verdicts: APPROVED ×4, no blocker. V1, V2 and V4 to V10 CLOSED; V3 residual (should-fix). 7 issues
adopted as Fix in revision r6.

| ID | Lens(es) | Claim | Disposition and correction (revision r6) |
| --- | --- | --- | --- |
| V3 (residual) | plan, correctness | A game with a skipped illegal move, or a lossy one, still takes part in deciding start and colour | Fix: O2 defines "usable" and decides colour and start among usable games only |
| W1 | plan, correctness | Index readers still read a missing colour as white | Fix: O2 names them as users of the repertoire's colour |
| W2 | plan, tests | Notice suggestion, own-tab colour and new-game colour unasserted | Fix: O2 proof |
| W3 | plan | Combine's default colour still "shared or none" | Fix: O13 |
| W4 | plan | Startup pass needs a discriminator per file, not only per workspace | Fix: O8 and proof |
| W5 | tests | All games unusable: empty tree unasserted | Fix: O2 proof |
| W6 | plan | nit: supersession of d-20261128-08's detail unrecorded | Fix: D11 |

### Round 6 (2026-12-12, Grok, 3 lenses: plan, correctness, tests)

Verdicts: APPROVED ×3, no blocker. V3 and W1 to W6 CLOSED. Two should-fix findings, both test
details inside unchanged obligations: Fix — carried to CR-1 and CR-2 (arbiter; rechecked in the
package's diff review).

### Result

Plan review ended after round 6. Last verdict per lens: plan APPROVED (r6), correctness APPROVED
(r6), tests APPROVED (r6), chess-semantics APPROVED (r5), error-handling APPROVED (r4), pgn-index
APPROVED (r4), minimalism APPROVED (r3), persisted-state APPROVED (r3), ipc-contract APPROVED (r2),
platform-semantics APPROVED (r1), tauri-security APPROVED (r1). Adoptions per completed round:
r1=39 r2=17 r3=10 r4=9 r5=7 r6=0 (plus 2 carried). No Skip, no Defer. Round 1 ran on agy, rounds 2
to 6 on Grok on Felix's order of 2026-12-12; the orchestrator (Claude) planned and arbitrated in
one context, so author and arbiter share a model family while every detection came from another
family.
