---
id: repertoires
title: Opening repertoires
summary: Create a repertoire, keep it as files or as one tree, import and add lines, name positions and work on one part, build coverage against a reference database, practise with spaced repetition, keep several replies of your own in one position, and track open variations and transpositions. Lists show the lines below a position and the positions with several replies of yours.
---

Repertoires are PGN files with type Repertoire that add the {{label:Board.Tabs.Repertoire}} and {{label:Board.Tabs.Practice}} tabs to the analysis board. A repertoire's board opens on {{label:Board.Tabs.Repertoire}}.

To create a repertoire, open [[page:new-tab]] and click {{label:Home.Card.NewRepertoire.Title}} (or create a repertoire file in [[page:library]]). Enter a {{label:Common.Name}}, choose {{label:Common.WHITE}} or {{label:Common.BLACK}}, optionally pick or paste a PGN under {{label:Home.Card.NewRepertoire.FromPgn}}, and click {{label:Common.Create}}. You can also import a PGN from {{label:Home.Card.ImportGame.Title}} with {{label:Import.SaveToCollection}} enabled and file type {{label:Files.FileType.Repertoire}}.

Build your repertoire in the {{label:Board.Tabs.Repertoire}} tab:
- Click {{label:Board.Practice.Build.ImportPgn}} to merge a PGN file or pasted games into the open repertoire (works with or without a reference database).
- Set a {{label:Databases.Settings.ReferenceDatabase}} in [[page:library]] so the builder can show move frequencies and coverage.
- On an empty repertoire, you can start from one of the built-in {{label:Board.Practice.Build.Presets}} or enter moves on the board.
- Mark the starting position of your repertoire using {{label:Board.Practice.Build.SetAsStart}} (or right-click a move in the notation and choose {{label:Menu.MarkAsStart}}). Practice then covers only the lines below that position. A repertoire kept as one tree does not ask for a Start: it holds your whole repertoire, and {{label:Board.Practice.Build.TrainPart}} trains one part of it instead.
- The table lists every move your repertoire holds in the current position, yours and your opponent's, also before and outside the Start: its name where it is a named position, the reference database's share, games and results, the lines below it and {{label:Board.Practice.Build.YourCoverage}}. The database's other moves are one click away below the table. Click a move of your repertoire to follow it, or another move to add it. Use {{label:Board.Practice.Build.NextGap}} and {{label:Board.Practice.Build.BiggestGap}} to jump to uncovered opponent replies played in at least the number of games set under {{label:Board.Repertoire.Threshold}} in the table's header (also in [[setting:repertoire-depth]]).

Practise your repertoire in the {{label:Board.Tabs.Practice}} tab:
- Click {{label:Board.Practice.StartPractice}} to drill due and new positions using spaced repetition, or {{label:Board.Practice.PracticeFullRepertoire}} to drill every position in the repertoire.
- Play your prepared move on the board. If you get stuck after a wrong move, click {{label:Board.Practice.ShowMove}}.
- Inspect all cards with {{label:Board.Practice.ShowAll}}, review history with {{label:Board.Practice.ShowLogs}}, or reset progress with {{label:Common.Reset}}.
- Practice progress belongs to the whole repertoire file: all its games share one set of cards. A game's tab practises and counts the cards of that game, in the game's own colour or, for a game without one, in the repertoire's colour. {{label:Common.Reset}} starts every game of the file again, and {{label:Board.Practice.ShowLogs}} shows the reviews of the whole file.
- Repertoires with due cards also appear under {{label:Home.Library.Due}} on [[page:new-tab]].
- Configure spaced-repetition grading and new-card limits in [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

In the notation on the analysis board:
- A side line that is only one move long is framed with a dashed border as an {{label:Notation.OpenVariation}} so you can spot unfinished branches. Press the {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} shortcut to jump to the next one.
- When a position appears in another branch of the same repertoire, a {{label:Notation.Transposition}} icon appears beside the move; click it to jump to the other branch.
- At the end of a line whose position goes on in another branch, the right arrow key continues there. While you stay in that branch, the left arrow key brings you back to the end of the line you came from; after a click elsewhere it walks back through the other branch.

Several replies of your own:
A repertoire often holds more than one reply of yours in a position, for example two prepared answers so opponents cannot prepare against one. That is normal: in practice every reply of yours that the repertoire holds in a position counts as correct, and practice goes on from the move you played. A position you see for the first time teaches the first reply. To keep a move in the repertoire as a line you do not play, mark it as a mistake (?, ?? or ?!): practice then counts it as wrong and never asks for it.

Lists over the tree:
- {{label:Board.Repertoire.Lines.Open}} below the table in the {{label:Board.Tabs.Repertoire}} tab lists every line below the current position, one row each: its moves numbered from here, the deepest name on it and its number of moves. The transposition sign marks a line held after another move order, or one that goes on elsewhere in the tree. Double-click a line, or press Enter, to open it in a new analysis board; changes there do not change the repertoire.
- Click lines to select them (Shift+click for a range, or {{label:Board.Repertoire.Lines.SelectAll}}) and delete them together. The confirmation says how many lines and moves go; {{label:Settings.Keybinds.Actions.UNDO}} (`Ctrl/Cmd+Z`) brings them back. This is also how you remove model games or other lines you do not want in the tree.
- {{label:Board.Repertoire.Replies.Open}} lists the positions where your repertoire holds more than one move of yours; moves marked ?, ?? or ?! do not count. Click a position or one of its moves to go there; the list stays open, so you can change or delete a move in the notation and go on. {{label:Board.Repertoire.Replies.Confirm}} only hides an entry from this list: your file and practice stay as they are, and the entry shows again when its moves change. The list appears only when you open it and counts nothing anywhere else.

A repertoire as one tree:
- A repertoire can be kept in two ways: as files with chapters (one game per chapter), or as one tree in a single file that holds every line, comment and mark. Both work the same on the board: practice, coverage, opponent preparation and the Coach read them alike.
- To make one tree from your files, open [[page:library]], select the folder that holds them (or select nothing, for the files in the Library itself) and click {{label:Repertoire.Combine.Action}}. Tick the files, give the new repertoire a name and a colour, and click {{label:Repertoire.Combine.Submit}}.
- Combining creates a new file. Your original files are not changed, moved or deleted, and both kinds exist side by side.
- Nothing keeps them in step: an edit in the combined repertoire does not reach the files, and an edit in a file does not reach the combined repertoire. A combined repertoire cannot be split back into files.
- The tree starts from the standard position. Chapters of the other colour are skipped; a chapter that starts from another position is attached where that position occurs, or reported as not placed.
- Chapter titles and file names become position names (see below). A chapter title goes on the move where that chapter leaves the other chapters, once for all chapters with the same title. A file name goes on the position its chapters share, but never on a position another file's chapters pass through, such as 1. e4; text that all file names begin with ("White_") is left out. Names are a first guess: rename or remove any of them.
- A chapter's comment before its first move goes on the position named after that chapter, not on the start of the whole tree.
- Practice progress is carried over: each position keeps the schedule of the copy you reviewed most recently. The review history is not copied. While the old files exist too, practice and opponent preparation count those positions twice, until you remove the old files yourself.
- Where two files play different replies of yours in the same position, both stay, and practice accepts each of them.
- A report at the end gives the number of chapters, lines and named positions, the practice progress carried, and any chapters skipped or not placed.
- A repertoire kept as one tree takes no second game: its board does not offer {{label:Board.Action.AddGame}}, and {{label:Databases.NewGame}} or {{label:Board.Database.Save}} into its file is refused. In [[page:library]], its card lists its named positions; click one to open the tree there.

Read and Edit, in a repertoire kept as one tree:
- The tree opens in Read, so you can look through it without changing it. A move you play on the board or click in a table follows the repertoire's own moves. A move the repertoire does not hold is not played: a notice above the moves names it and offers {{label:Repertoire.Mode.AddThisMove}}, which switches to Edit and adds it.
- In Read the notation shows only the moves from the start to the current move, with their comments. The right arrow follows the move played most often in the reference database once the {{label:Board.Tabs.Repertoire}} tab shows its figures, otherwise the first move; during practice it follows the card.
- Deleting a move or lines, importing a PGN, adding lines from another board, naming a position, and undoing or redoing these also work in Read. They are saved at once, whatever the autosave setting; if that save fails, the change is taken back and the reason is shown.
- Drawing on the board, annotating, promoting a variation and every other edit need Edit: click {{label:Repertoire.Mode.Edit}} in the notation's header, or right-click a move and choose {{label:Repertoire.Mode.EditLinesFromHere}} to edit the part below it. Edit shows the whole tree and works as before, autosave included. {{label:Repertoire.Mode.Done}} saves and goes back to Read. A tab reopened with unsaved changes opens in Edit.

To bring lines into a repertoire from any analysis board, choose {{label:Repertoire.AddLines.Action}} from the board's {{label:Board.Action.More}} menu. Pick the repertoire and, for a repertoire with chapters, the chapter. The board's moves, comments and marks are merged in; a reply of yours that differs from the repertoire's is added beside it, never in its place, and practice accepts both. Nothing is written while an open tab of that repertoire game has unsaved changes or a conflict, when the board's starting position does not occur in the repertoire, or when there is nothing new; if the repertoire changes while the lines are added, nothing is written and you can try again. An open tab of the repertoire without unsaved changes shows the new lines by itself.

Named positions and one part of the tree:
- Right-click a move in the notation and choose {{label:Notation.Name.NamePosition}} to name the position it reaches, for example "Najdorf". {{label:Notation.Name.Rename}} and {{label:Notation.Name.Remove}} change or remove a name.
- The {{label:Board.Tabs.Repertoire}} tab lists the {{label:Board.Practice.Build.NamedPositions}} in tree order, or in the order you gave them, with their lines and due cards, and the table shows a {{label:Board.Practice.Build.Lines}} column. Click a named position to go there and show only that part; {{label:Board.Practice.Build.TrainPart}} in its menu opens {{label:Board.Tabs.Practice}} and practises just that part.
- Drag a named position by its grip to put it in your own order among the names at its level; on the grip, Space lifts it, the arrow keys move it and Space puts it down. The names below it move with it. The order is saved in the file at once, also in Read, and the card in [[page:library]] shows it too. A name you have not placed follows the placed ones in tree order.
- A named position with no named position above it on its own moves is listed below the named part whose line transposes into it, so a name you add after following a transposition stays with the opening you came from.
- In Edit, right-click a move and choose {{label:Notation.Focus.ShowLinesFromHere}} to show only the part below it: the moves that lead there appear as one plain line with their comments, followed by everything below. {{label:Notation.Focus.ShowWhole}} in the notation's header shows the whole tree again.
- When more than 400 moves are in view, a named position opens folded, as one row with its name and line count; click the row to unfold it.
- {{label:Notation.CollapseAll}} in the notation's header folds every named position again and takes the list back to its top, so you see the short list of your openings. The board stays where it is until you go to another move; side lines stay as they are.
- Above the moves, the names of your named positions on the way to the current move stand in one line, outermost first, for example "Caro Kann › Advance", followed by the book name of the opening. Click a name to go back to that position; its heading opens. Without a named position on the way, the line shows the book name only.
- The opening tree of the current position is the table in the {{label:Board.Tabs.Repertoire}} tab. A move marked with the transposition sign is held where the position is reached by another move order; a click goes there. To keep the table beside the notation, take the tab out of the strip as its own area.
- While one part is shown, {{label:Board.Tabs.Practice}} counts and practises the cards of that part only.

Limits of a large tree:
- Library sync uploads a combined repertoire like any other file. The website accepts at most 20,000 moves per game, 40 nested variations and 5 MB per file, and it shows no position names and no folding.
- The Coach reads at most about 8 KB of the repertoire below the position you ask about. Near the start of a large tree that is only a part, and the Coach is told so.
- An open tree is kept in the app's session storage as well. A tree close to 100,000 moves can exceed that storage; the app then warns, and the file itself stays saved.
