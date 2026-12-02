# Changelog

What changed in each ChessRiddle Studio release. The release workflow copies a version's section into its GitHub release, so keep each section plain Markdown: headings, lists and links.

## Unreleased

### New

- Official FIDE ratings: in a player's FIDE info (from the player card, a board's player names or Game info), Studio lists the FIDE players matching the name and you pick the right one once. Studio remembers the choice, shows the player's current FIDE standard, rapid and blitz ratings under the name on the player card, and shows the FIDE rating history in FIDE info. Change and Unlink correct the choice. Before, FIDE info silently showed the first match for the name.
- FIDE ratings into games: for a player linked to FIDE, the game data (in a board's Info panel, so also for a game from a scoresheet photo, and in Edit game data) shows the player's FIDE rating from the game's month under the Elo field, and Use puts it in; the time control decides between standard, rapid and blitz. On the player's card, "Fill missing ratings" puts the FIDE rating of each game's month into every game of that player without a rating, after a confirmation with the number of games. Existing ratings and "Unrated" stay as they are, and games in linked collections are not changed.
- Coach page: Studio now finds your own games (from connected accounts, player names you add, and switched-on databases or collections), reviews them in the background with your local engine (on by default with a visible status, pause/resume, an off-switch, and a twelve-month window), shows cross-game insights without ratings or results, and offers stored reviews when you open a reviewed game without running the engine again; everything stays on this computer.
- Coach notebook: Studio now adds a Notebook section on the Coach page for your own principles (with up to five kept in focus, around three recommended), position lessons (save a position from an analysis board's More menu without changing the game, and open a lesson back onto a new analysis board), and free notes — with groups, search, archiving, light text markup, automatic daily backups (keeping the newest seven), recovery options that preserve damaged files, and Markdown export; everything stays on this computer.
- Game notes & mistake tally: write a conclusion, move takeaways with user-owned mistake categories (four defaults plus add, rename, reorder, and remove), and hand-set principle ratings (kept, broken, or not rated) from an analysis board's More menu ("Game note…"), a Review panel key moment ("Note"), or a mainline move's menu ("Add takeaway") without changing the game; review them in the Notebook's Game notes tab with search, opening a copy of the stored moves (or at a takeaway's move), a mistake tally across the last 10, last 30, or all games with bars beside the counts, "kept in N of M rated games" on principles in focus, an automatic pre-upgrade backup (`notebook-before-v2.db3`), and Markdown export; everything stays on this computer.
- Coach training: Studio now adds a Training section on the Coach page with an optional plan (starting from your own plan or a 3:3:2:2 weekly-hours suggestion, with areas, optional weekly targets, and weekly/monthly review questions, no weekday schedule), study materials (with clickable web links or plain locations and finished toggles), hand-logged session notes in minutes wherever you trained, a This week view with neutral bars against targets, and end-of-period weekly and monthly reviews offered on the Coach page with Skip, three stored fact blocks (Training, Own games, and Game notes), and hand-typed monthly rating lines; everything stays on this computer and shares the notebook's daily backups, automatic pre-upgrade backup (`notebook-before-v3.db3`), and Markdown export.
- Personal coach: turn on an optional AI Coach per connection after a first-use notice (from the Coach page's introduction card or the side panel, and turn it off anytime under Settings → AI → Personal coach) to chat beside every non-analysis page via "Ask the Coach" in the header and a Coach | Assistant switch in the side panel (one window-only conversation not kept after closing; on an analysis board, "Ask the Coach" still opens the board's Coach panel); each question sends a briefing of your Coach's notes, training plan, principles in focus, recent training, newest reviews, notebook counts, and reviewed-games summary plus what the open page shows, while the Coach can search and read your notebook and training records, keep notes of its own in the Notebook's "Coach's notes" tab (marked "Written by the Coach"; never changing your own notes, and entries become yours if you edit, archive, restore, or focus them) with per-change Undo under each answer and in the tab, propose training plans that open in the plan editor and only save when you save, and guide an initial setup conversation when no Coach's note exists yet.
- Lesson from a picture: in a Notebook lesson, paste a screenshot or choose a picture of a chess board and your AI connection reads it into the position field, with the picture beside the small board for comparison and Undo back to the earlier position; a notice asks once per connection before a picture is sent, and the picture is never saved. Every lesson also gets a "Side to move" choice.
- Personal coach at the board and debrief: with the personal coach on, the analysis board's Coach panel shows the same conversation as the side panel, and a question asked there also sends the position, the game with your comments, what your repertoire plays from it, the game's review and game note, and what the engine and your reference database say (you are asked to accept the extended notice once more). "Debrief with the Coach" in the Review panel goes through a reviewed game with you, picks the moments that mattered, and proposes a game note you review in the game note dialog and save yourself; nothing is written into the game. "Ask the Coach about these games" in My games looks for patterns across the games the section shows, and "Discuss with the Coach" talks your newest weekly or monthly review through.
- Personal coach looks up your games: ask the personal coach about games you played (your last games, a game against someone, a game in an opening or from a certain time) and it finds them among your reviewed games and reads the ones the question needs, with their moves, your comments, the review and your game note; while it works it shows when it looks through your games and which game it reads. Only reviewed games can be found. For this the background review now keeps a short sheet of each reviewed game on this computer, built from the stored analysis without running the engine again, and the review cache keeps every stored analysis when it is updated. You are asked to accept the extended notice once more.
- Games named by the personal coach open from its answer: when the personal coach names one of your reviewed games in an answer, a button there, labelled with the players and the date of the game, opens it from your own database with its review, in the side panel and at the board (at the board in a new tab, leaving the board's game as it was). The Coach's own words never become a link, and a web address in an answer stays plain text. Nothing more is sent to your AI provider than before, apart from one fixed instruction about how to mark a game.
- Getting started with the personal coach: in the side panel's empty Coach conversation, a card offers to let the Coach get to know you with a few short questions about your goal, your time and how you train, any of which you can skip; the Coach notes your answers, ends with a short summary and offers to suggest a training plan. "Not now" puts the card away for good, and the small "Set up the Coach" button stays the way back. A proposed plan is described as a card under the answer that you open to review and save. Nothing more is sent to your AI provider than before, apart from changed fixed instructions.
- Import notes into the notebook: with an AI connection and the personal coach on, choose "Import notes…" in the Notebook's menu to bring in a Word document, a text or Markdown file, or pasted text. Nothing is sent before you click the button that names your connection; then the model reads the text part by part and proposes principles, lessons, notes and a training plan in your own words, adding nothing of its own. A review shows every proposal sorted by kind and marks what is already in your notebook, what appears twice, and what says the same or contradicts another proposal, with a reason; you switch proposals on or off, edit them, see what was left out, and save the switched-on ones at once as your own entries with the import as their source. You are asked to accept the extended personal coach notice once more.
- Game notes from your annotated games: with an AI connection and the personal coach on, click "Notes from my annotated games…" in the Notebook's Game notes tab and choose one of your game sources. Studio looks for your own games with at least 40 characters of your comments that have no game note yet, and shows how many games it looked at and why it left others out. Nothing is sent before you click the button that names your connection; then each game goes to that provider with your comments, one game at a time, at most 200 games in one run. The model turns only what you wrote into a conclusion and takeaways in your words and your kinds of mistake, adding nothing of its own. A review shows every proposed note; you switch notes on or off, edit them, and save the switched-on ones at once. An existing game note is never overwritten, and the mistake tally then counts your earlier games too. You are asked to accept the extended personal coach notice once more.
- Positions from the pictures of an imported Word document: the notes import now keeps the pictures of a Word document (at most 200, as small copies while you import) and shows a picture on the proposal that speaks about it. "Read the position with <your connection>" on a proposal, or "Read all positions", sends that picture to the provider and puts the read position on a small board beside it; you correct it if needed and click "Use this position" to make the proposal a lesson that opens on that position. Nothing is read or used without your click, and the picture itself is never saved. You are asked to accept the extended personal coach notice once more.
- Files for training materials: with the personal coach on, attach one file to a training material in the Coach's Materials view: a Word document, a text or Markdown file, a PDF or a PGN file. Studio reads the file once and keeps its text on this computer in parts with a table of contents; the file stays where it is, and nothing is sent when you attach it. When a question needs it, the personal coach looks through the file, searches it and reads only the parts it needs (at most eight per question), names the material and the part or page it read from, and only those parts go to your AI provider with the file's name. Scanned PDFs and pictures cannot be read yet. Replace file and Remove file are on the material's card. You are asked to accept the extended personal coach notice once more.
- Drag and drop: in the Library, drag a PGN file onto a database to copy all its games, or a single game from a file's game list onto a database to copy that game; the PGN file never changes. PGN files dragged from your file manager are imported when you drop them on a database row (it lights up while you hover), or open as board tabs when you drop them anywhere else, up to 20 files at once.
- Tournament results: a player card has a Tournaments tab listing the player's tournaments with points, the player's rating there, the opponents' average, the performance and the result against the expected score; open a tournament to see the player's games in it and open any of them. The Personal card shows your own tournaments from the databases set up under Coach → Your games, and a database's Events tab adds your points and performance for those databases. Games against unrated opponents count for points but not for performance or the expected score, and the player and Personal cards do not list online game pools such as "Rated Blitz game" or "Live Chess" as tournaments.
- Database search: the Games tab's More options add an Event filter that offers each edition of a recurring tournament with its year, and a dot on the More options button shows when a hidden filter is set. A tournament card in Events has "Show in game list", which opens the Games tab filtered to that tournament. "Search by position" beside More options opens a board whose Database panel shows the database's games for the position you set up or play there.

- Folders for databases: the Library's Databases section now has folders. Create one with "New folder in Databases" at the top of the Library, rename or move it, and delete it once it is empty; drag databases and folders into a folder, or use Move. They are real folders in your Databases folder, so your file manager shows them too, and switching the Databases folder in Settings takes them along. New downloads file themselves: an opponent's games go into "Opponents", your own account games into "Online games" (in your PGN folder on Linux and macOS, in the Databases folder on Windows). Databases you already have stay where they are.
- Version history: before Studio changes a PGN file in your Library, it saves the previous state as a version, at most once an hour, and keeps the newest 30. "Version history" beside Rename, Move and Trash lists them with date, games and size; Restore puts a version back (a repertoire's practice progress too) after saving the current state first, so a restore can be undone, and Restore as copy makes a new file next to the original. Databases get the same with a "Keep version history" switch in the database's Version history (off by default; Studio keeps the newest 5). Settings → Folders → Version history shows the space used, lets you delete all versions, and keeps the versions of files you deleted outside Studio so you can restore them as a copy.
- Repertoire as one tree: "Combine into one repertoire…" in the Library turns a folder's repertoire files (or, with nothing selected, the files in the Library itself) into one new repertoire kept as a single tree, with practice progress carried over and a report of what was combined; the original files stay unchanged, nothing keeps the two in step, and until you remove the old files practice and preparation count their positions twice. Chapter titles become position names once, on the move where those chapters leave the others; file names (without a prefix they all share, such as "White_") go only on positions no other file passes through; a chapter's opening comment goes on its own position. Several replies of your own in one position are normal: combining keeps every file's reply and marks none of them, and its closing report lists plain counts (chapters, lines, named positions, the practice progress carried). "Name this position…" names a position, Practice → Build lists the named positions with their lines and due cards (where two carry the same name, here and on the Library card, each also shows the moves that tell it apart, usually just the move it sits on) and a Lines column, "Show lines from here" shows only the part below a move (the moves before it as one plain line), named positions fold in large trees (a heading folds exactly the moves below it, which come before the alternatives to its move; opening or closing a heading or a side line keeps the list where it is; the lines at the left mark one block each and never cross an arrow), "Collapse all headings" in the notation's header folds every named position again and goes back to the top of the list while the board stays where it is, a line above the moves names the named positions on the way to the current move ("Caro Kann › Advance"), each a way back to that position, and between them an opening tree lists the moves the repertoire holds in the current position, for either side, with their names and the lines below each (moves held where the position is reached by another move order carry the transposition sign; "Show opening tree" in the notation's view menu hides it), and Train and "Train this part" practise just that part; a single tree no longer asks for a Start. "Add lines to a repertoire…" in an analysis board's More menu merges the board's moves into a repertoire file or chapter; a differing reply of yours is added beside the existing one. The Guide's repertoire topic explains both kinds and their limits.

### Improved

- Downloads from our own servers: Add database → Web now offers Lumbra's Gigabase only. Caissabase 2024, Ajedrez Data (OTB and Correspondence) and MillionBase came from the En Croissant server and are gone from the list; Lumbra's Gigabase holds nearly all their games and is updated monthly. Copies you already installed stay in your Library. The Lichess puzzle database is newly converted from Lichess's December 2026 puzzle file and hosted by ChessRiddle Studio, and Leela Chess Zero (Windows, NVIDIA) now installs version 0.32.1 from the Leela project's own release.
- Lumbra's Gigabase: Add database → Web now offers the December 2026 release (version 2026-12-01) instead of the June 2025 file, converted and hosted by ChessRiddle Studio with Michael Jansen's permission. The card credits him, links lumbrasgigabase.com and names the licence correctly as CC BY-NC 4.0. The download is compressed and Studio unpacks it while installing. If you have the June 2025 copy, the card says an older release is installed and offers Update, which deletes the old copy (including games you added to it) after a confirmation and then installs the new one.
- Several replies of your own: in practice, every reply of yours that a repertoire holds at a position counts as correct, and practice goes on from the move you played. A reply marked ?, ?? or ?! is a "why not" line: practice says you marked it as a mistake and asks for another move. Importing a PGN into a repertoire, creating one from a PGN and adding lines no longer mark a differing reply "for review", and "Mark as reviewed" is gone. Files saved with such marks (by 1.4.0 or 1.5.0) open as before; the marks are no longer shown and disappear the next time the file is saved.

- Debrief with the Coach: the personal coach at the board can check a position or a line from any move of the game, also late in a long game, without writing the game's moves again; in a debrief it uses the review's evaluations first and checks only what the review does not hold. While it checks, the activity line names the move it starts from ("22.b4 ♗h6 23.♘d8+", "the position before 22.b4") and shows at most eight moves of a line, also in the board's own Coach. A proposed takeaway for a move your game note already covers joins your takeaway on a new line instead of becoming a second one, so the mistake tally counts it once. After you save the note, the proposal card says "Saved to the game note" and opens the saved note.
- AI answer too slow: when the AI service does not answer in time, the message now recommends a faster model instead of a lower effort. Some services, such as API-key resellers, give up after about 30 seconds, and a slow model often needs longer even at a low effort.
- Search limit help: wherever you choose Time, Depth, Nodes or Infinite for an engine (Generate report, playing against the engine, the analysis panel's engine settings and the Engines page), a line under the choice says what it means there. In Generate report, Time is the thinking time for each position, and the line shows about how long the report takes for the open game.
- Opponent preparation: the Moves and Uncovered move columns show move numbers ("1. e4 c6 2. d4 d5", "3... g6"), counted from where each chapter starts, with piece letters or symbols as set for the notation. A gap at the starting position is labelled "Start position" instead of a chapter that happens to contain it.
- Player cards: "Prepare on board" now sits only on Openings and Preparation, always as the last button on the right; Preparation's Refresh is an icon beside it. The "Online accounts" row is gone: a small "+ Online account" button sits beside the player's name, and linked accounts show as chips under it. The database view's Enlarge table and Enlarge preview arrows are gone; drag the divider to resize.
- Repertoire colour: a game added to a repertoire, with "+ New game" or by saving into the file, takes the colour the file's chapters share, so new chapters of a Black repertoire are trained and prepared as Black. "+ New game" opens the board from that side.
- Chapters without a colour: Preparation names each repertoire file whose chapters have no colour (they count as White) with a "Set color…" button, and Practice offers "Train as White" or "Train as Black" for such a chapter.

### Fixed

- Lichess clock times: downloading your Lichess games now keeps the clock time of every move, as Chess.com games already did, so the board clocks and the Coach's time management work for them. The next download of a Lichess account fetches its history once more and adds the clock times to the games you already have; a game you changed or annotated is left as it is.

## 1.5.0

### New

- Game review: the Report panel is now a guided review with one scoreboard and explained numbers, a one-sentence summary, key moments you can step through with board arrows, kinds of mistake, time usage and time-trouble tags, opening, novelty and repertoire notes, and an optional Coach Explain button that is hidden without an AI connection.
- Library sync: game databases now appear beside your PGN files in "Sync with ChessRiddle". Selected databases within the limits (up to 5,000 games and 5 MB) sync to your private Library on chessriddle.com automatically; larger or empty databases stay unselected and local. Downloaded game histories stay local.
- Edit game data: the pencil on a database game's card, or F2, opens a dialog to change White, Black, both Elo, Event, Site, Round, Date, Result and Time control. Games from linked online accounts stay read-only. The shortcut can be changed under Settings → Shortcuts.
- Clock times: the Annotate panel has a Clock field for the current move. A plain number is minutes (86 means 1:26:00), h:mm and h:mm:ss work too, and Enter or Tab saves and moves on to the next move. The board shows clocks whenever moves carry clock times.
- Time control: the Info panel has a Time control row with None, four club presets and a Custom form, and shows the control in plain words. The board clocks show it as a tooltip.
- Scoresheet import reads the clock times written next to the moves and keeps them with the game.
- New analysis: the first item in the board bar's More menu, Ctrl/Cmd+N or File → New Analysis Board turns the current analysis board into an empty one in the same place. Database sources and engine settings carry over.
- Database panel: move statistics now sit above the matching games, with a draggable divider between them, instead of a switch between Statistics and Games. A collapse button hides the games. The games table has a Notation column with the next eight half-moves from the board position.
- Database lists: the games and tournament lists have a sortable Round column.
- Close a tab with a middle click.

### Improved

- Notation: stepping through moves no longer re-centres the list on every move. The list stays still and turns the page when the current move comes within three rows of the edge.
- Online downloads: the account card, the opponent download dialog and the player card show "1,234 of 5,678 games loaded" while games load.
- Player cards: "Prepare on board" is now available on Overview, Ratings and Preparation as well. Overview and Ratings open the start position as White with all games, Preparation uses that tab's colour and Since.
- Saving: "Save a copy…" adds the game as a new one. Saving an open game to the file or database it came from updates it in place ("Update this game") instead of adding a duplicate. Autosave shows a quiet "Saved" mark in the board bar.
- Converting a Library file to a repertoire asks for the colour you train.
- Settings keeps its category, search and scroll position while the Settings tab stays open.
- Readability: dimmed text is no longer faded with transparency, the Dim theme's active tabs, clocks and selected items are easier to read, and the current move and open variations are easier to find in the dark notation.
- Coach: a provider that takes too long now gets its own message instead of "The service gave an unexpected answer", and a ChatGPT sign-in refused because of account eligibility or limits now says so.

### Fixed

- The database preview board no longer jumps up and down while you step through the moves.
- After a Library file's type or name changes, open tabs and Recent files pick up the change immediately.
- "Train these lines" no longer leaves an empty New Tab behind.
- Long player names no longer push the board bar's buttons out of view.

## 1.4.0

### New

- Arrange the analysis board: drag Analysis, Report, Database, Annotate, Coach or Info out of the tab strip and drop it to the left, right, above or below the board, the notation, the tabs or another panel; a preview shows where it lands. The notation and the tabs move the same way, every move also works from a grip button with named places, "Return to the tabs" puts a panel back, and Settings → Analysis & notation → "Reset layout" restores the default. This replaces the Database panel's Pin menu and the setting "Panels beside the notation"; a pinned Database or a beside arrangement is carried over. When the window is too narrow for your arrangement, the board shows the plain tab layout until there is room again.
- Saved layouts: repertoire, game and opponent-preparation boards each keep their own arrangement. The board's More menu lists three ready-made layouts (Repertoire, Game review and Preparation) and your own saved layouts, with "Save layout as…" and "Manage layouts…" to save, rename and delete them; the View menu has "Save layout as…" and "Layouts…". Ctrl/Cmd+Alt+1 to 3 apply the first three layouts.
- Hide the tabs: the × on the analysis board's tab area hides it and gives its space to the other areas. "Show the tabs" in the notation header, the More menu or the View menu brings it back in the same place.
- Pull out individual engines on the analysis board: every engine uses one compact card with a six-dot grip on the left, start/pause, name, depth, position symbol, 1–5 line selector, threat check, settings and collapse. Drag the grip to reorder engines in the Analysis panel or pull any engine out onto the board as its own window (up to four at once), or click the grip to place it by keyboard; × or dragging it back over the tab list or Analysis header returns it. This replaces the pinned engine bar and its position menu; an existing pinned engine is carried over to the same spot.
- Report is now its own panel tab on the analysis board, alongside Analysis and Database, and can be pulled out as its own area; the Analysis panel shows the engine list directly without inner tabs or score pills.
- Focus mode: Ctrl/Cmd+Shift+F or View → "Hide the header" hides the top row with the tabs and menus, so the board gets more room. Move the pointer to the window's top edge to show the header again for a moment. Full screen (F11) is unchanged.
- Repertoire PGN import: start a new repertoire from a PGN file or pasted text, or merge a PGN into an open repertoire with "Import PGN" under Practice → Build. All games become one tree with the colour you choose. A reply for your side that differs from the repertoire is kept as a variation and marked, and "Mark as reviewed" in the move menu clears the mark.
- Variation shortcuts: Ctrl/Cmd+Up promotes a variation, Ctrl/Cmd+Delete deletes the variation you are in, and Shift+Delete deletes the moves after the current one. All three can be changed under Settings → Shortcuts → Editing, and the two deletions are also in the move menu.
- Scoresheet photos stay with the game: an imported game keeps its scoresheet photos, also after you save it to a PGN file and open it again on this computer. The Photo panel can be pulled out like the other panels and its controls fit in one row; a move's mark disappears once you correct it or choose "Mark as checked", so "Finish review" is gone.
- Files & folders: when you choose a new folder for databases, puzzles or engines and the old one has content, Studio asks whether to "Move files to new folder", "Use new folder only" or cancel. Moving keeps your databases, puzzles and engines working from the new place; if anything goes wrong, the old folder stays active and untouched, and a move interrupted by a crash is finished or undone at the next start.

### Improved

- Board bar: the button column beside the notation is gone. The bar above the board shows Play from here (Analyze game on a game tab, Take back in a live game), Flip Board, Save when there is something to save, and a More menu with "Save to file or database…", "Take Snapshot" and "Edit position". Edit position (E), Take Snapshot (Ctrl/Cmd+Shift+S) and Save to database (Ctrl/Cmd+Shift+D) have their own shortcuts, and Clear drawings now also works on the game screen. The notation has the same header as the other panels, with the eye button to hide moves and "View options" for table view, comments, diagrams and variations.
- Clocks: the board clocks are smaller and no longer show a progress bar. Beside the clock of the side that just moved, a muted figure shows how long that move took.
- Chess.com: a live game opened from a Chess.com link (browser extension or pasted URL) now carries each move's clock time.
- Explorer: every source shows White's score per move (wins plus half the draws) in a Score column beside Total.
- Explorer: a "Prepare on board" tab keeps its player, comparison columns and Lichess source after a restart.
- Player cards: the board on the Openings tab takes moves like a table row, starts larger and can be resized by dragging its edge; Studio remembers the size.
- Coach and Assistant: the question field spans the full width and starts at two lines, with the model button, new conversation and Send on one line below it. A model list that failed to load now offers Retry.
- Scoresheet import: add PDF scans as well as photos. Each PDF page counts as one of the four images, and Studio reads the pages on your computer before anything is sent. While the AI reads the sheet, a full-width progress button with a spinner shows that it is working, with Cancel right below.
- Dialogs: content no longer touches the line under a dialog's title, and the Import Game cards keep the same height (the photo card is now called "Photo").
- Files & folders: each row shows its folder's name, "Show in folder" opens it in your file manager, "Restore default" switches back to Studio's own folder, and the folder picker opens in the current folder. The PGN collection now has a default folder too.
- Your databases, puzzles, engines and PGN files now live in a visible folder in your home folder, "ChessRiddle Studio", with one subfolder each, instead of hidden application data. Folders you chose yourself stay where they are; Studio's previous default folders are moved there once at the next start.
- Assistant: drag its left edge, or use the arrow keys on it, to make the docked Assistant wider or narrower (from 20rem); double-click restores the default width, and Studio remembers your choice.
- Readability: no text apart from board coordinates and switch labels is smaller than 12px at the default font size, and table scrollbars no longer cover the last column.

### Fixed

- External links in the app (for example in About, the Feedback dialog, database credits and move comments) open in your browser again.
- The Feedback dialog fits a small window at a large font size.
- The label on a running progress button, such as "Generating report", is readable again in dark mode.
- macOS: shortcuts that use the Command key work.
- The notation keeps the current move in view after switching to table view.
- Coach on Linux: a sign-in stored in KWallet is read again when the keyring briefly fails to decrypt it.

## 1.3.0

### New

- Scoresheet photo import: choose, paste, or drop up to four photos of a handwritten scoresheet in Import Game to transcribe the moves with your connected AI model, check them against the rules of chess, and review and save the game beside the photo.
- Workspace restore: Studio reopens every tab after quitting, a crash or a shutdown, with the tab order, the active tab and the current move of each game. Restored games stay linked to their file or database. Turn it off with "Restore open tabs at start" in Settings → App → Advanced; games with unsaved changes come back either way.
- Hide moves: an eye button in game previews hides the moves, so a preview does not give away a puzzle's solution. Games you open from a preview start hidden too, and "Show moves" reveals one game at a time. The same switch is in Settings → Analysis & notation.
- Dim theme: a lighter dark theme, as on the ChessRiddle website. Choose it in Settings → General → Theme.
- Databases: "All" in the records-per-page menu shows the games, players and tournaments lists as one continuous list that loads more rows as you scroll, up to 10,000 rows.
- Opponent preparation: the Openings tab on a player's card shows what the player plays now. A "Recently" column counts each move in their last 10 games in that position, and a line above the table names their recent choice over the board and online.

### Improved

- Explorer: Lichess All and Lichess Masters are now sources like your databases. Pick them in the Database panel's source drop-down or under Compare, in the "Online" group, to see a local database and Lichess side by side without downloading anything. Each Lichess column has its own filters and needs a signed-in Lichess account. The Local / Lichess All / Lichess Masters switch is gone.
- Explorer: on a board opened with "Prepare on board", "Add column" adds your reference database, Lichess All or Lichess Masters as a further column, up to three columns.
- Explorer: with two or more columns, a column whose source cannot answer is named above the table and its cells stay empty instead of showing dashes.
- Opponent preparation: the year strip in the Openings tab shades each year by the move's share of that year's games.
- Engines: the Logs tab in the Analysis panel is gone. A local engine's logs open from its engine card, and from a Logs button beside Retry when the engine fails.
- Settings: the Board settings show a live board preview with your board, pieces and highlights.
- Settings: click anywhere on a switch's row to flip it.
- All drop-down menus share one look, and features and categories are marked with icons across Studio.
- The unsaved-changes dialog has a close button.
- Add Database names the author, website and licence of the Lumbra's Gigabase and Caissabase downloads.
- Databases: sorting a large database by Date is much faster. The first time you open an existing database, Studio builds the index this needs, so that first open can take longer.

### Fixed

- Chess.com: adding an account no longer fails when its archive lists a month without games.
- Coach: a Grok account without credits now says so instead of reporting that the subscription cannot be used.
- New Tab, Guide and Settings stay centred in wide windows.
- Feedback: the type choices wrap onto a second row instead of being cut off in some languages.

## 1.2.0

### New

- Library sync: "Sync with ChessRiddle" in the Library keeps your PGN files in your private Library on chessriddle.com. Every file is selected, also files you add later, and you can deselect single files. Saving a file updates its website copy. It needs a connected ChessRiddle account.
- Guide: Help → Guide explains every feature of Studio, in every interface language.
- Opponent preparation: open the new Preparation tab on a player's card to compare their over-the-board and online games with your repertoire, list the lines they play and your uncovered gaps, open a line with only their variations shown, and train those lines in a timed session.
- Opponent preparation: a "Minimum games" choice hides lines and gaps the opponent played only rarely, in the lists, in the opened file and in the training.
- Opponent preparation: use "Online opponent" in the Library to look up a Lichess or Chess.com account, download their games, and open their player card on the Preparation tab without needing a game in a database first; entering the same account again opens the card without downloading a second copy.
- Explorer: when you open a board from a database player's "Prepare on board" button, your reference database appears as an extra column beside the opponent's games and can be removed and restored.

### Improved

- Settings: the categories are grouped, and each page is divided into titled sections.
- Databases: sort the game list by White, Black, Result, Event and Site, not only by Date and Plies.
- Coach: choose the AI model in Settings → AI or with the model button beside Send.

### Fixed

- Windows: editing games in PGN files, deleting and moving them, PGN export and Lichess browser sign-in work again.
- A refused autosave no longer repeats on every board refresh with a stack of error messages.

## 1.1.0

### New

- Coach: ask an AI about the position on the board. It checks its answers with your own engine and can draw on your reference database and your repertoire. Sign in with ChatGPT or Grok, use an API key (OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter), or run a local model (Ollama, LM Studio).
- Assistant: an AI helper that explains Studio, takes you straight to the right setting and helps you write feedback. It needs a connected AI.
- Opponent preparation: link an opponent's Lichess and Chess.com accounts to their player card, import their online games in one step and see them beside their over-the-board games.
- Opening training: train all your repertoires for a set number of minutes. Lines that come up often in real games come first and are repeated more.
- Browser extension: an "Analyze in ChessRiddle Studio" button on Lichess and Chess.com opens a finished game in Studio. Get it for [Chrome](https://chromewebstore.google.com/detail/jjacoekjgdobdagnphpghaaecehnkaga) or [Firefox](https://addons.mozilla.org/firefox/addon/analyze-in-chessriddle-studio/); the Safari version is included in the Mac app.
- Notation: open variations are marked and counted, transpositions into other chapters are marked, and ChessBase diagram markers are shown.
- Undo and redo for every edit on the analysis board.
- Unsaved games survive quitting and crashes, and quitting offers to save them.
- Explorer: compare two databases side by side, merge several sources in the opening tree, pin the database panel, filter position search by time control. Filters are saved per database.

### Improved

- A new navigation row replaces the title row, the sidebar and the tab strip. Accounts, Engines and Settings open as tabs.
- Stronger last-move highlight with its own colour setting, arrows in six colours, and any engine can drive the evaluation bar.
- Game reports explain themselves, and a new report replaces the previous one.
- Settings can open directly at a setting, and a new Advanced section offers Reload, Clear saved data and Open logs.
- Windows and macOS installers are now signed (macOS also notarized), so the system no longer warns about an unknown developer.

### Fixed

- Many bug fixes across databases, analysis, engines and saving.
