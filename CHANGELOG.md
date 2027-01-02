# Changelog

What changed in each ChessRiddle Studio release. The release workflow copies a version's section into its GitHub release, so keep each section plain Markdown: headings, lists and links.

## 1.23.0

### Puzzles

- A puzzle line that ends with an opponent move is submitted at once, without the "Incomplete variation" question. If a correct line is too short, the puzzle stays open and you add the missing moves.
- After "Your line is too short", the message that the move limit has been reached no longer stays on screen.
- When the engine takes too long to check your line, "Retry" sends the same line again, beside "Next puzzle" or "Next exercise". Before, you could only go on.
- When chessriddle.com is still analyzing your line, Studio says so, keeps the line on the board and shows the result by itself as soon as it is there. You can go on at any time.
- When a puzzle can't be checked reliably, Studio says that it has been removed and that your attempt doesn't count.
- The themes of a local puzzle database are shown in your language and sorted into groups.

### Library and databases

- When a games file was deleted outside Studio, its entry in the Library says so and offers "Remove from Library". If the file held the games of one of your accounts, the next download creates a new file. Before, every further download failed.
- "Replace player name" lets you choose the existing name from the players of the file, so a typing mistake no longer ends without any change.
- When an action on a games file or database fails after you went to another page, Studio now tells you, with the name of the file or database.
- The Library opens at the file you selected last, and reacts much faster when it holds many files.
- When you drop several ChessBase or SCID databases at once, Studio says how many it left out, because it imports one at a time.
- The fields "Player" and "Opponent" above a list of games keep their names when a player is chosen.
- The search in "FIDE Player Info" also accepts a FIDE ID. The player card names every federation, in your language.

### Ratings and charts

- A player's Overview and Openings share their filters, and Ratings keeps its own, when you switch between them.
- Labels and lines of all charts are easy to read in every theme, and the games chart counts in whole games.
- With large text, the rating charts still show the lowest rating and the first date.
- The labels "Middlegame" and "Endgame" in the evaluation chart are readable and no longer cut off.

### Coach

- The Coach can read and edit each of several variations that start with the same move. Before, it refused them.
- The notice before your first question now names all groups of settings the Coach can read. Nothing new is sent.
- A switch for what the Coach may look up, changed while a database is being linked to a PGN file, keeps its new position.
- Escape in a list of the reading bar closes only the list and no longer stops the reading.

### Second window and dialogs

- A dialog opens in the window you work in, so you can type in it at once. When you close the second window, an open dialog moves to the main window with its text.
- The second window leaves out panels that the open board does not have, such as the Repertoire panel beside an ordinary game.
- Copying from the second window could fail on Windows: a PGN in Info, an engine line, and the game or a variation from the notation. This is fixed.
- A dialog you open from a menu has the keyboard at once, and "Rename tab" starts in the name field.
- Enter confirms in more dialogs that ask for a name.
- When an action in Version history, in the board layouts or while moving files fails, the message appears where you can see it.

### Settings and shortcuts

- The search in Settings also finds shortcuts, the options of a setting and AI connections, and the words can stand in any order.
- A shortcut you record is shown with the character on your keyboard. Before, Ctrl and - recorded on a German keyboard appeared as "ctrl + slash".
- You can save a recorded shortcut with the keyboard alone, and recording ends when you click elsewhere.
- "Reset all shortcuts" asks before it deletes your own shortcuts.
- Moving a folder to another drive shows its progress and can be cancelled.
- Save, Save a copy and Print are greyed out in the menu when the open tab is not an analysis board. Before, they did nothing there.

### Studio

- Coloured words are easier to read in every theme, most of all in Dark and Dim: the rating buttons "Again", "Hard" and "Easy", the "To train" badge, "Delete" buttons, error messages and the other coloured buttons, badges and icons.
- When you move through Studio with the Tab key, the ring around the current button, tab, switch, checkbox or slider is now easy to see in every theme.
- A switch, a checkbox or a slider that can't be changed right now is faded, for example during a Coordinates round. Empty checkboxes and radio buttons have a stronger border.
- Many translations are corrected, most of all in Traditional Chinese, Belarusian, Ukrainian, Russian, Polish, French, Norwegian and Turkish. Calendars, numbers and file sizes follow the language of Studio.
- Error messages say in your language what failed, instead of "I/O failure".
- The Guide comes back to the topic you read last while its tab is open. It now explains the second window, version history and how to restore files.
- Screen readers name the castling boxes, rating sliders and file fields.
- About has a new button, "Open-source licenses". It shows the licence texts of all libraries in Studio. The same list is in the file `THIRD-PARTY-NOTICES.txt` of every installer.

## 1.22.0

### Coach

- New: the Coach can work through a large task by itself, for example over many chapters of a repertoire or many games. It takes one chapter or game after the other, so you do not have to type "continue". A line in the Coach shows the progress, with pause, resume and stop. The job goes on after a restart, waits for games with unsaved changes and lists what it left out. Once it is paused or finished, "Undo all" takes back its changes, except where something was changed since.
- The Coach now also answers questions about Studio itself: how something works and where a setting is, with links to the page. It replaces the Assistant. With an AI connection set up, Help → "Ask the Coach" opens it.
- When Studio falls short, or when you ask for it, the Coach can prepare a message to Felix, who makes Studio. You can read it first, and it is sent only when you click "Send to Felix", or "Send" in the form that "Change" opens.
- The Coach can ask your engine about any position in every chat, not only at an analysis board.
- Moves, lines and links in an answer work while the answer is still being written.
- The Coach can change more settings for you, among them the theme, the language, spell check, the colour of the last move and automatic review.
- The Coach can edit the comment before a variation, and rename folders of PGN files.
- When the Coach lists the moves of a repertoire check that lose a certain amount, it asks ChessDB again about moves at or near that limit whose answer is older than an hour. Each listed move shows when ChessDB answered.
- Because the Coach sends new kinds of data, it shows its notice once more for each connection before your next question.
- When the sign-in of your chosen AI connection has ended, Studio says so and offers to sign in again. It no longer sends your question to another connection.
- "Notes from my annotated games…" leaves out games that were already read without a saved note, so they are not sent again. The checkbox "Include the games read before" adds them again.
- "Notes from my tracking sheet…" now also finds older games, shows more details to tell similar games apart, and says why an entry has no game.
- After you run a report on a game or change your repertoire, automatic review brings Insights up to date. New games are reviewed first.
- Insights says how often you left your repertoire only when at least one game could be compared with it.
- A review you asked the Coach for still runs when you edit the comments of that game in the meantime.
- Proposed training tasks you unticked stay unticked.
- In a narrow window, the Coach closes when a link in it opens a page, so you can see the page.
- When the sound output goes away while an answer is read aloud, the reading ends and the next one works again.
- When your microphone is disconnected during a dictation, what you said until then is written down. Large numbers, dates and times are read aloud correctly.
- On Windows, all voices of the Coach load again. Before, only the Chinese one did.

### Repertoires and training

- New setting "Default Panel for Repertoires": choose the panel a repertoire opens on. This setting and "Default Panel" now also offer the Report and the Coach.
- When the notation shows only part of a repertoire, the line above it names the position after which it starts. The arrow keys and "Go to end" stay on the lines you see.
- Drawn arrows and marked squares stay when you play a move. A click on an empty square still clears them.
- "Snap Arrows" and "Erase Drawables On Click" now also apply to the training boards and the position editor.
- In mixed training, the answers to "What type of puzzle is this?" stand directly under the question.
- A repertoire practice without a time limit that you continue on the next day counts for that day in the training log.

### Tabs, shortcuts and windows

- Open a game, a Library file or a link in a Coach answer in a background tab: click it with the mouse wheel, or hold Ctrl (Cmd on macOS) while clicking. In lists where Ctrl+click selects rows, use the mouse wheel.
- Save, New tab, Open File, Close tab and other window shortcuts now also work on Linux and Windows while the cursor is in a comment or another text field.
- Space presses the button you reached with the Tab key, also on an analysis board and in a practice session.
- Settings no longer lets you assign keys that Studio itself uses, such as Ctrl+1 to Ctrl+9 or F11, and says what they do.
- On macOS, shortcuts that the menu bar cannot handle, such as the + and − of the number pad, punctuation or Enter, now work for the menu's commands.
- Menu entries stay in place while a submenu is open.
- When one board tab crashes, the other tabs keep working. "Retry" loads only the broken tab again.
- Escape closes an open list or calendar first, and only then the dialog around it.
- Feedback, the custom pattern editor and the engine forms ask before they discard what you typed.

### Library and import

- Folders of PGN files can be renamed. The folder "Online games" keeps its name and is listed last.
- A single pasted game opens as an unsaved tab instead of leaving a file in the Library. Text that cannot be read is explained in the dialog.
- Your own games with Black open from Black's side when you open them by link, from the browser extension or from a scoresheet photo.
- The browser extension, from version 1.0.1, also shows its button on Chess.com's short game addresses, and no longer on the analysis page of a running game.
- A removed file you restore gets its type and tags back, and a repertoire also its practice progress.
- Text you typed into the PGN field of the Info panel is kept when you switch to another panel or tab.
- Changes the Coach makes to a PGN file show in the Library at once.

### Databases and players

- Add database → Web offers Ajedrez Data Correspondence as a cleaned file, without repeated games and without unusable ones, such as games without moves: 1,584,389 games instead of 1,660,476. An installed copy offers Update, which, after a confirmation, deletes it (including games you added to it) and installs the new file.
- Importing a PGN file no longer leaves out standard games that WinBoard or XBoard tagged as variant "normal".
- A player's Overview shows ratings separately for each website and time control, or for each kind of FIDE rating in a tournament database, instead of mixing them. For a player of a tournament database who has games over the board, it leaves out ratings from online games.
- Your own Ratings open on the website and time control you play most.
- The games chart counts games dated only by year, and the charts show long axis labels in full.
- A database or puzzle set you deleted can be downloaded again right away.

### Engines, updates and system

- An update no longer restarts Studio by itself. A notice shows the download, and you choose "Restart now" when it suits you. This applies to updates after this one.
- On Linux, databases no longer stop opening and the window no longer goes blank after Studio has run for a long time with many changes by the Coach.
- On Windows, engines find your endgame tablebases again when they could not read the folder's path.
- Emptying the Time field of an engine limit no longer sets it to almost zero.
- Spell Check now works on Linux when Studio finds a Hunspell dictionary for your languages. Settings says when it finds none.
- The Linux AppImage contains the current version of its web engine, with two and a half years of fixes.
- The language list shows every language under its own name, and more notices, such as the one for full storage, appear in your language.
- "Clear saved data" says what it deletes and how many games have unsaved changes.
- The installers now include the licence notice of the library that reads ChessBase files, cbvault.
- Screen readers announce errors in more dialogs and the number of settings a search found.

## 1.21.0

### Repertoires and opening training

- The list of positions where your repertoire holds several moves of yours can now settle them. "Train only one move" keeps the move you choose and pauses the others with everything after them. "Train only the main moves…" does it for the whole list after a preview, as one undo step. A position where this would pause a chapter's main line starts unticked and names the chapter.
- In a repertoire's tree that list covers all chapters. "Confirm" still keeps all moves in training.
- When training pauses at a commented move, the comment is now the main thing on the panel, in larger text. "Continue" is a small button below it.
- Your right answers and the moves Studio plays on the way to the next position now have the move sound.

### Coach

- New: ask the Coach to check your repertoire, or a part of it, against ChessDB, a free public database of evaluated positions. The check runs in the background, about one position per second, and goes on after a restart. The Coach then tells you which of your moves lose how much, with links to the positions, and remembers the moves you play on purpose. Before the first check a notice says what is sent to chessdb.cn, and nothing is sent until you accept it.
- The Coach can also settle positions with several moves of your own, one by one or for a whole repertoire file.
- Text you typed is no longer lost: in the profile, a task's comment, the training plan, a lesson and the review of an import, also when you leave the page, the Coach changes something meanwhile or a save fails. The Coach's editors ask before they close with unsaved text.
- Leaving a conversation while the Coach is answering keeps your question and the answer so far. A conversation that could not be saved is saved again later.
- An import goes on when you leave the Coach page, and its review is still there when you come back.
- A question that waits for the running answer is asked about the page you were on, and goes to the model you have chosen since.
- "Explain" on a key moment no longer replaces a question you are typing.
- A review stays when you edit a comment in the game, correct your name or switch a source off and on again. Studio brings it up to date without the engine.
- After an undo, all lists of changes show what can still be undone.
- The Coach no longer writes to a game you began to edit while it was answering.
- Changes the Coach makes to the open game no longer land in another game when you go to the next one before it starts to answer.
- Stepping through the days, weeks and months of the training calendar no longer makes the page flash or jump.

### Library sync

- Choosing another database folder no longer deletes the website copies of the databases in the old one. Sync of databases pauses, and Studio asks whether to keep or remove the copies.
- A file you unticked stays unticked when you restore it from the trash, rename it in the file manager, or turn sync off with the copies kept and on again.
- Turning sync off with the copies kept and on again goes on with the same website files instead of uploading second copies.
- When a file here and a file on the website only share the name, Studio asks which one to keep, or keeps both.
- Games downloaded from your online accounts, and an opponent's downloaded games, stay on this computer. Copies already on the website are removed after the next download of those games.
- A file you untick, delete or stop syncing on one computer is no longer uploaded again by another one. There it shows "Removed on another computer", with "Upload again".
- A file renamed on another computer is no longer taken for a changed one.
- Clicks in the sync dialog take effect at once, also during a long upload.
- Sync goes on by itself after a failed save. If the system's keyring cannot be read, the dialog says so.
- A new file without a game waits for its first game instead of showing a problem.

### Accounts and online games

- Studio opens without waiting for a locked keyring. The keyring asks for its password only when an account is used.
- You can cancel a sign-in to Lichess or ChessRiddle that waits for the browser.
- If you approve a different Lichess account in the browser than the one you typed, Studio names the problem.
- Signing in to Lichess again now also ends the old access on Lichess.
- When a ChessRiddle session ends during a puzzle, your solution is sent after you sign in again with the same account.
- An account card says when new games could not be fetched. New games are also fetched when you return to a Studio window that was hidden at the start.
- The explorer says when Lichess is still collecting a player's games, and asks again when you come back to the position.
- Importing a game by its link now works for Chess.com daily games, and says so when a Lichess link is not a game.

### Databases

- FIDE ratings now follow the event's name when a game has no time control: a game of a "World Rapid Championship" gets the rapid rating. Run "Replace ratings with FIDE" again to correct ratings filled in before.
- The folder with your downloaded online games is shown in the app's language everywhere.

## 1.20.0

### Opening training

- One number, "To train", now says what there is to train in a repertoire: the positions you have never trained and the ones up for review, without paused chapters. It is the same in the Library, on New Tab, under "Train openings" and on the Coach's Training page. Before, only positions up for review counted, so a freshly imported repertoire showed almost nothing.
- A timed run goes on with new positions until its minutes are over, the most played first. "New Moves Per Session" now limits only practice without a time limit. 0 still means reviews only.
- You can pause a single line: right-click its first move in a repertoire's notation and choose "Pause training from here". The move and everything after it leave training and opponent preparation. The line stays in the repertoire, dimmed with a pause sign, and still counts for coverage. If you play the paused move in training, Studio says so and asks for the other one, without counting a mistake.
- A position with an interval of a day or more is now due from 04:00 on its day, not at the minute of your last answer. If you train earlier than yesterday, all of today's positions are there. The same holds for lessons.
- A position you missed is asked again after three others, not at the end of the session.
- Two repertoire files with the same name are now told apart by their folder: in opponent preparation, in the training log, by the Coach, and when you save a copy or add lines.
- "Prepare for an opponent" now says when the repertoire could be read only in part.

### Repertoires

- An opponent's move at the start position that you have no answer to now has its own row above "Biggest gap".
- Creating a repertoire from a PGN and combining repertoires now say how many chapters are not part of the tree. Creating also says so when the PGN's own colour replaces the one you chose.

### Puzzles

- "Opening blunder" now lets you choose what to train: all openings, one opening or one of its variations. Find it by name or by playing its moves on a small board. The choice needs your ChessRiddle account and lasts until you close Studio.
- After a tactic whose first move was wrong, or whose solution you opened without a move, Studio now shows the explanation from chessriddle.com, if there is one.
- New setting "Ask what happened after a wrong puzzle", off by default and shown when you use the Coach: going on after a wrong puzzle opens the note first.
- "Progressive" now follows your result in offline puzzles: harder after a solved puzzle, easier after a missed one, the same level after a skipped one.
- "Analyze Position" on an offline puzzle opens only once the puzzle has a result. Before, it showed the whole solution of an open puzzle.
- Space plays the engine's best move once the answer is known, and X switches threat mode, as on the analysis board. This works in puzzles, training sessions and lessons.
- A puzzle that ChessRiddle has already fixed as rated becomes unrated when you then have the pieces or moves shown or ask for an opening blunder's hint.
- The solution tree marks each move as its own chip, so the main line is no longer one green block.
- A selected puzzle stays selected when you look at a wrong move and come back to the tab.
- Answers no longer wait while a large repertoire is uploaded to your ChessRiddle Library.

### Endgames

- Only a third of the Easy king and pawn positions are now a plain pawn run. In the others the king has to help.

### Training sessions and lessons

- The bar above a session's exercises shows the phase with its icon, the same as in the summary and on the website.
- After a click on a switch or a menu, Enter, Space and the arrow keys work on the board again.
- An open lesson tab now shows lessons that were added, changed or have become due since you opened it.

### Coach

- The Calendar now keeps your plan and your training apart. Each day lists what was planned and, below it, "Additional training". The week and the month show the plan in grey and your minutes in the colours of the areas.
- "Log training automatically" now also logs the rapid and classical games of your connected accounts and the time you work on your own finished games. Blitz and bullet count only if you switch them on. With your ChessRiddle account connected, puzzles you solve on the website or in the app count too.
- Online games and work on your own games also count toward a task of that kind and tick it. When you tick a task by hand, you can correct its minutes. Sessions under two minutes of the same kind count together per day.
- You can leave one week out of a weekly date: delete it and choose "Only this week". The .ics export leaves that week out too. Google Calendar gets every week.
- If the system's keyring is slow to answer at the start, the Coach now recovers its connection by itself. "Send" holds your question until a model can answer, and a failure is named with "Retry". Before, the Coach showed no model until you opened Settings.
- Dropping photos from a slow network drive no longer freezes the window.

### Notation and comments

- After a comment on White's move, Black's reply shows its move number again, on screen and on paper.
- In a comment, the space beside a word you retype stays. A link without "https://" is completed.
- Arrow keys and shortcuts no longer change a comment you have already left.
- Changing what the notation shows, for example "Show engine lines", keeps the current move in view.

### Print

- Printing a large repertoire no longer freezes the window, and on Linux no line is lost or repeated between columns.
- A printed game follows "Show engine marks" and "Show engine lines". Comments and the result print at the text size you chose.

### Board and keyboard

- Typed moves are read in the piece letters of the app's language as well as in English, for example "Sf3" in German.
- Shortcuts work on Russian, Ukrainian, Belarusian and French keyboards. On German ones, Y no longer also toggles the evaluation bar, Ctrl+Y can be recorded, and shortcuts you recorded with umlauts, punctuation or arrows now work for every action.
- Setting up a position: pieces can be chosen and placed with a finger, and a right to castle stays with its own rook.
- The description for screen readers is right while you set up a position that is not legal yet.
- A key pressed right after a click reaches the board.

### Engines

- When an engine fails, the message no longer names a harmless startup line as the reason. It adds the exit code or the command the engine left unanswered.
- An engine keeps the name you gave it when you install another build from the catalogue.

### Databases and files

- "Update games" for an online opponent keeps boards opened with "Prepare on board" on that opponent's games.
- Creating the collection of a new account no longer fails on Linux because of a file you deleted before.
- The question about unsaved changes now says what follows, for example opening another game, instead of always "closing".
- Icon buttons that cannot be used are now dimmed.
- New Tab opens faster when you have many repertoires.

## 1.19.0

### Library

- "Online opponent" now lets you choose the period and the time controls before a download. The confirmation shows both. Before, Studio always took the last three years without bullet and never said so, so an account with only bullet games could not be downloaded.
- If an online opponent download is larger than the size limit, the message now says what helps: a shorter period or fewer time controls.

### Databases

- Opening an online opponent from a downloaded file finds that player's link again.
- A player you select stays shown even when he is beyond the search's first rows.

### Online

- A Lichess or ChessDB request that fails now says why: a misspelled account, a rate limit, an expired sign-in, or a network failure. The request's address is no longer shown in the error.
- ChessDB shows its scores as soon as the ranked moves are known. The continuations replace those lines when they arrive.

### Opening training

- A "Train openings" run that you leave now counts the answers you already gave, including when you close the tab. The summary on the tab is shown only in the chapter that was trained.
- At the end of practice the moves, comments and evaluation bar come back as you had them.
- A right move you rated Again by hand comes back once more in the session.
- Practice offers the cards the repertoire file asks for now, including replies from other chapters and shared positions from a chosen move on.
- After the computer has slept, the practice clock is read again.
- In opponent preparation, a line that ends on his move, or whose only replies you marked as mistakes, is now a gap of its own kind, for example "No answer to 3. Bb5+". Mate, stalemate and positions answered elsewhere are no gap.
- Picking a defence under "You play" now trains that defence. Before, training asked the first reply in the file, and with a paused chapter it could rate the chosen move as wrong.
- "Chance" counts your own alternative move orders once.

### Puzzles

- "Analyze Position" now includes a promotion in the line. Before, the line stopped before it.
- Clicking the chosen puzzle database again no longer deselects it.
- Progressive no longer writes its 50-point step into your rating range. It takes the next harder puzzle when that step holds none, and says when the hardest puzzle is reached.
- One unusable, damaged or locked puzzle file no longer empties the whole list. The other databases stay usable, and that file is shown with its problem.
- ChessRiddle training now shows whether a puzzle is rated, locks that choice, and never trains with invented settings after a failed read of your account. An unrated answer leaves the shown rating unchanged. Undo and Delete before the first move keep the entered line. The daily limit and a locked keyring offer Retry. A submission refused because the sign-in had ended is sent again only after the same account is back.

### Endgames

- The Coach's record of an endgame names the first five wrong moves with their positions and a correct one, counts every wrong move as a retry, and says when the list was cut.
- Positions are mixed evenly by technique, then level, then position. The last 32 positions of the tab are left out while others remain.
- A shown promotion draws its piece beside the arrow. An underpromotion is shown only when it is needed.
- After a table set's install, every open Endgames tab reads the catalogue again.

### Version history

- A kept version now counts its practice copy as well as the file, so Settings, the version list and the 2 GiB limit show the space that is actually used. Versions from an older Studio are measured once at the next start.

### Files

- A file that is renamed while its folder is listed keeps its Library entry.
- A linked collection stays readable when a new file takes a deleted one's name.
- Closing Studio now stores what the page still has to write: a running puzzle's time, a book zoom, and queued Coach conversations. Before, a quit or an updater restart could restore the older value.

### Play

- A finished game now records how it ended and keeps that result. Analysis you add afterwards no longer joins the game or changes the score. The panel says why it ended, including a flag fall against a side that cannot checkmate.
- The Logs button still works after an engine game. Studio keeps the logs of the eight newest finished engine games. An aborted game keeps none.

### Board

- Setting up a position: a king no longer castles by itself, a click that puts a chosen piece moves no other one, and pieces can be dragged off the board with every "Ways to Move Pieces" setting. A press right after a dialog opened hits the right square.
- The wheel steps once per notch on the main board and the preview. Sideways movement and a wheel with Ctrl or Cmd step nothing. The preview follows "Scroll Through Moves".
- Castling arrows are drawn on the king's squares by one rule: variations, reviews, hints, engine lines and the last-move highlight.

### Report

- A game that transposes back into the repertoire is compared with it again.

### Books

- A heading that is printed twice in the same place, filled and outlined or slightly offset to look bold, is now read as one letter. Before, "King" could appear as "KKiinngg", so search missed it and the Coach read the doubled text.

### Scoresheets

- A short correction of a scoresheet no longer drops the rows it left out.

### Coach

- If something cannot be undone, or if a request is too long, the Coach says so. An answer without words no longer ends the turn. A failed answer leaves its question and what it saved.
- The Coach now sees both repertoires, says what a list leaves out, and takes its practice cards from the repertoire file rather than a stored deck.
- It can export your profile and records a missed puzzle move. A new game is stored in a linked collection too.
- A reviewed game opens by what it is, not by an old row. Games are found by reordered names and by year or month only.
- Foreign Word headings are read without depending on the language. Text and Markdown files in UTF-16 or Windows-1252 are read instead of being refused as damaged. Tracking sheets keep their readable rows and say what is missing. Text the Coach saw only in part is never replaced.
- A material save that is refused because a newer version exists keeps your draft. Replacing a Word file keeps the stored readings of the pictures it still has.
- Boards that were already read stay when one of a picture is not. A chapter is sent once per conversation. A move or line the Coach writes without a board is shown as words, without raw brackets.
- Training in a trainer tab that stays open is counted once, on its day. A takeaway keeps its kind of mistake, and a full note is named as such.
- Long tool results are cut where nothing is lost. The briefing's plan, weeks and notes stay whole, and the notebook is paged. A write always returns a change id for later questions. A sorting keeps its skipped ids, and every calendar item stays in the record.
- Database look-ups say what they leave out, and where a game starts.

## 1.18.0

### Application menu

- The menu behind the ChessRiddle logo is shorter. Three kinds of entries moved into "View": "Toggle Fullscreen", "Hide the header" and the entries for board layouts. "Help" holds the Guide, the Assistant, feedback and About. The Coach entry is gone, because the Coach tab is always beside the menu. The menu bar on macOS is unchanged.
- The menu is as wide as its longest entry, so entries no longer break onto a second line in a normal window.

### Analysis board

- If a PGN text you edit in the game's info contains an illegal move, Studio now changes nothing and names the move. Before, the rest of the game was removed without a message. An update of the PGN text can now be undone.
- Pasting a game whose variation contains an unplayable move now works: the variation ends there, and a notice says that moves were left out. Before, the whole game was refused.
- Evaluations that ChessBase writes into a game are now read correctly. Before, +0.40 appeared as +40.
- The board clocks, move times and reports now read a time control such as "90+30" or "90 min + 30 sec" as minutes for a game over the board. In daily games every move has its full time again, and on Lichess a side's first move costs no time.
- You can type a partial game date, for example only the year, and it stays as you typed it. Before, "1972" became January 1, 1972 or the day before.
- A clock time you are still typing is now saved when you go to another move.
- If you delete the final move of a game that ended by itself, for example by checkmate, the result Studio wrote goes away with it. A result you set yourself stays.
- The right arrow key now stops at the end of a game drawn by repetition. Before, it started again at the earlier position.
- An edit that changes nothing no longer marks a saved game as unsaved, and neither does a running engine.
- A game report no longer gives "!!" or "!?" for a sacrifice when the material was lost whatever was played. Existing reports are corrected when you open them.
- A game report now stops where the game ended. Moves you added after the end no longer count.
- Comments you edit no longer get a backslash before every bracket and colon, which other chess programs showed.
- With ChessDB as the engine, a game that reaches a won or lost tablebase ending can be saved again.
- The formatting buttons of the comment editor now light up for the text at the cursor.

### Opening training

- You can now train a single chapter of a repertoire for a set time. Right-click the chapter in the Library and choose "Train", or pick the repertoire and then the chapter under "Train openings".
- "Train section" does the same for a named section of chapters: right-click its first chapter, or pick the section under "Train openings". "Train from here" in the notation's right-click menu trains everything after a move.
- Such a session starts with the due and new positions and then goes on with the rest of the part, until the time is up or every position was asked once.
- One of your own moves that you marked as a mistake (?, ?? or ?!), and everything after it, no longer counts as part of your repertoire: Practice does not ask for it, and the coverage shows the real gap. The training history of those positions is kept and comes back when you remove the mark.
- If you delete a line and undo it, its positions keep their training history. Before, they came back as new.
- The keys for deleting and moving lines no longer change the hidden repertoire while you practice.
- The tree view of a repertoire no longer offers what it cannot save: clock times, the game end, the title and another start position. Before, Studio said "Saved" and dropped them.

### Coach

- The Coach can look a position up in the ChessBase opening books you added to the opening explorer: the moves with their results, average ratings and marks. Because it sends this to your AI provider when it looks something up, the Coach asks you once more to accept its notice.
- Your notes on ChessRiddle puzzles are now kept in the notebook, also when the training session they belong to is no longer stored. Before, they were deleted with the oldest sessions. The Coach can write, change or remove such a note when you ask it to.
- A training review now also names the offline puzzles and endgames you did not solve. Before, it only counted them.
- The Coach finds games, notebook entries and words in attached files without accents and apostrophes: "grunfeld", "kings indian" or "muller" is enough.
- When you ask the Coach to take back what it just did, it undoes only its last answer. If something cannot be undone, it says why.
- If you undo the removal of an area from your training plan, its tasks, sessions and materials belong to it again.
- The Coach changes calendar dates more reliably: it knows that a weekly date is one entry for all weeks, and when it moves the first day of a date over several days, the last day moves with it.
- If you change the address of an AI connection to another provider, Studio now shows the notices again before any of your data is sent there. Before, what you had accepted for the old provider still counted.
- If the file with your saved conversations, practice sessions or attached texts cannot be read for a moment, for example because another program locks it, Studio now leaves it as it is. Before, it was replaced by an empty one.

### Opening explorer

- In a large local database, the explorer answers positions beyond the first moves faster: it reads only the games that can contain the position instead of every game.
- The explorer lists its games by the stronger player's rating, the rating it also picks them by. Before, it sorted them by White's rating, so a strong game with the higher-rated player as Black could be many pages down.
- A game report with "Mark the novelty" finds the first new move faster in a large reference database.
- The first use of a pattern filter in the Games tab no longer makes the explorer prepare the search index again. Before, every search in that database prepared it anew until the filter's values were stored, which could take a minute each time or end in an error.
- The search for an opening by name finds names without accents and apostrophes, for example "reti" or "kings indian".

### Engines

- An engine's settings now list the tablebase folders and network files attached to it by name, and you can remove each one. An entry that Studio cannot open is marked "Not found". Before, a moved tablebase folder could not be taken off the list, and the engine did not start any more.
- Games in Play now follow the engine's settings on the Engines page. Only what you change in Play itself (threads, hash and strength) stays with that side. Before, Play kept a copy from the moment you chose the engine, so later changes never reached your games and a removed tablebase folder still stopped them. If a side already had an engine, it keeps its old threads, hash and strength: switch it to Human and back to Engine once to use the engine's own.
- If an engine does not start because an attached folder or file was moved, deleted or replaced, the message now names that entry.
- If you type an Elo while adding an engine from a file and clear it again, the engine can now be added. Before, Studio refused to save it.
- "Debug log file" is no longer offered in an engine's settings. If a file is still attached there, you can remove it.
- In Play, a PGN opening book now stops at "Maximum plies from the book". Before, the game began at the end of a random game from the book, and if that was mate or a draw, it was over at once.
- If you set up a position or use "Play from here", a PGN or EPD opening book no longer replaces it.
- If an engine's program was moved, deleted or replaced, Studio now says so. "Change engine program" (before: "Upgrade from catalog") also takes a file from your computer, and the engine keeps its settings, picture and color.
- An engine that has solved a position now shows its last result. Before, the board could stay at an early depth, and after ten minutes without news Studio ended the engine.
- The largest value of the "Size of Hash" slider now reaches the engine. Before, some engines ignored it without a message.

### Books

- Studio now finds the diagrams in books scanned on cream or grey paper and diagrams printed in colour. Before, no diagram of such a book had an outline, and "Select diagram" answered that there was none.
- The search in a book now finds words however they are printed: `Queen's Gambit` with a curved apostrophe, `Grunfeld` for Grünfeld, `Reti` for Réti and `Caro-Kann` with a long dash.
- A search with more than 200 matches now starts from the page you are reading. Before, it jumped to the front of the book and never reached the later pages.
- While you type, the search keeps starting from the page where you were reading, also if a shorter text already led to another page.
- If some pages of a book are pictures without text, the search now says how many it could not search.
- In books set in two columns, the search now finds phrases and divided words that run over the end of a line. The Coach also reads such a PDF column by column instead of mixing the columns.
- A book opens at the page where you left it. With "Fit width", it could move on by a page or two each time.
- Pages low in a tall window no longer stay empty.

### Library

- If a folder is on a network drive that stops responding, only that folder waits now. Before, one request to it also blocked local databases, engines and PGN files until the drive came back. After about 10 seconds Studio reports an error for the folder, and it works again as soon as the drive responds.
- If your databases, puzzles or engines folder is on a drive that does not respond, you can now choose another folder in the settings.
- "Remove Duplicates" now runs as a row in the Library with progress and "Cancel", and tells you how many games it removed. Before, it covered the window until it was done.
- The games of a tournament in a database load page by page, so large online tournaments open much faster.
- A large Library opens faster, because Studio no longer counts the games of unchanged files again.
- When Library sync downloads a newer version of a file, the Library shows its new games at once.
- If a folder was replaced, you can choose it again, and the message now says so.
- Photos of scoresheets stay when you move a database into a subfolder, when only a saved version contains the game, and when a drive was not connected at a start. Before, Studio could delete them.

### Windows

- Windows tools such as winget can now uninstall Studio without opening the uninstall window.

### Linux

- Closing Studio no longer leaves a crash report of the page process behind, which happened about once in five times.

## 1.17.0

### Analysis board

- Stepping through a game quickly is now smooth, with the engine on as well. While you step, the engine waits: it starts on the position where you stop, and its lines appear once the piece has landed. A single step still starts it at once.
- A new analysis board now starts your engines by itself: the engines you last started by hand, so you no longer click play on every new board. Pausing all engines does not make Studio forget them. Under "Start engines on a new board" in the Analysis settings, choose "Last used", "Off" or "All loaded engines".
- In a file of games, the transposition icon beside a move now opens the other game in a new tab, at the same position. Before, it replaced the game you were looking at.
- If several games of the file have the position, the transposition icon now lists them all, with date and result: first those with another move order, then those with the same moves. Click a game to open it. In a repertoire the list shows chapters.
- In a repertoire, the icon still opens the other chapter in the same tab. A button above the moves now takes you back to the chapter and the move you came from.
- While a menu is open, the arrow keys now only move through its entries. Before, they also moved on the board behind it.
- The report Studio makes of your own games in the background now shows the engine's better lines in the notation, each with a small engine icon. They are only shown: nothing is written into your game. Add a move or a comment to such a line and it becomes your own variation. "Better lines from a game review" in the Analysis settings turns them off.
- "Save to game" in the Report tab writes such a report into the game with one click: its evaluations, marks and better lines.
- You choose how strong the automatic reports are: "Quick (0.5 s per position)" or "Same as my own reports", for example depth 24. The choice is in the Analysis settings and on the Coach page, and applies to games reviewed from then on.
- In the notation's view options, "Show engine lines" and "Show engine marks" hide what a report added. Your own lines and marks stay.
- If a report is still running when you go to another game in the same tab, Studio now asks first. Before, the report was lost without a message and the engine kept calculating.
- A line from a report that you commented or continued is no longer deleted when you generate a new report.
- Making moves quickly in a game from your online games no longer ends in "This game changed on disk while you were editing" when nothing else changed it.
- When a stored game really did change while you were editing, your board now stays open with your version on it. A bar above it offers "Reload from disk" and "Save my version as a new game…". Before, the message replaced the whole board. Autosave waits until you have chosen.
- The Lichess explorer shows a player's openings again. Before, Studio refused the answers as unreadable. The statistics now appear as soon as Lichess answers, and the list of games below them loads separately.
- If a PGN file contains a move that cannot be played, the line now ends there, whether it is the main line or a variation. Before, Studio skipped the move and read on from the wrong position, so a line could show moves that were never in it.

### Opening training

- You can now choose what "Train openings" on New Tab trains: all repertoires, one folder, for example your Black openings, or a single repertoire.
- A folder in the Library has a "Train folder" button that trains everything due in it, and a repertoire's page has a "Train" button beside "Open chapter". Both start at once, for the minutes you last chose under "Train openings". Before, "Train" only opened the board, and only one chapter was trained.
- In a chapter's Practice panel, the button for all its positions is now called "Practice whole chapter". It was called "Practice Full Repertoire" although it never left the chapter. "Train whole repertoire" beside it trains all chapters.
- The start buttons in the Practice panel are smaller and stand side by side.
- An opponent preparation stays connected after "Update games". Before, its settings, ticks and progress could no longer be reached.
- When you come back to a preparation after changing your repertoire, or after new games were added, Studio searches again. Before, a gap you had already closed stayed in the list, and "Train" did not ask the new move.
- If you remove a linked account of an opponent, the games already downloaded from it are still found until you click "Update games".

### Coach

- The Coach can read its answers aloud. Click the speaker under an answer to hear it. While it reads, a bar above the question field lets you pause, skip to the next paragraph, change the speed from 0.5× to 3× and stop. The first time, Studio offers the speech program and a voice for the answer's language to download. Voices are there for German, English, Spanish, French, Italian, Dutch, Norwegian, Polish, Portuguese, Russian, Turkish, Ukrainian and Chinese.
- The sentence being read is highlighted, and the chat scrolls along until you scroll away yourself. Moves, evaluations and clock times are spoken in words, and the move being read is underlined in its line.
- For English you can choose between six voices, four male and two female, in the bar or under "Coach voice" in the Coach settings. A male voice reads by default where there is one. A voice you have not installed yet shows its download size and takes over only after its download; until then the present one stays. The settings list the installed voices and show the others on request.
- You can ask the Coach by voice. Click the microphone beside the question field, speak, and click it again or press Enter. Studio writes your question into the field, where you can still change it before you send it.
- Both run on your computer: neither the answer nor your voice is sent anywhere to be read or written down, and recordings are not kept.
- Stopping an answer now sends the question that waits for it at once. Before, it came back into the text field. Click the "Send now" arrow on the waiting question, or press Enter once more in the empty field; Stop and the Escape key do the same. If no question waits, Stop and Escape only stop the answer.
- The Coach remembers an answer you stopped: your question, what it had written so far, and what it had already looked up or saved. Your next message can simply correct or add to it.
- In the settings under Coach you choose when answers are read aloud by themselves: never, when you asked by voice, or always. The Coach's voice has its own speed there.
- Studio now writes finished training into the training log by itself: repertoire practice, ChessRiddle puzzles, offline puzzles, endgames and coordinates, with the time you were active and the number of exercises. Sessions under two minutes are left out. "Log finished practice automatically" on the Training page turns it off.
- The card for today on the Training page now shows what is due, your repertoire positions and lessons, with a Start button for each. A task can name its trainer: its Start button opens the trainer, and the task shows how much of its time is done, for example "6 of 15 min". This also works without an AI connection.
- The simple template for a training plan now has four areas: Calculation, Study, Play and Fix. It gives each the same time and explains what belongs in it. If you plan with the Coach, it works out the balance for you and tells you why. A plan you already saved stays as it is.
- "This week" on the Training page now counts sessions and finished tasks separately.
- The Coach can change which games count as yours, when you ask it to: it adds or removes one of your player names and switches a source on or off. Because it reads these names and sources for this, the Coach asks you once more to accept its notice.
- When the Coach rewrites your training plan, areas that keep their name keep their tasks, sessions and materials.

### Library

- A double-click on a file with your online games, or on another file with "Search games", now opens the search view with all its games. Before, it opened the first game of the file. Double-click a game there to open it. Enter on the file does the same.
- The version history of a game file or database now stays with its file. Before, a file you had not opened for a while could lose its history when Studio restarted: the versions were listed under "Versions of removed files" although the file still existed, and "Keep version history" of a database switched itself off without a message.
- After you restore the default Library folder from a backup or copy it to a new computer, the files in it keep their practice progress and version history.
- You can choose a folder again after it was deleted and created anew in the same place, for example a Library folder restored from a backup. Studio used to refuse it every time.
- Problems with the engine or puzzle folder are now explained in your language.
- Moving the Engines folder now works when a file in it was deleted or edited before. Until now a single changed readme made every attempt fail with "Moving files failed". Databases move too when one of them was deleted outside Studio.
- When you move your databases, puzzles or engines to another drive, Studio now makes sure the new folder is safely on that drive before it deletes the originals.
- If such a move is interrupted and the other drive is no longer connected at the next start, your databases, puzzles or engines are available again in the previous folder. Before, Studio kept them locked until the same drive came back. Copies that were already on the other drive stay there; delete them before you move to that folder again.
- If Studio is ended while it installs an engine or a Coach voice, for example by a power failure, the next start now deletes the half-unpacked files. Before, they stayed in a hidden folder and took up space.
- "Remove Duplicates" and merging databases keep two different Lichess or Chess.com games between the same players apart, even when both have the same few moves on the same day. Before, one of them could be removed as a copy.
- When copies of a game are merged, the game that stays now takes over the site, start time and annotator if only the removed copy had them.
- "Delete game" in a database now deletes only the game the question names. If the database changed in the meantime, for example through a Library sync, nothing is deleted, Studio says so and reloads the list.
- A quotation mark inside a PGN tag, as in `[Event "Memorial "V. Petrov""]`, no longer makes the game before it unreadable. The name keeps its quotation marks.
- If the drive fills up during an import, a merge or an index build, Studio now names the full drive as the reason.
- FIDE IDs stay with their players. A game you save from a database to another database or a file keeps them, and a side you rename in a PGN file no longer carries the former player's ID.
- The hint of an icon button no longer stays open after you click the button and move the mouse away at once.
- Studio now starts even if its list of stored folders and files is damaged or was written by a newer version. Entries it does not know are kept and work again after the next update; a damaged list is set aside, and you choose your folders again. Before, no window opened and there was no message. Going back to version 1.16.0 or older can still fail this way.
- Linux: your folders, databases, puzzles and engines stay available when the system gives their disk another internal number, for example with btrfs or after a restart with an external drive connected. Before, Studio treated them as replaced and refused them until you chose the folders again. If that has already happened to you, choose the folders once more.
- On Linux, a Library folder, database or engine on a FAT32 or exFAT drive, for example a USB stick, now stays usable after you plug the drive in again or restart the computer. Before, you had to choose the folder again each time. A file that was replaced in the meantime still has to be chosen again. If Studio already refuses a file on such a drive, choose it once more.
- Files and folders you create or export with Studio now get the normal permissions of the folder they are in. In a folder you share with other accounts, for example on a club computer or a server, the others can now open your PGN files, board images, databases and new Library folders. Before, they got "Access denied". Studio's own data and your sign-ins stay private. Files created earlier keep their permissions.
- A download of your online games no longer stops because you edited one of the stored games. Your edited version stays, and the new games are added.
- A game you delete from your online games stays deleted. Before, the next download brought it back.
- If a Chess.com download is interrupted, for example by a lost connection, the months already loaded are kept, and Studio goes on with the next month. Before, it started from the beginning.
- Your online games stay linked to their account after you restore the Library folder from a backup and choose it again.
- Large downloads on a slow connection are no longer cut off after an hour.
- Solving offline puzzles no longer copies the whole puzzle database for each puzzle. The next puzzle comes sooner, and Studio writes far less to your drive.
- In a database, the player search finds names in any order and without accents: "Magnus Carlsen" and "Muller" now find the player.
- If you search for games of one opponent and limit the rating, the limit now applies to the opponent and no longer to either player.
- When you update a downloaded database, it stays your reference database and keeps its place in the comparison, its sorting and the explorer filters for color, date, result, rating and time control. Only a chosen player has to be chosen again.
- Open lists of a database are now up to date after you delete, renumber or copy games, or after a sync downloads a new version. A selected game stays selected after renumbering, and a selection never points to another game.
- Your own tournaments now appear without a restart after you add games or another spelling of your name.
- Finding duplicates in a large PGN file is faster.
- A repertoire set to Black can be changed to White again under "Edit metadata", and the details beside the list now follow every change to the file.
- The "Move" dialog in the Library now shows each folder with its path and leaves out the folder the file is already in.
- When you search the Library, matches inside closed folders are now shown. Shortcuts such as Ctrl+T and Ctrl+W also work while a row of the list has the focus.
- Linux and macOS: creating, renaming and deleting files now also works on many network drives and other drives that lack some file functions, for example NFS, SMB or NTFS.
- Studio's window now opens even if a network drive with your files does not answer.

### Accounts and sign-in

- If your browser does not open when you sign in to ChessRiddle, Lichess, ChatGPT or Grok, Studio now shows the link with a "Copy link" button, so you can open it yourself.
- Linux: the AppImage now opens links and folders with your system's own programs. Before, on some systems, no browser appeared when you signed in.

## 1.16.0

### Analysis board

- If you work with two screens, you can now put panels on the second one. "Move to second window" in a panel's title bar, or in the menu at the end of the tabs, moves it to a window of its own: the database, the Coach, an engine, the notation or any other panel. One second window holds as many of them as you like, side by side. Everything stays connected: a move on the board updates the database there, and a click on a database move plays it on the board.
- The panels come back to their old places with the × in their title bar, or all at once when you close the window. Studio remembers the window and opens it again at the next start. If the second screen is not connected then, the panels are in the main window.
- The Coach can also be moved from the side panel and stays open in the second window when no game is open. You can drop pictures on it there.
- You can see the pieces move again when you step through a game. The movement used to lose its start while the rest of the window was still being drawn, so a piece could jump straight to its square. Every movement is now shown, and all three speeds of "Piece Animation" are a little slower. If you chose "Slow" because "Normal" was too short to see, try "Normal" again.
- Pieces glide more evenly from square to square, and they start moving sooner after you press a key. This is easiest to see when you step through a game quickly.
- In variations, the gold highlight of one of Black's moves sits evenly around the move again. Since 1.15.0 it ended right at the move's last letter, and the next move followed a little too close.
- In the notation's table view, a move is no longer cut off behind its clock time. This happened where the notation is narrow, as in a database's game preview next to a large board. The move now always keeps its full width. A clock time that does not fit beside its move is not shown, and never cut in half. Widen the notation to see it again.
- When you pick an item in a menu very quickly, the keyboard focus now stays where the action put it. Before, the closing menu could take it back, for example when two engine windows traded places with the keyboard.
- In the Review panel, a mark that came with the game, such as a ? from a Lichess import, is now labeled "Game" instead of "You", and "Explain" asks about it as the game's mark. "You" is kept for marks you set or changed yourself. The Coach no longer takes such a mark for your own judgement.
- A game from a file no longer flashes when the file changes on disk or the Coach writes a comment into it. The board stays while Studio checks the file again.

### Repertoires

- You can now pause the training of a repertoire you do not play at the moment. In the Library, choose "Pause training" in the file's ⋯ menu, or right-click a single chapter in its list. "Train openings", the due counts and opponent preparation then leave it out, and the Library marks the file "Paused", or "Partly paused" when only some of its chapters are paused. Its moves and your practice progress stay, and you can still practice it in its own tab. "Resume training" brings it back.
- The pause is stored in the chapter's PGN, so it reaches your other computers through Library sync.

### Opponent preparation

- Preparing for an opponent now takes a few clicks. On the New Tab page, "Train openings" has "Prepare for an opponent": enter the name, choose the color and the minutes, and start. The training asks the moves that are most likely to come up against this opponent.
- The training follows the lines the opponent really plays. Until now, one game from years ago could bring in a whole repertoire file. Now it asks your move in the positions the opponent's games reached, in whatever move order, and your next answer where those games end. Time left goes to the most common replies from your reference database, and Studio says how many of those there are. If you want everything below these lines, or only these lines, choose it under "Train".
- Every line shows the chance that it comes up when you play your repertoire. Newer games count more, and the likeliest lines come first, also in the list of gaps.
- You choose what to train: the lines are grouped by the opponent's first move, and each group and line has a tick. A first move the opponent gave up years ago starts unticked. Where your repertoire has several defenses, pick the one you want to play; Studio remembers it for the next opponent.
- "Automatic" is the new period: the last 3 years, and more if the opponent has fewer than 20 games in them. The control shows which period it took, and its list explains the rule. Hover over "Chance" to read what the percentage means.
- A preparation you trained is kept with its settings. The last five are listed under "Train openings" with the number of positions you have trained since, and "Continue" takes you straight back into it. The lines are read anew each time, so your changes to the repertoire and new games count.
- The preparation follows the opponent through another move order. When his games leave your repertoire with a move of his and come back to it within a few moves, a line he reaches only this way shows his moves with "transposes into your line", the training asks your moves from that position on, and those games no longer count as gaps. A first move of his that is not in your repertoire but leads back into it gets a group of its own.
- When the training asks a position the opponent reaches only in another order, the card names his moves, for example "Poysti reaches this position in another order: 1. c4 f5 2. g3 Nf6 3. Bg2 g6 4. Nc3 Bg7 5. d3". The board still plays your repertoire's moves.
- A first move the opponent gave up counts less. At his first move, a dated game now counts half when it is one and a half years older than his newest game; deeper in the lines this stays three years. Games without a date are not affected by this. A move he often played years ago keeps a small chance, so you can still tick it if you expect a surprise.
- Moves in the preparation lists no longer break across two lines inside a move such as O-O.

### Coach

- The Coach can now do in Studio what you can do yourself, when you ask it. It puts a principle in focus or takes it out, brings back an archived entry, renames, sorts or removes your kinds of mistake, and deletes notebook entries, game notes or materials. It corrects a game's names, result, event and date, creates games, adds lines and chapters to your repertoire and creates new repertoire files. Every change is listed in its answer and can be undone there, except a new repertoire file and a changed setting.
- The Coach opens things for you: a page, a game at the move it talks about, a repertoire file or chapter, the practice of a repertoire, or a trainer, each in its own tab. It also reads and changes Studio's display, board, sound, notation, practice and puzzle settings and tells you the old and the new value.
- It never deletes files or databases, never changes the moves of a game, posts or sends nothing on your behalf, spends no money, and leaves its own connections, keys and switches to you. The switch "Game comments" under the Coach's write access is now "Games and repertoires" and covers both.
- The Coach now also sees your offline puzzles and your endgame training: the first result of each puzzle, and each endgame you solved or left after a move. The Coach's notice names this and the settings, so every connection asks you once more.
- The Coach can now point to a move of any of your games, not only of the game on the board. Point at the move to see the position on a small board. Click it, and the game opens at exactly that move, while your board stays as it is. This works for your reviewed games and for games in your databases, also when you come back to an older answer with another game open.
- The same works for lines that start in another game: you can step through them in the answer, and the arrow opens the game where the line starts. There you can insert the line as a variation.
- The Coach now also sees the ChessRiddle puzzles you solve on the website, in the app or in Studio on another computer, once your ChessRiddle account is connected. Ask it to review your training, and the results count together with the ones from this computer. It can look at any single puzzle closely, with the moves you entered. Puzzles from rated Duels are part of it and are named as such.
- Arenas you took part in have a section of their own in that review, as soon as they are over. So the Coach can tell you, for example, that you solve a type of puzzle in training but miss it against the clock. Riddle Streak and unrated Duels stay out. The Coach's notice names the new data, so every connection asks you once more.
- The Coach can now link into your repertoire: to a file, a chapter, or the exact position you are talking about. Point at the link to see the position. Click it, and the chapter opens there in a tab of its own, with your arrows, colored squares and comments, while your game stays as it is. The link still works after you rename or move the file, and in older conversations. If the place is gone or could mean several chapters, Studio says so and opens nothing.
- The Coach now calls the chapters of your repertoire by the names you see in Studio. Chapters imported from ChessBase could all have the same name for it before.
- With a Google Gemini key, the Coach now starts with the new Gemini Helium at medium effort. Gemini 4 Hydrogen stays in the list of recommended models. A model you chose yourself stays as it is.
- The Coach now sees the arrows and marked squares in your repertoire and in the game on the board, and your notes at the position it looks up. If you draw a prepared answer as an arrow instead of entering a variation, tell the Coach what your colors mean, and it can take them into account. Because this is new data for your AI provider, the Coach asks you once more to accept its notice.
- A picture you add to a question stays there when you switch to another tab and come back, as your text already did. The Assistant now keeps both, too.

### Training

- The variation tree of ChessRiddle puzzles looks like the website's: two moves in a row, with White's and Black's moves side by side, and no second frame inside the card. A bin beside the last move of your line deletes that move while you solve.

### Player statistics

- The period in a player's Ratings tab is easier to choose. The buttons, the chart and the slider now stand together, the first and last day are always shown below the slider, and the game count names its period. The slider runs evenly through time: half of it is half of the years. Move it back to its full width, and "All time" is chosen again.
- A player in a database now has the buttons 1 year, 5 years, 10 years and All time. Ratings of online accounts keep the short periods from 7 days.
- You can now tick several time controls at once on a player's card, for example classical and rapid without blitz and bullet. The same works on your own statistics under Accounts, in Overview and Openings.
- The Openings tab of a player in a database has the same filter, so you can look at an opponent's classical and rapid games only. It counts for the over-the-board and the online games. "Prepare on board" takes your choice along: the database panel opens with these time controls set. "Analyze on board" on your own statistics under Accounts does the same when the statistics show a single account.
- "Last games" on a player's card follows the filter: it lists the last ten games of the time controls you ticked, and only those of the website you chose.
- Games whose time control is not given have their own entry, "Not stated". They used to count as classical. Tick both to see them together.
- On a player's Ratings tab, the first row keeps its gap below the card's tabs, also when the player's games are all of one kind and the Standard, Rapid and Blitz switch is hidden.
- Sliders with two handles, such as the period or a rating range, stop exactly where you let go, also when you let go quickly.

### Databases

- The games list now shows the time control of each game, so you can tell a 3+2 blitz game from a 5+3 one without opening it. Hover over it to read it in words. Click "Time" to sort the games by length. The column appears where games state a time control.
- The preview of a game whose time control was written in minutes, such as "3+2" or "90+30", no longer reads it as seconds.
- "Remove Duplicates" keeps every scoresheet photo. A copy with other photos is merged only when its photos fit beside the kept game's, up to four. Otherwise both games stay.
- When you change a game's event to a tournament that took place more than once in a year, the game now goes to the edition its date lies in. The other games of that tournament stay where they are.

### Languages

- ChessRiddle Studio is now available in Dutch: the whole app, the Guide, the piece letters in the notation (K D T L P) and the voice that reads visualization puzzles aloud. Choose "Nederlands" in the settings under General. A new installation starts in Dutch by itself if your computer is set to Dutch.
- It is also available in Indonesian, Japanese and Hindi, each with the whole app and the Guide. Choose "Bahasa Indonesia", "日本語" or "हिन्दी" in the settings under General. Indonesian has its own piece letters in the notation (R M B G K) and the voice that reads visualization puzzles aloud. Japanese and Hindi keep the English piece letters, and that voice speaks English there for now.

## 1.15.0

### Analysis board

- A game that already has a report now opens with it: your latest report, or the one Studio made in the background for your own games. The chart, the key moments and the marks in the notation are there at once. They are only shown, so nothing is written into your game, and your own marks stay.
- "Generate report" is a small button now, and the second one below it is gone. Pointing at "Regenerate" says what it does.
- Games with many variations are easier to follow. The first move of every side line is in bold, and a side line with more than three moves, or with comments or lines of its own, has an arrow that folds it to its first moves and its size. "Collapse all lines" in the notation header turns the whole game into a table of contents, and "Expand all lines" opens it again. In a repertoire with named positions, the button still folds those.
- You can see where you are: the current move is filled in gold, gold lines mark the side lines around it, and a row above the moves shows the way there, such as "Main line › 2. d4 › 8. Bd3". Click a part of it to go back.
- Moves and comments in the notation now have even line spacing, so more of the game fits on the screen. All text of a variation starts at the same edge, and deeper variations are set in clearly. In the table view, moves, comments, diagrams and variations start at one edge beside the move numbers. A semicolon that stands alone before a linked game is no longer shown; your file keeps it.
- In light mode, the colors of moves with a mark such as ?? or ! are stronger, so you find them more easily. Blunders gain the most.
- The tabs beside the board (Analysis, Report, Database and so on) stay on one line in a smaller window. Where the names do not fit, only the open tab shows its name and the others show their icon. Point at an icon to see its name. The line is never cut off: the tabs keep its height when you make the panels around them larger.
- A panel never gets smaller than its title bar, and the tabs never lower than their line. Panels that were squashed before open with their title bar again. A line you drag can now use all the free space above or below it: with Database, Repertoire and the tabs squashed above the notation, drag the line below Repertoire down, and the tabs move along while the notation gives the space.

### Library

- For the games you download from your Lichess and Chess.com accounts, "Open database" is now "Search games". It opens the same view as before, with filters and player and opening statistics. The games stay in their PGN file, so nothing is converted or moved.
- Pointing at the "Files" heading no longer shows the name of the folder on your disk. You find the folder in the settings, under Files & folders.
- Writing comments in a game from your Library no longer ends in "This game or its file is no longer available". Studio could lose track of the file when it looked through your folder at the very moment it saved, which happened often on slow disks.

### Online accounts

- "Analyze in ChessRiddle Studio" in your browser now opens your own finished Lichess and Chess.com games as the stored game in your downloaded games, so your analysis is saved there and nothing exists twice. A game that is not there yet is added first, casual Lichess games included. This works for accounts whose games you have downloaded once. Other players' games open as before.
- Studio fetches the new games of these accounts by itself when it starts, so your statistics and the Coach stay up to date without a click.
- A game without a start time that you saved into an account's file, for example one opened from Chess.com, no longer stops every later download of that account.

### Databases

- A repertoire or game no longer disappears and comes back every few seconds with "The file is not responding" while Studio prepares a large database for searching. Long database work, such as searches, imports and merges, no longer holds up the check of your open files.
- Studio no longer prepares a database again when none of its games changed. Databases you already have may be prepared one last time.
- Games and tournaments with an unreadable date, shown as "NaN-NaN-NaN" or "øøøø.øø.øø", no longer stand at the top when you sort by date with the newest first. Entries without a known date come last there. Studio prepares each existing database for this once, when you first open it, which can take some seconds for a very large one.
- Player cards, a player's tournaments and the results of the opening explorer stay on the screen while Studio reads your games again. Before, they could disappear for a moment and lose the filters you had set.

### Coach

- The mistake tally can count games of one time control only, so rapid games with full notes no longer mix with your classical statistics. The buttons appear beside the tally once your game notes cover more than one time control. Your choice is remembered and also applies to the kept counts of your principles and to new training reviews.
- When the Coach adds comments or variations to one of your games, the board keeps showing your side, and the Coach can go straight on to write the game note. Before, a change to one downloaded game could keep the Coach from finding your reviewed games again until Studio had gone through them once more.
- The Coach now sees the engine's evaluation after every move of your reviewed games, not only at the mistakes, and knows which engine made the review, how long it thought and how deep it got. You can ask about any move, for example one you spent five minutes on. Games that are already reviewed get this by themselves, without a new analysis.
- You can ask the Coach to have your games reviewed, up to 20 at a time. It knows which of your games have no review yet and why, and puts the ones you ask for first. This also works for games older than 12 months and with automatic review off. Your engine reviews them in the background while you go on, and nothing is written into your files.

### Training

- After a puzzle, the Variation Tree keeps its step buttons and a readable list of moves in a small window and with large text. Where the room is short, the column scrolls.

## 1.14.0

### Library

- The right side of the Library is tidier and looks the same for every file, repertoire and database: the name, type and number of games at the top, one row with the everyday actions, and everything else in the ⋯ menu at the top right. One button is gold: the one that opens what you selected.
- The games you download from your Lichess and Chess.com accounts no longer show a block of database tools above their games. "Explore" is now "Open database", and replacing a player's name has its own small dialog.
- "Remove Duplicates" and "Remove Empty Games" now ask before they delete anything.
- The heading of your files no longer shows the name of the folder on your disk, which read like a description of the files. It appears when you point at the heading. Files with games are labelled "Games" instead of "Game".

### Coach

- Ask the Coach to review your training whenever you like: a week, two weeks or any period up to three months. It now gets the whole period at once: your results by type of puzzle beside the same time before, your rating changes, why puzzles failed, all your notes and every puzzle you missed. Before, it had to open your sessions one by one and could leave some out.
- Write a note about a ChessRiddle puzzle you solved, too, for example that it was only a guess: "Add a note" stands where "What happened?" stands after a wrong puzzle.
- Notes work without the mouse: N opens the note, Ctrl+Enter (Cmd+Enter on a Mac) saves it, and Enter goes on to the next puzzle. Saving a note never starts the Coach.
- The Coach no longer counts your tournament games as online games when Lichess or Chess.com only relayed them. Games it has already reviewed are corrected by themselves.

### Analysis board

- Dragging the line between two panels now resizes only the panels on both sides of it. Before, every panel above the line grew or shrank with it: with Database and Repertoire above the tabs, the line below Repertoire mostly resized Database. A panel that is down to its title bar passes the push on to the next one, and gets its size back when you drag back without letting go.

### Databases

- "Lumbra + Lichess" keeps tournaments together when Studio builds it. Where the two sources name a tournament differently, its games used to end up under both names: the Candidates 2026 showed 26 games in one entry and 30 in the other. Now they are in one entry. Groups such as Open and Women stay separate. If you already have it, its card on the Web tab of Add Database now says that an older version built it: click "Update" there to build it again.
- A tournament now shows a cross table in place of the simple leaderboard: who played whom, with points, ratings and performance. A round robin is a grid with the Sonneborn-Berger score, an open has one column per round, and a match one column per game. Click a result to open its game.
- A player's Ratings tab no longer mixes different ratings in one curve. It shows Standard, Rapid and Blitz apart, and the results count only the games of the rating you look at. A game without a time control is placed by its event's name, so a "World Blitz Championship" game counts as blitz.
- The official FIDE history now appears by itself when the player's games name one FIDE ID. For other players, "Show official FIDE rating" lets you choose the FIDE player once, and Studio remembers it.
- Games played online have their own "Online" choice with results only, because their ratings come from different scales.
- Time controls written in minutes, such as "90+30" or "15+10", are now read correctly: "Fill missing ratings" and "Replace ratings with FIDE" took a 90+30 game for rapid. Replacing also no longer skips over-the-board tournaments that Lichess relayed.
- The board explorer's time-control buttons, the player card's time-control filter and the Coach read those time controls the same way, and also a time control in words such as "90 min + 30 sec" or "Rapid". In "Lumbra + Lichess", Classical used to miss about 180,000 games written as 90+30 or 60+30, and Rapid missed about 50,000 written as 15+10 or 10+5. Each database's search index is built once more on its next search, and the Coach puts your reviewed games under their right time control by itself.

### Practice

- "Train openings" starts at once. Before, it could wait for minutes while Studio counted how often your positions occur in the reference database. The count now runs in the background, and the remaining cards are put in order as it finishes.
- After a move with a comment, training says that it is paused so that you can read the comment, and "Continue" stands out. Space continues, too.

### Chess books

- Read a chess book page by page: "Fit page" shows one whole page beside the board, and the mouse wheel turns the pages. "Fit width" keeps the long list of pages. Studio remembers which of the two you used.
- Zoom a book page with Ctrl (Cmd on a Mac) and the mouse wheel or with the new buttons. A large page is drawn sharply.
- Your last books stand in the list on the New Tab page with the page you were on. Click one to read on there, also when its tab was closed.
- Open a book's table of contents, and search for a text in it: Studio marks every place it stands and steps from one to the next. Both need a PDF that has them; a scanned book holds no text to search.
- Putting a diagram on the board now says what is missing. "Who is to move?" stands out until you choose, and the button "Put on the board" (before: "Analyze") names what it waits for. Reading the diagram with AI is now a small option under the book's picture.

## 1.13.0

### Coach

- The Coach now writes your chess background with you. Tell it about your chess in the chat, dictated or typed, over as many conversations as you like: it keeps what matters, shows you a draft and saves exactly that text when you agree. Later it adds new facts to the section they belong to. Before, it could only store your whole message.
- The Coach replaces or removes saved background text only after you agreed, and never over a change you made in the meantime. You can undo everything it writes there.
- When a text is too long for a profile field, the Coach now learns by how much and shortens it, instead of guessing. It also keeps your chess history in the background and no longer in "Anything else", which is for the few facts it needs in every answer.
- The Coach now sees your ChessRiddle Training in full: every line you submitted with all its side lines, submissions that were right but too short, why a puzzle failed, the puzzle's rating and yours, its type and your guess, and the difficulty you asked for. It also gets totals for each session, such as how often you missed the opponent's best defence, and can look at all 200 stored sessions. This applies to puzzles you solve from now on; earlier ones keep what was stored then.
- When the Coach talks about one of those puzzles, click its number to open it on an analysis board, with everything you submitted, the correct move, the solution and the reason it was judged as it was.
- After a wrong puzzle you can tell the Coach what happened: "What happened?" beside "Feedback from the Coach" takes a kind of mistake from your notebook, a few words of your own, or both. It is optional and appears once the Coach is set up.
- The Coach knows the ways you can train in Studio: the offline puzzles, ChessRiddle and its modes, endgames, repertoire practice and your own lessons. It can explain how ChessRiddle judges an answer and suggest what fits your goal, starting from what you already use.
- The Coach's notice names the puzzle data above and that the Coach looks up whether a ChessRiddle account is connected, so every connection asks you once more.
- With a ChatGPT sign-in, the AI features start with GPT-6.3 Astra at Medium effort, the Coach included. If your account does not have Astra yet, they start with GPT-6.2 Sol. A model or effort you chose yourself stays.
- Saving an attached text file no longer adds line breaks inside very long paragraphs (more than about 16,000 characters without a line break).

### Repertoires

- A repertoire's parts are now called chapters, because they are collections of lines rather than games: the Repertoire tab switches between Tree, Chapters and Lines, and a repertoire in the Library counts its chapters and offers "Open chapter" and "New chapter". Real games stay games.
- The Folders view is now called Lines, and you sort lines into groups, so they cannot be confused with the folders in the Library. Folders you already made are your groups. Until you make the first one, a short note explains what lines and groups are.
- A chapter's tab has a button with the repertoire's name that goes back to the whole repertoire, and its first view is now called "This chapter".
- The start page of a repertoire explains itself. "Gaps in your repertoire" now names the opponent move you have no answer to and how many games it was played in, your coverage shows as a percentage, and the table's headings explain themselves when you point at them.
- "Next gap from here" (before: "Go to your next gap") no longer leads to positions where nothing is missing because the answer stands in the repertoire by another move order. A line that ends in checkmate or stalemate no longer counts as a gap either.
- The same page shows how many positions are due with a button to Practice, lets you name the position on the board with one click, and groups what is worth a second look: positions with several moves of yours, and open variations. The duplicate "Lines from here" button is gone where the Lines view does the same.
- Find the chapters of a repertoire that hold the position on the board: turn on "Only chapters with this position" above the list in the Repertoire tab's Chapters view. Variations and other move orders count, the list follows the board as you move, and a chapter you open from it opens at that position.
- Go through a repertoire's chapters in one tab. A chapter of a repertoire with several chapters has the Chapters view in its own Repertoire tab, with the open chapter highlighted: click another chapter to show it in the same tab. A chapter opened from the Chapters view keeps that list in front.
- Rename a chapter without opening it: right-click it in the Library or in the Chapters view and choose "Rename chapter".

### Board

- Coordinates can stand outside the board, where no piece covers them: choose "Outside the board" under Settings → Board → Coordinates.
- Put a border around the board with Settings → Board → Board Border and pick its color. With outside coordinates on, they stand in the border.
- The clock field in Annotate is now a small field on one line with its label, so you no longer click into it when you want to write a comment. Entering times works as before.
- The further symbols in Annotate now follow one another without a half-empty row in between, so they take less space.
- A marked square now has a rounded-square outline instead of a circle, which crossed the piece standing on it. Printed diagrams show the same mark.

### Training

- A ChessRiddle puzzle now opens before the opponent's last move. After a second the move is played on the board, as on chessriddle.com. Press the key for the next move to play it at once.
- Studio follows "Show Opponent's Last Move" from your chessriddle.com settings. With it off, a puzzle starts at the position to solve and the opponent's move stays hidden until the result.
- Three new ChessRiddle modes train seeing the board in your head, as on the website. Pre-moves lists the moves that were just played while the board still shows the position before them. Pieceless shows an empty board and a list of the pieces. In Opening blunder you first find the opponent's mistake in an opening, then refute it. All three count for one visualization rating, and the Coach sees them too.
- Evaluation is the next ChessRiddle mode: you judge a position with a number from -5 to +5, using the bar beside the board or the field in the panel. The answer shows your estimate beside the engine's, the range that counts and how it lies on the bar, and the board is then free for analysis. It has its own rating, and the Coach sees whether you tend to overrate White or Black.
- Conversion and Resistance join the ChessRiddle modes. In Conversion you are clearly better and find the move that keeps it that way; in Resistance you are worse and find the toughest defense. Each takes exactly one move. Both count for your positional rating, and your mistakes come back under Mistakes.
- ChessRiddle now explains the solution in words after a Positional, Evaluation, Conversion or Resistance puzzle, where chessriddle.com has a text for it. The explanation stands above the engine in your language, with the moves in your notation. Click its move to see it on the board.
- New in the Puzzles tab with ChessRiddle selected: Training session, the guided training from chessriddle.com with warm-up, main part and cool-down. Quickstart puts puzzles of several types and coordinates rounds together from a length, a focus and a difficulty; "My plans" starts the plans you made on the website. Pause and go on later, here or on the website: both know the same session. If a result cannot be saved, the session waits, so nothing is lost or counted twice. At the end you see your accuracy in each phase, the time and your rating changes. It needs ChessRiddle Gold. Plans are still created and changed on the website.
- New on the New Tab page: Coordinates. Find the square whose name is shown, or name a marked square, in rounds of 30 seconds or without a limit, from White's or Black's side, with or without coordinates and pieces. It works offline and without an account. With a connected ChessRiddle account, 30-second rounds count for your personal record there. The Coach sees your finished rounds and the squares you missed.
- With "Show moves" on, ChessRiddle puzzles that you answer with moves are unrated, as on chessriddle.com. Turn it off to play for rating.
- Where several moves continue a line in a ChessRiddle puzzle, a training session or a revealed lesson, the next-move key and button now let you choose one on the board, as on chessriddle.com. Before, they always followed the first line.
- The empty engine card under a ChessRiddle puzzle or a lesson is gone while you solve: the variation tree gets its space, and the engine appears once the answer is shown.
- Ask the Coach about a whole training session: its summary has the button "Feedback from the Coach". The Coach now gets the puzzles and the coordinates rounds as one session, with the plan, your results in warm-up, main part and cool-down and your rating changes, also when you paused in between. For Pre-moves puzzles it sees the moves that were announced. This applies to sessions from now on. The Coach's notice names the new data, so every connection asks you once more.
- The Coach now sees when a training session really started, including the time for its first puzzle, and how many minutes you spent on it.
- The switch between ChessRiddle, offline databases and your lessons stays on one line whenever its labels fit, which leaves more room for the variation tree.
- The switch between ChessRiddle, offline databases and your lessons keeps normal corners when a narrow panel stacks it. It turned into an oval that cut off the selected option.
- In ChessRiddle puzzles with "Show moves" off, the board marks the king that is really in check. When Black was in check, it marked the white king.
- "Show a correct move" in the Endgames trainer now leads to the win: it shows the winning pawn move when there is one. Before, it could send your king back and forth until the position repeated and there was no correct move left to show.
- A voice can read Pre-moves, Pieceless and Opening blunder puzzles aloud. Turn it on with the speaker button beside the moves or pieces, then play, pause, go back or forward, or click a move to hear it; the piece or move being read is marked. Five speeds are on offer, and Space plays and pauses. It is the recorded voice of chessriddle.com in English, German, French, Italian, Polish, Portuguese, Russian, Spanish and Turkish; in other languages it speaks English. The switch and the speed are shared with the website.
- The ChessRiddle mode menu is sorted like the website's, with puzzle modes and visualization modes in their own sections and a check mark at the current mode. Point at a motif in the motif picker to read what it means.
- The Endgames trainer shows every endgame as a card with its pieces, instead of a drop-down list.

### Library

- Deleting and moving a database is easier to find: every database in the Library has a delete and a move icon in its row, as files do. Its details now go from common to rare, with the tools you seldom need folded away under "Advanced tools".
- One "New folder" button replaces the two at opposite ends of the top bar and asks whether the folder goes in Files or in Databases. Every button there has an icon.
- "Link existing collection" is now called "Link to a PGN file" and explains what it does. You find it under "Advanced tools".
- Select a folder to see what it holds: repertoires with their chapters, other files with their games, and subfolders. Each repertoire shows how many positions are due, with a "Train" button.
- "Combine into one repertoire…" appears once a folder holds at least two repertoires, and says what it makes.

### Databases

- The big game databases you download are already cleaned. Lumbra's Gigabase, the Lichess broadcasts and the combined "Lumbra + Lichess" hold each game once, also when the copies spell the names differently, lie some days apart, or one of them stops early. The kept game takes over what the other copies know: the result, the full date, the round, the opening code, FIDE IDs and ratings. If you have one of them installed, Add Database offers you the update.
- They also leave out what is no use for preparation: games without moves, with a missing player or a placeholder such as "Bye", and games from a set-up position.
- Remove Duplicates works the same way now and finds far more copies. In an older "Lumbra + Lichess" it removes about 760,000. Your comments, variations and scoresheet photos are safe: a copy with comments or variations goes only when the kept game has them too, so two versions of a game stay when their comments differ.
- A database's Players list starts with the players who have the most games, sorts names without regard to accents and punctuation, and shows each player's latest rating. The rating column used to stay empty.
- Studio keeps FIDE IDs when you import games, and writes them when you export.
- Importing a PGN file skips games of variants Studio cannot replay, such as Atomic or Crazyhouse, and tells you how many it left out. Before, they were stored as broken standard games.
- Dates written like 2020-02-19 or 16.08.2025 in a PGN file are now read when you import it, so date filters and sorting find those games.
- The Lichess broadcasts now include January 2020, which was missing.

### Engines

- Every engine keeps its own color for its card and its arrows on the board, however you reorder your engines. Choose it on the Engines page. Red now always means the threat, and engines beyond the fourth show their arrows too.
- Lichess Cloud and ChessDB show their logos, and you can choose your own picture for a cloud engine as well.
- Add Engine shows every option on one page: engines to download, cloud engines, and your own engine file, each with a short line on what it is for. "Add engine from file…" opens the form for an engine on your computer.
- Every engine card now says what the engine is good for, and the Install buttons of a row line up.
- Switch the engine of a pulled-out engine window in place: click its name and pick another of your engines. It takes over the window and keeps analysing if the window was running; the previous engine goes back to the Engines panel. Two engines that both have a window trade places.
- ChessDB no longer shows a depth. The number was the length of its stored line and said nothing about how deeply a move was examined.
- ChessDB's lines no longer show a lone win percentage, which looked alarming in a drawn position. Point at the evaluation to see the chances of White, a draw and Black.
- RubiChess is no longer offered. A copy you already installed keeps working.

## 1.12.0

This release makes it easier to come from ChessBase or SCID: Studio imports their databases directly, reads ChessBase opening books and finds games by what happens on the board. There is one Coach now, which keeps your conversations, knows a whole game and turns the diagrams of a document into lessons. You can play against Maia, an opponent that moves like a human, and practice the mistakes of a game right after its report.

### Coach

- There is one Coach now. The Coach tab on an analysis board and "Ask the Coach" show the same Coach with the same conversation, and it reads the game you have open. The separate position-only Coach and the switch for the personal Coach are gone: the Coach is available with every AI connection and shows once per connection what it sends, before your first question. If you had already accepted that notice, it asks you once more, because the list has changed.
- Conversations with the Coach are kept on your computer. After a restart the last one is open again, and "Earlier conversations" beside "New conversation" lists the newest 200 by day to continue, rename or delete, and more than eight can be searched by name. A name you give stays when the conversation goes on; clear it to get the first question back as the title. An earlier conversation you continue answers about the game that is open now.
- When you scroll up in the Coach or the Assistant, the text you are reading stays where it is: while the answer is written, when it is finished, and after you switch to another tab and back. Lines show as clickable moves while the Coach is still writing.
- The Coach at an analysis board no longer analyses the position before every question. Ask about the takeaways of a game or your training and it answers that; ask about the position and it checks it with the engine first.
- The Coach knows how long you thought about each move. When a game has clock times, ask where you spent too much time: it reads the time left and the time spent per move, at the board and in your reviewed games, whether or not the game on the board has been reviewed.
- Ask the Coach about a whole game and every line it names can be played through on the small preview board, whichever move of the game it starts from; before, only lines from the position on your board could. The moves of your game it names show their position too, by pointing at them or with the Tab key, and the button at the end of a line adds it to your game at the move it belongs to.
- The Coach finds the review of the game you have open by its moves, players and date. Open one of your reviewed games from any database or file, and the Coach knows the review, your comments and the clock times, without you showing the review first. The open game itself stays unchanged.
- Links to your games in Coach conversations, lessons, game notes and the Coach page keep working after you or the Coach edit a game's comments or variations. Links in conversations you already have work again too, as long as only one of your games has those players and that date; if several do, Studio says so and opens none. When you continue an earlier conversation, the Coach itself also finds such a game again if you have a game note for it.
- "My question" takes you from a long answer back to your question, so you can read the answer from its start.
- Drop pictures anywhere on the Coach or the Assistant, not only on the text field: the chat shows "Drop pictures here" while you drag one over it, and the picture waits beside your question until you send it.
- The Coach page keeps My games, Profile, Notebook and Training and the tabs below them in sight while you scroll, so you can switch from anywhere in a long list. A tab you choose starts at its top. In a narrow window only the tabs stay, and in a very low one the whole page scrolls.
- The Coach page's Profile is split into tabs: About you, The Coach's notes, Procedures, Your chess background and Recent changes, so nothing sits below a long list any more. Recent changes are grouped by day. "Open" on a change in the conversation goes straight to the right tab, and text that is not saved yet stays when you switch tabs and marks its tab.
- My games on the Coach page has tabs in a smaller window: Insights, Reviewed games and Setup, so the setup cards no longer push your figures far down the page. A wide window still shows everything side by side. Setup opens first until you connect an account, add your name or choose a game source, and it carries a warning icon when the automatic review needs you. The tab bars of all four sections now have the same height.
- Turn the diagrams of a Word document into lessons. Attach the document to a training material and ask the Coach, for example, "Create lessons from the Middlegame section". It reads the positions, checks them against the moves in the text and saves the lessons with position, moves, text and the original picture. It names the diagrams it could not read clearly, goes on in a long document when you write "continue", and you can undo what it saved. Pictures you attach to a question work the same way, also when one picture shows several boards. Attach documents you added earlier once more, because their pictures were not kept.
- Sort your training materials: each can have a source, such as a course platform, a series and a status (Active, Library or Completed), which replaces "finished". The list folds the materials of one series into a single row and can show one status at a time. Materials you had marked as finished are Completed; the others stand under "Not sorted" until you sort them. With many materials, ask the Coach to sort them: it proposes the groups, sorts after you agree, and you can undo everything at once.
- "Add material" starts with the file. Choose it first, and the title is filled in and the file is attached when you save. A material without a file says that the Coach cannot read it yet.
- Send a picture without any text. The Coach and the Assistant take what you want from the conversation, or ask when it is not clear.
- Main buttons that are unavailable for a moment, such as "Plan it with the Coach" while the Coach answers, stay readable in every theme.

### Training

- Train your notebook's lessons like flashcards: choose "My lessons" in the Puzzle Training tab, or click "Train lessons" above the Notebook's lessons. You see the position without the lesson's title, play one move, and click "Reveal" to compare it with your lesson's note and line. Then rate how well you knew it. Lessons you know come back less often, and a lesson you rate "Again" comes back in the same session. You can train all lessons or one group.

### Board

- Every hint under the mouse pointer now has the app's own look. Many, such as those of notation marks, clocks and shortened names, still showed the system's tooltip.
- Hold Shift, Alt or Ctrl (Cmd on macOS) over a board and a small dot beside the mouse pointer shows the color a right-click will draw.

### Databases

- Add games from inside an open database: "New game" in its header starts a game that is saved there. The arrow beside it offers "Game from photo…", while the Coach is available, and "Add games from file…". In a collection linked to a PGN file there is only "New game".
- The explorer's move table shows more at one look for a local database: a "±" column compares how a move scored with what the players' ratings predicted, for the side to move, and its tooltip breaks the figure down by average rating (below 1600, 1600–1999, 2000–2399, 2400 and above). Under 20 rated games the figure is greyed. A small line before each move shows how its share of the games in the position changed over the last years. When you compare sources, open the settings gear: the ± button beside the first local database's time-control buttons adds a ± column per source.
- Find games by what happens on the board: the shapes button beside a database's game search offers 33 ready-made filters for pawn structure (such as an isolated queen's pawn, Carlsbad or a Maroczy Bind), endgame, game events and castling. "Custom pattern" opens an editor for your own pawns, pieces and duration. Several filters work together with the other search fields, and "ECO from" and "ECO to" under More options limit the list to a range of openings.
- Find games by their notes: under More options, "Comment contains" lists the games in which a comment contains your text, and "Annotator" lists an annotator's games. Studio now keeps the annotator when it imports, saves, merges and exports games. Games imported with 1.11 or earlier have none stored; import them again to find them by annotator. Collections linked to a PGN file read it again by themselves.
- Use your ChessBase opening books: in the board's explorer, choose "Add ChessBase book…" in the source list or the compare menu and pick the book's `.ctg` file. It then stands beside your databases and Lichess and shows the book's moves with games, score, average rating and the marks its author set. Playing against an engine, the same file works as the opponent's opening book; moves marked "do not play" or as mistakes are left out. Studio reads the book where it is, so keep its `.ctg`, `.cto` and `.ctb` files together, and never changes it.
- Import ChessBase databases directly: in the Library, "Import or download database" → Local takes a ChessBase database (`.cbh`, `.2cbh`) or a ChessBase archive (`.cbv`, `.cbz`, which asks for its password) as well as a PGN file, and so does dropping the file on the window. Variations, comments in every language, symbols, coloured arrows and squares, engine evaluations, time annotations and medals come along. If some games could not be read, Studio tells you how many. Studio reads a temporary copy and never changes the ChessBase files. `.cbone` and `.cbf` databases still need to be saved as `.cbh` or exported as PGN in ChessBase first; the "Coming from ChessBase?" guide explains how.
- Import SCID databases directly: "Import or download database" → Local, or dropping the file on the window, also takes the `.si4` or `.si5` file of a database from Scid or Scid vs. PC, with its game and name files beside it. Variations, comments, symbols, coloured arrows and squares, and set-up positions come along, and names from older Scid versions keep their accents. Studio reads a temporary copy and never changes the SCID files.
- While Studio upgrades a database to the current format, its row in the Library keeps its title and the full width. Before, the row shrank and showed the file name.

### Engines

- Play against Maia, an opponent that moves like a human. Install it under Engines → Add Engine → Download, pick it as your opponent and set a rating from 600 to 2600 with the slider. Maia has learned from games on Lichess how players of that rating move, mistakes included, so the rating is a Lichess rating. It does not calculate ahead, so at the top of the range it is weaker than a person with that rating. It works offline and needs no graphics card. Maia 3 is by the University of Toronto's CSSLab.
- The cards under Add Engine say what an engine is for or needs: Leela Chess Zero needs an NVIDIA graphics card, and the two cloud engines give instant evaluations for known positions, mostly openings.
- The engines' pictures on the Add Engine cards are large enough to recognise.
- A quick click or touchpad tap on a slider keeps the value it shows. Before, an engine's rating could read 1100 while the engine played at the old one; the sliders for hash size, volume and puzzle rating had the same fault.

### Games from a photo

- When the reading of a scoresheet stops at a move it cannot play, the notice offers the legal moves that are closest to the misread one. Choose one or type the right move, and Studio plays it and goes on with the rest of the sheet. You can also play the right move on the board.
- Scoresheets where you only write the time when it changes: "Blank time = same as the move before" in the Photo panel gives a move without a time the time of that player's move before. It then counts as a written time on the board, in Game Review and for the Coach. Studio remembers the switch for the next sheet; it is off at first. Nothing is copied after a player's last written time, across extra time added at a time control, or for a player who wrote the time for fewer than half of the moves.

### Game review

- Practice your mistakes right after a report: "Practice mistakes" in the Report tab goes through your mistakes and blunders one at a time. You see the position before the mistake and the move that was played, and look for a better one, while the notation and the engine stay hidden. Every good move counts, not only the engine's first choice. At the end you see how many you found and can practice again or take the other side. Nothing is saved, and your game stays unchanged.

### Printing

- The Print dialog shows the printed pages beside its options. Print in one or two columns (two at first), with or without variations and diagrams, choose the board and text size, and add page numbers with the players' names from page 2. Studio remembers your choices.

### Repertoires

- Look at your own moves in Read: a move the repertoire does not hold is played beside it, where before it was taken back. The notation shows it in italics, the engine and the database follow it, and nothing is saved by itself. "Add this line" in the notice adds the moves you played. When they reach a position of the repertoire, the board goes there and the notice offers "Add transposition". Both save at once and keep you in Read.
- Open variations are a repertoire feature now: only there is a side line one move long framed and counted, and only there does `u` jump to the next one. In a game such a line is usually a finished remark.
- In Read, the notation shows only the comment of the current move. An earlier move of the line that has a comment shows a small comment sign instead: point at it to read the comment, or click it to go to that move. "Only the current move's comment" in the notation's View menu turns this off and shows every comment of the line again.

### Settings

- Two actions can no longer share a keyboard shortcut. When you record one that is already in use, Studio names the other action and, where possible, offers "Swap shortcuts". A clash you saved earlier is shown on both actions.

### Fixed

- With the Lichess Cloud engine, a position Lichess has not evaluated shows "Lichess has no cloud evaluation for this position." instead of an error on nearly every move.
- "Edit game data": when the game was changed elsewhere while you were editing, saving again keeps that change in every field you did not edit yourself.
- A narrow engine card no longer draws its buttons over each other, and an engine area can no longer be dragged too narrow to use.
- "Find player" in the explorer and "Train openings" on Home stay inside a narrow window.
- In dark mode, captured black pieces now have an outline on Linux, so they no longer vanish into the dark background.
- Lichess's ordinary rated and casual games no longer appear as tournaments of a player.
- Chess.com daily games with two or more days per move count as classical in the Coach's filters by time control. Before, they were missing there. Games that are already reviewed are corrected too.
- In a game against an engine, the opening-book field asks for an opening book, no longer for a PGN file.
- The Coach page follows the date when it stays open past midnight.
- Screen readers announce whether an option in the board menu and the notation's View menu is on or off.

## 1.11.0

This release opens a repertoire as one tree that you can read, edit and sort into folders, while its games stay as they are. The personal Coach gives feedback on your practice sessions, writes lessons and keeps procedures, and an engine you play against can be set to a rating.

### Coach

- Play a lesson's line on the board in the lesson dialog: every legal move is added to Line, and "Take back" removes the last one. The board is bigger than before, and a lesson's picture beside it is shown at the same size.
- After a Practice session, a timed run or ChessRiddle Training, "Feedback from the Coach" sends the session to the personal Coach: its positions, answers, retries, hints, shown solutions and response times. With "Always ask the Coach after a session" it starts on its own when a Practice session or a timed run finishes. The Coach keeps your newest 200 sessions and can read them when you ask about your training.
- The Coach can write and change lessons, with their position, line and the game they come from. A lesson's card links to that game and opens it at the lesson's position; when the game or the position is no longer there, the card says "Game not found" or "Position not in this game".
- Procedures: on the Coach page's Profile, under the Coach's notes, keep your own procedures, each with a "When to use" line. The Coach sees their list with every question and reads a procedure when it fits.
- The Coach can make a material from anything said in the conversation or from text it writes. A material's attached text file opens from its card and can be edited there.
- "Open game" on a game note opens the stored game from your Library or database, with its comments. Only when that game is gone, or cannot be told apart from another, does it open the moves alone.
- The mistake tally ranks the kinds of mistake by their total. Click a kind to list only the games with that mistake, and click a game to bring its note into view. Game notes start closed: open them one by one or with "Expand all".
- An edit you save in the Coach page no longer replaces a change the Coach or another window made while you were editing. Your text stays in the field with a note that the item changed, and saving again replaces it.
- The Coach can make up to 20 changes in one answer, up from 6. Every change is still listed and can be undone.
- Coach answers link to the database games they name, and a click opens the game.
- The Coach notice asks you once more, because it now names your procedures and your practice sessions.

### Repertoires

- Every repertoire now opens as one tree: all its games of the repertoire's colour are merged, in one tab per file. A repertoire with more than 2,000 games or 32 MB, or with games that start from different positions, shows its games instead. Edits are saved back into the games: a new move goes into the last game that holds the position before it, a removed move leaves every game that held it, and a changed comment is written into every game that holds the move. Games the edit does not touch stay exactly as they were. Before, only a file combined into a single tree showed a tree.
- The Repertoire tab switches between Tree and Games. Games lists the file's games to open, reorder or start a section, and names the games that are not part of the tree and why: another colour, another start position, or a game that cannot be read or kept.
- Select several games in Games (tick them, Ctrl-click, Shift-click for a range) and remove them in one step after a confirmation that names how many go.
- "Import PGN" in the Repertoire tab adds every game of the PGN as a game of its own, in one step: a game that cannot be read, or would lose moves or comments, is left out and named, and nothing is written when the repertoire would grow beyond its limits. Added games of the other colour or from another start position stay in the file and are listed under Games.
- "Add lines to a repertoire…" adds the board as a new game of the repertoire you pick, in the repertoire's colour, instead of merging it into one of its games.
- A save into the games is refused, and the tree keeps your change, while another tab holds unsaved changes to a game it touches (the message names that tab) or when it would change the order of moves that come from different games.
- Every repertoire takes new games with "New game" and saves them to its file, also a file that was kept as one tree.
- "Show in repertoire" from the Coach, an opponent preparation line and a named position on a repertoire's card in the Library open the tree when it holds the position for the repertoire's colour, otherwise the game that holds it. A repertoire's card lists the named positions of its tree above its games. Due rows on Home and timed runs train each card in the tree when it is part of it.
- "Combine into one repertoire" now makes a repertoire of games: the ticked files' games of the chosen colour, in file order, the first game of each file starting a section named after it. Nothing is named and no comment is moved. A repertoire created from a PGN keeps the PGN's games; a game that cannot be read or would lose content is left out and named.
- A repertoire's tree now opens in Read: you can look through it without changing it. Moves you play on the board or click in a table follow the repertoire's own moves, and a move it does not hold is not added. A notice names that move and offers "Add this move", which switches to Edit and adds it.
- In Read the notation shows only the moves from the start to the current move, with the comments of the game the current move comes from: the first game in the file that holds it. A move that game does not hold shows the tree's comment, which collects those of all games. The right arrow follows the move played most often in the reference database, once the Repertoire tab shows its figures.
- Deleting moves or lines, importing a PGN, naming a position and moving lines to a folder still work in Read and are saved at once. Lines added from another board also reach an open tree. If such a save fails, the change is taken back and the reason is shown.
- Drawing, annotating, promoting and every other edit need Edit: click "Edit" above the notation, or right-click a move and choose "Edit lines from here". "Done" saves and returns to Read.
- Put your named positions in your own order: in the Repertoire tab, drag a name by its grip among the names at its level, or use Space and the arrow keys on the grip. The names below it move with it. The order is saved in the file at once, also in Read, and the repertoire's card in the Library shows it too. Names you have not placed follow in tree order.
- A repertoire's tree has a third view, Folders: the lines below the board position, grouped by folder, with how many lines each folder holds, how many are learned and how many are due. Select lines and move them into a folder you name, for example one per opponent you prepare for, or back to Main; "Train" practises the due and new positions of a folder's lines. The folder is kept in the file as a mark on a move, so a line added later joins the folder of the line it branches from, also in Read.
- Games of one repertoire that share their opening are read as one: a one-move side line that another game of the same colour continues is no longer marked open, and the Coach counts each position once, lists a shared line once and does not read a game twice for what another game already plays.
- Practice progress now belongs to the whole repertoire file. All games of a file share one set of cards, built once from the progress each game already had: where several games held the same position, its most recent review counts. A game's tab practises and counts its own cards, and a game without its own colour is practised in the repertoire's colour. Reset starts every game of the file again. The due counts on Home, Train openings, preparation runs and the Coach read the file's cards, and a run asks each position once per file.

### Playing against an engine

- Set how strong an engine plays: under Strength, choose "Full strength" or "Limited" and pick a rating with the slider, for example about 1500 Elo. It is shown for engines that support a strength limit, such as Stockfish.
- CPU threads and hash size moved under "Advanced settings", closed until you open it. The hash slider now shows its size without hovering.
- "Same time control" is now "Same clock for both sides", with a line that says what it does. It is shown only when it changes something; while an engine thinks a fixed time per move, it is hidden.
- Before a game from the starting position, the empty move list makes room for the game settings. It appears once the game starts.
- The name and engine fields have labels, and an engine's per-move limit reads "Thinking time", also in the Game Report's engine settings.

### Boards and notation

- The preview board shown when you hover over an engine or Coach line is larger and framed, and it stays inside the window.
- Every board that takes moves shows a hand cursor over it, so you can see that its pieces move before you try.
- Moves in a side line now have the main line's text colour, so you can tell them from the comments around them.

### Tabs

- Closing the last board tab returns to the Library or the Coach, whichever you showed last in this session, and to the Library before you have shown either. A game opened from a database tab still returns to that database tab first.

### Fixed

- The current move stays in view in the notation after a key that moves nothing or when the notation changes height.
- An opponent move that leads into a position your repertoire reaches by another move order now counts as covered: coverage, gaps and the Repertoire table no longer report it missing, and clicking it goes to that position without adding a move.
- A game held by a connected account and by a database of your own games counts once in the Coach's figures and weekly review facts.
- The Coach names due days and the dates in the notebook export by your local day.
- The section switch on the Coach page stays in place when you change sections, and the Coach model button and the notebook import buttons no longer clip their labels.
- The search index notice says that the index is rebuilt after updates and database changes.

## 1.10.0

This release lets the personal Coach write for you, with every change listed and undoable: game notes, comments and variations in your stored games, and your training. It also takes pictures in the chat, keeps its memory of you on a Profile you can edit, and the opening explorer gets time-control buttons and player tabs.

### Coach

- The personal Coach can write notes for your games when you ask: it creates a note for a game or adds to the note it already has. A note you wrote yourself is replaced only after you agree in the conversation. Every change is listed under the Coach's answer and can be undone there; a note you edited afterwards is left as it is. Turn it off with "Game notes" under Write access in My games on the Coach page.
- The personal Coach can annotate your games in a database or a Library collection: it can write, add to and delete comments, move symbols and variations, yours included, so you can ask it to add a sentence to your note on a move or to review your notes. The moves played are never changed. Its own comments appear after yours in a quiet blue-grey italic, and its variations start with a small Coach icon, so you always see which thoughts were yours. In the Annotate panel you can move a Coach comment into your own note or delete it. Every change is listed under the Coach's answer and can be undone there or with "Undo all"; a game you changed since is left as it is, and only the newest 100 comment changes can be undone. A game open in a tab with unsaved changes is never written. Turn it off with "Game comments" under Write access in My games on the Coach page.
- The personal Coach can now work on your training directly when you ask: create or change your training plan, add, move, tick off and delete tasks and dates in the calendar, log training sessions, save your weekly and monthly reviews and change the details and text of your materials. Discuss a week with the Coach and say "save this as my weekly review": it writes your answers only from what you said and leaves a rating empty unless you gave one, and the facts from your training log stay apart from your answers. Tasks, dates, logged sessions and review answers and ratings the Coach wrote carry a small Coach icon until you change them. Something you wrote yourself is changed or deleted only after you ask for it or agree in the conversation; ticking a task off and adding to a task comment or a material's note need no agreement. Every change is listed under the Coach's answer and can be undone there; something you edited afterwards is left as it is. Turn it off with "Training" under Write access in My games on the Coach page.
- "Notes from my tracking sheet…" on the Game notes tab reads your own record of your games (a Word, text or Markdown file, or pasted text) with your AI connection, finds each game it describes among your games on this computer, and saves a game note for it or adds to the note the game already has. You review the notes before they are saved. The sheet's text goes to your AI provider part by part; your games stay on this computer.
- The Coach page's Profile is now "What the Coach knows about you": your profile fields, the Coach's notes about you (moved there from the Notebook) and your chess background in its own card. The Coach keeps its notes up to date on its own; you can edit, archive or delete them and undo each of its changes.
- The Coach can also change or archive the notes, lessons and principles you wrote, but only after you asked for it or agreed in the conversation. They then show "Changed by the Coach", and you can undo each change. Text you paste into a question can become a training material.
- Attach up to three pictures to a question in the personal Coach and in the Help assistant: paste them, use the paperclip beside Send, or drop photo files on the question field. A picture goes to your AI provider with its question and nowhere else. "Read the position" under a picture opens a board beside it: set up the position yourself, or let your AI connection read it, which sends the picture again after its own notice. "Analyze on a new board" then opens the position you confirmed.
- While the personal Coach answers, you can already send the next question. It waits and goes out when the answer is complete; further questions join it. The up arrow in the empty field brings it back to edit. Stop or a failed answer gives it back to the question field.
- The conversation stays at its newest line while an answer arrives, and a question you send shows at once. If you scroll up to read, the conversation stays where you are, and "Latest" brings you back to the end.
- Players whose games Studio does not know yet see "Let Studio review your games" on the Coach page, with "Connect an account" and "Add your player name". The engine review works without an AI connection.

### Databases

- The combined catalog database is named Lumbra + Lichess. A copy already built as Reference Database (Lumbra + Lichess) stays installed and shows the new name. The star next to a database in Settings is still called Reference Database.
- The opening explorer of a database on your computer has time-control buttons in its header: All, Bullet, Blitz, Rapid and Classical. One click shows only that kind of game; click more to combine them, or All to show every game again. A game counts by its time control. A game without one counts by its tournament's name, so a "Rapid & Blitz" event counts as both, and a game with no clue at all counts as Classical. The buttons replace the "Exclude blitz, bullet, and armageddon tournaments" switch; if it was on, Rapid and Classical are chosen.
- The first search in each database after this update prepares its search index again, once.
- The explorer's second column can follow several players at once, one tab each, as on a preparation board. Click "Compare with a database", choose "Find player…", pick a database, type a name and click W or B. The buttons under the tabs switch the selected player's colour and result with one click, the time-control buttons and the filters apply to every tab, and the games list shows the selected player's games. Up to eight tabs are shown. The preparation board's opponent column is now its first player tab, so more opponents can be added beside it.

### Repertoires

- After the right arrow key follows a transposition into another branch, the left arrow key brings you back to the line you came from, as long as you stay in that branch.
- A named position you add in a line reached through a transposition is listed below the named part you came from, not at the top of the list.

### Endgames

- The Endgames tab shows the moves with the same notation bar as a game against the engine, follows your notation settings, and plays move sounds for your moves and Studio's replies.

### Fixed

- A game against the engine keeps running when you switch to another tab and back, and a move you drop on the board no longer jumps back and replays.
- Scrolling the notation no longer jumps back to the current move each time the running engine reports a new depth.
- Text you are still typing in a Coach Profile field is kept when a Coach answer arrives.
- The Coach page's lists no longer empty and fill again after each Coach answer.
- Library sync no longer sends a file the website refused (for example because the account is full) again every minute. The reason stays visible on the file's row, and "Sync now" tries once more.
- Renumbering a database whose game list misses a stored game is refused, so no game is lost.
- In dark mode, the black pieces in the material count have a sharp outline instead of a blurry glow.
- A tab's icon keeps its size beside a long title.
- A chosen time-control button in the explorer shows its icon clearly, and the Filters button no longer repeats the chosen time controls.
- A player tab's filters no longer open the From calendar by themselves.
- Find player chooses the tab's default database when the database chosen before was removed.

## 1.9.0

This release opens chess books as PDFs beside the board and reads their diagrams, brings the website's Positional and Mixed puzzles to the Puzzles tab, opens every database in its own tab, and shows the official FIDE rating history on player cards.

### New: chess books

- Open a chess book (PDF) with "Open book" on the New Tab page or File → Open Book (PDF). The book opens in a Book panel beside the board of the same tab and is still there after a restart. If its file was moved, renamed or changed, "Open again…" opens it again.
- Studio finds the diagrams on each page and reads their positions on this computer. Click a diagram to see the position beside the book's picture of it: correct a square, turn the board around for a diagram printed from Black's side, and set the side to move and castling. "Analyze" puts the position on the board as a new game, and the book stays open. For a diagram without an outline, use "Select diagram" and draw a box around it.
- With an AI connection, the model can read a diagram instead, and "Analyze with the book's moves" also reads the moves the book gives after the diagram, with their variations, and puts them on the board. A move that cannot be played ends its line, and the move before it gets the comment "Unclear in the book:" followed by that move. The first time a picture from the book is sent to an AI connection, a notice says what is sent.

### New: Positional and Mixed puzzles

- The Puzzles tab's ChessRiddle training offers Positional and Mixed beside Tactics and Mistakes, as on chessriddle.com.
- A Mixed puzzle first asks "What type of puzzle is this?". Answer Tactical or Positional, then solve it. Hint and Show solution are hidden until you answer.
- For Mixed, the training settings set the positional percentage. Like the other training settings, it is your ChessRiddle account's setting. The motif applies to Tactics only.

### Databases

- Every database opens in its own tab: double-click it in the Library, or use Open database or Explore. Opening a database again opens another tab, so you can look at two players of one database, or players of two databases, side by side. Each tab keeps its own view, search, filters, sort and page, and its label names the database and the selected player or tournament. The tabs come back after a restart; up to 20 can be open.
- A database made by merging databases or converting a PGN file gets its search index at once. A search that has to build the index first says "Preparing the search index for this database. This happens once and can take a minute for a large database." instead of waiting without a word.
- The reference database you build on your computer now starts once its downloaded sources are ready, instead of stopping because a source was "not in the Library after its download". While it builds, the Library shows "Building:" with the database's name, the games done so far out of the total and a bar, above the list so it stays in view, and the card no longer says "Installed" before the build is done.
- The Add Database and Add Puzzle lists grow with the window, so every Install button can be reached.

### FIDE ratings

- A database player linked to FIDE: the card's Ratings tab draws the official monthly FIDE rating, with a Standard, Rapid and Blitz switch. The player's games of that kind are dots on the curve, and the results and game count include only those games.
- If you are linked to FIDE, FIDE is one more Website choice in the Ratings tab of the Home page's Personal card. It shows your FIDE rating history.
- Scoresheet photos: the Photo panel offers "Find in FIDE list" for each player. Search the FIDE list, also with a corrected name, and choose "Use for this game": Studio writes the FIDE spelling into the game, links the player to FIDE and fills an empty Elo with the FIDE rating at the game's date.

### Endgames

- The Endgames tab opens with a position as soon as the endgame's tables are ready.
- Levels follow the decisions a position asks for: harder positions have more moments where only one move keeps the result and more moves that throw it away, no longer just more moves. A king-and-pawn position where the pawn simply runs to promotion comes only at the easiest level.
- When you defend, Studio keeps trying to win: it avoids trades and repetitions while it can and plays on as long as you can still go wrong. After you have held the draw for 40 moves, the position counts as solved.

### Fixed

- Text you mark in a board tab, such as a Coach question or answer, stays marked after you release the mouse, so you can copy it.
- With Show moves off, the ChessRiddle training no longer plays move sounds while the board keeps the puzzle position.

## 1.8.0

This release brings endgame training checked by endgame tables, a Puzzles tab that looks and works like the puzzle page on chessriddle.com, and Library sync across several devices. Repertoire coverage now updates much faster after an edit, and Studio works for Windows users without administrator rights.

### New: endgame training

- Endgames: a new action on the New Tab page opens an Endgames tab. Choose an endgame (king and pawn against king, queen against pawn, rook against pawn, the bishop and knight mate, queen against rook), your role (attacker: win a won position; defender: hold a drawn position a pawn or a piece down), a level and your colour, and play it out against Studio. Studio checks every move with endgame tables that come with the app, so it works offline. A move that throws the result away stops play at once and says why; take it back, see a correct move, or start a new position. The tab counts the positions you solved at the first try, with take-backs, and the ones you did not solve.
- Rook endings in the Endgames tab: rook and pawn against rook with the Lucena position to win and the Philidor, Vančura and short-side defences to hold. Their endgame tables (33 MB, Syzygy tables by Ronald de Man) are a one-time download from the tab; after it, the exercise starts at once and works offline.
- Changing the endgame, role, technique, level or colour loads a matching position at once. Once you have started a position, the tab asks "Start a new position with these settings?" (New position or Keep playing).
- Reply speed: Studio's reply waits a moment after your move (Normal, 0.7 seconds) so you see your own move land. Choose Instant, Normal or Slow (1.5 seconds) beside the colour. Offline database puzzles use the same setting, which is also in their puzzle settings.

### New: ChessRiddle puzzles like on the website

- The Puzzles tab's ChessRiddle training now follows chessriddle.com's puzzle page: a top bar with Tactics or Mistakes, the move counter, Rated or Unrated, the timer and your rating; the Variation Tree with the result and its rating change; Hint and Show solution beside Submit solution, then Next puzzle.
- After a wrong answer the Variation Tree shows your wrong move and the correct one, with the website's explanation, such as which defence of the opponent was not the best. The full solution line appears only after Show solution.
- Hint circles the square of the piece to move. The attempt is then unrated.
- "Start" and the opponent's move that set up the puzzle lead the move list.
- After the result, an engine analyses the puzzle in the lower right area, and moves you play on the board join the Variation Tree.
- A new difficulty or motif loads a matching puzzle at once.
- Training settings are your ChessRiddle account's settings: a change in Studio or on the website applies to both. Show moves is new in Studio: with it off, the board keeps the puzzle position while you enter your moves, as on the website.

### New: Library sync on several devices

- The sync dialog lists files under "On ChessRiddle, not on this device": get the databases and PGN files you synced from another computer onto this one, linked to the same website file.
- A newer version from another device replaces an unchanged file here; Studio checks the website every minute. It saves the old file as a version first, and if that fails it does not update.
- A file changed on two devices stops syncing and asks: Use the website version, Keep mine, or Keep both.

### Repertoires

- After an edit, the Repertoire panel keeps the figures it had on screen, marked "Updating coverage for your new moves...", while it loads the new positions. A new move shows a dash until its figures arrive.
- New positions load much faster: Studio now usually searches only the games that can reach a position, instead of every game, and quick moves one after another no longer restart the search. A database's search index is rebuilt the first time you search it after the update; this takes a while for a large database, and the new index is about half again as large.

### The Coach

- Recommended models: the model list starts with a short list of recommended models, with the rest under "Show all models" at the end of the list. A new connection starts with its recommended model. After a refusal or a limit, the answer offers the next recommended model.
- Select and copy the text of questions and answers in the Coach and the Assistant.
- At the board, moves of your game's main line that the Coach names in an answer are buttons: click one to put the board on that move.
- When a service you use with an API key answers that it is overloaded, Studio asks again after 2 and 5 seconds. If it is still overloaded, Studio says so and suggests another model, instead of "The service gave an unexpected answer."
- Settings → AI says that Continue with ChatGPT needs a ChatGPT Plus or Pro plan, and a free account's refused sign-in says the same.

### Board

- Clicking a move in the notation, or a move row in the Repertoire panel, plays its move sound, as the arrow keys do. A checkmate sounds as a check.

### Fixed

- Windows: a user without administrator rights got "Access denied" (os error 5) for the Library, the default file folder and the scoresheet photo import, and could not use a folder such as C:\Chess as a database, puzzle, engine or PGN folder.
- Windows: a file name with a character Windows does not allow (such as ? or *) is refused before anything is written, and a failed new repertoire or import says what went wrong (a name Windows does not allow, or the PGN Collection folder in Settings) instead of "I/O failure".
- A long game list no longer jumps when two pages load at once.
- After you delete lines in the Repertoire panel, the message names the Undo shortcut (Ctrl/Cmd+Z) instead of a menu item that exists only on macOS.

## 1.7.0

This release is mostly about repertoires: a Repertoire panel on every repertoire board with your opening tree and the reference database's figures, kept across restarts. Databases gain game selection, renumbering and a reference database you build on your own computer, and the Coach gets a training calendar.

### New: repertoires

- Repertoire panel: a repertoire board opens on a new Repertoire panel in its tab strip. Its table lists the moves your repertoire holds in the current position with the reference database's share, games and results, the lines below each move, its name and your coverage; the database's other moves are one click away under "Other moves from the database". Everything Practice → Build showed is there (gaps, Start, named positions with "Train this part", Import PGN), and Practice is the training view alone. The opening tree above the notation and "Show opening tree" are gone: the Repertoire panel replaces them.
- Coverage loads once and is kept: returning to the Repertoire panel from another panel, another tab or the Library shows the figures at once, an edit loads only the positions it adds, and after you restart Studio the figures appear without searching the reference database again. Studio searches it again for positions it has not kept, after the reference database or its search index changed, and once after an update of Studio.
- Lines from here: a button under the Repertoire panel's table lists every line below the current position, one row each, with its moves, its name and its length. Double-click a line to open it in a new analysis board. Select several lines (click, Shift+click or "Select all") and delete them together: the confirmation says how many lines and moves go, and Undo (Ctrl/Cmd+Z) brings them back. This is also how you remove model games that came in with an imported repertoire.
- Several replies: a second button lists the positions where your repertoire holds more than one move of yours. Click an entry or one of its moves to go there while the list stays open. "Confirm" hides an entry from this list only; your files and your practice stay as they are, and nothing outside the list counts these positions.
- Export to PGN: select a repertoire or any other PGN file in the Library and click "Export to PGN" beside Rename and Move. Studio saves an identical copy of the file where you choose, named after the file; a repertoire stays one game with all its variations. While a board tab holds unsaved changes to the file, Studio asks you to save or close it first.
- The coverage threshold is set in the Repertoire panel, from the sliders button beside "Your coverage", and still in Settings.

### New: databases

- Select several games in a database's game list (Ctrl/Cmd+click, Shift+click, Ctrl/Cmd+A for every game of the search, Escape to clear), then export them as PGN, copy them to another database, or drag them onto a database in the panel that opens.
- Renumber games in a database's ⋯ menu numbers every game 1, 2, 3 … in the current sort, after a confirmation. Open tabs and recent games follow the new numbers.
- The game list keeps its place: each database opens in the sort you chose last; after you open a game from the list and come back, that game is in view again; an edited game stays selected, and after a delete the game above it is selected. A tournament card in a database's Tournaments tab can delete a game too.
- Reference database: in the Library, "Import or download database" → Web offers a Reference Database that Studio builds on your computer from Lumbra's Gigabase and Lichess Broadcasts, leaving out games that are in both. The list also offers Lichess Broadcasts (about 1.3 million games), Ajedrez Data Correspondence (about 1.7 million games, used with Mario Lacunza's permission) and TCEC Engine Games (Superfinal and Premier Division), each with its credit and its licence or permission.
- A tournament whose games cross New Year, such as a club championship from October to May, is one event in a database's Tournaments tab, its tournament search and a player's Tournaments. A pause of more than about four months between games starts the tournament's next edition, so two seasons stay apart. Existing databases are updated once when they are opened.

### New: ratings

- "Replace ratings with FIDE" on a player card, next to "Fill missing ratings": it writes the FIDE rating of the game's month and time control over any other rating in the player's over-the-board games, DWZ and club numbers included. Lichess and Chess.com games are skipped, and games without a FIDE rating keep theirs. The confirmation names the games that change and the games it skips.

### New: the Coach

- Training calendar: the Training tab opens on a Calendar with the day's tasks (tick them off, comment, add with Enter, repeat weekly), its dates and a week or month view below. Add tournaments, club evenings and other dates, open one in Google Calendar, or export the whole calendar as an .ics file.
- With the personal coach, the Coach knows your calendar: it keeps a tournament day free except a short note after the game, keeps the day before light, and proposes tasks you can add to your training with one click.
- Your profile and chess background: tell the Coach your style, strengths, weaknesses and your chess background in your own words on the Coach page. The personal coach reads it with every question, keeps it up to date with Undo, and speaks to you directly.
- Look-ups: the personal coach can read your Library's databases (players, their games, move statistics) and your repertoire, practice and preparation, without changing anything. Switch a database off in its Library detail or on the Coach page's Look-ups card.
- Longer questions and fuller answers: questions can be up to 32,000 characters, a counter shows when you get close, and a plan or an assessment gets a structured answer with headings and lists.
- Lesson pictures: a lesson made from a picture keeps the picture, with or without an AI connection. Choose the side to move before reading the position, or set it up yourself with "Set up position".
- Coach insights: click a repertoire departure point to show that position in your repertoire, or to open one of the games that left it there. The game opens on the board at the position before the departing move, with its review in front. If your repertoire no longer has the position, Studio says so.

### Board and play

- Playing against an engine: an engine now thinks a fixed time per move, 3 seconds by default, so you can take as long as you like over your own moves, as with the computer on Lichess or Chess.com. Under Time Settings an engine chooses "Per move" (a time, depth or node limit for each move) or "Clock" (it plays on a clock like a human). "Same time control" no longer puts an engine that plays per move on your clock. A side without a clock reads "None" in the game's time control instead of "unknown".
- Clock times: type "59:13" in Annotate's clock field as the board clock shows it ("1:26:00" for hours; a plain number stays minutes). Double-click a board clock to enter the time of the move it shows.
- ChessRiddle training: the solution no longer puts "!" behind every move of the server's line, opponent replies included. As on chessriddle.com, a solved puzzle shows every move you entered, your own defences included, on a quiet green background. A missed puzzle shows your moves before the mistake in green and the wrong move in red. The right move at that point is green with an eye icon, and solution moves you did not enter get a thin green frame and the eye icon.

### Fixed

- Open variations: a side line one move long is no longer framed, counted or jumped to when its position goes on in another move order, in the same chapter or in another chapter of the same file.
- Play from here: switching a player between Human and Engine keeps each player's colour.
- Setting up a position: dragging a piece from the palette moves only the piece, not its grey tile.
- Shortcuts such as Hide moves no longer act on the board behind an open dialog, and an unfinished game's notation no longer ends with a stray "*".
- A long PGN file's game list in the Library preview no longer stops with "Resource limit: too many native read operations".
- A database's game list in a narrow window no longer turns into stacked blocks after Settings was opened, and the Library's database detail no longer scrolls sideways in a small window.
- Linked online-account files: the database shows the file's current name, and a file renamed in the file manager keeps its account and its games.
- On Linux with KWallet, sign-ins and AI connections no longer fail at random with "Client public key size is invalid".
- ChatGPT sign-in no longer fails when the computer's clock runs ahead, and a failed sign-in writes its reason to the log.
- The Coach panel in a short window scrolls to the finished answer or error, and Grok, when your credits or spending limit are used up, says so instead of reporting a rate limit.
- Exporting a database as PGN over an existing file in the Library keeps that file readable in the Library.
- The Dim theme's switches read clearly when off.

## 1.6.0

The biggest part of this release is the Coach: your own games reviewed in the background, a notebook, game notes, training, and an optional personal AI coach. The Coach's data stays on this computer; only the optional personal coach sends to your AI provider.

### New: the Coach

- Coach page: Studio finds your own games (from connected accounts, player names you add, and the databases or collections you switch on) and reviews them in the background with your local engine. The review is on by default, with a visible status, pause and resume, an off-switch and a twelve-month window. Insights across your games come as bars and marks, without ratings or results, and you can pick several time controls at once. On a wide window, My games uses two columns. When you open a reviewed game, its stored review is offered without running the engine again. Names stored as "Last, First" now match the name you typed, and a source's status names the player of its unmatched games so you can add that name with one click.
- Notebook: your own principles (up to five kept in focus, around three recommended), position lessons and free notes, with groups, search, archiving and light text markup. Save a position as a lesson from an analysis board's More menu without changing the game, and open a lesson back onto a new board; every lesson has a "Side to move" choice. Daily backups (the newest seven), recovery that keeps damaged files, and Markdown export.
- Game notes and mistake tally: write a conclusion, takeaways per move with your own mistake categories (four defaults that you can rename, reorder, remove or add to), and kept, broken or not rated for your principles. Start one from the board's More menu ("Game note…"), a key moment in the Review panel ("Note") or a main-line move's menu ("Add takeaway"); the game itself is not changed. The Notebook's Game notes tab lists them with search, opens a copy of the stored moves, counts your mistakes over the last 10, last 30 or all games, and shows "kept in N of M rated games" for principles in focus.
- Training: an optional plan (your own, or a 3:3:2:2 weekly-hours suggestion) with areas, weekly targets and review questions; study materials with links or locations and a finished toggle; session notes in minutes wherever you trained; a This week view against your targets; and weekly and monthly reviews offered on the Coach page (with Skip), with fact blocks from your training, your games and your game notes and your monthly rating lines. It shares the notebook's backups and export.

### New: the personal coach (optional, with an AI connection)

- Turn on the personal coach per AI connection after a first-use notice, and turn it off anytime under Settings → AI → Personal coach. "Ask the Coach" in the header opens a conversation beside every page, with a Coach | Assistant switch in the side panel; the conversation lasts as long as the window. Each question sends a briefing of your Coach's notes, training, principles in focus, newest reviews and what the open page shows. Features that send more ask you to accept the extended notice once more.
- The Coach keeps notes of its own in the Notebook's "Coach's notes" tab, marked "Written by the Coach", with Undo for every change. It never changes your own notes, and an entry becomes yours when you edit it. It can search and read your notebook and training records and propose a training plan, which opens in the plan editor and is saved only when you save it.
- Getting started: an empty conversation offers a card that lets the Coach get to know you with a few short, skippable questions about your goal, your time and how you train, and ends with a summary and an offer to suggest a plan. "Not now" puts the card away, and "Set up the Coach" stays the way back.
- At the board: the analysis board's Coach panel shows the same conversation, and a question asked there also sends the position, the game with your comments, your repertoire's moves, the review, the game note, the engine and your reference database. The Coach can check a position or line from any move of the game.
- Debrief and patterns: "Debrief with the Coach" in the Review panel goes through a reviewed game with you and proposes a game note that you review and save yourself; nothing is written into the game. "Ask the Coach about these games" in My games looks for patterns, and "Discuss with the Coach" talks a weekly or monthly review through.
- Your games in the conversation: ask about games you played (your last games, a game against someone, an opening, a time) and the Coach finds them among your reviewed games and reads the ones it needs. A game it names gets a button with the players and date that opens it with its review.
- Import notes: "Import notes…" in the Notebook's menu reads a Word document, a text or Markdown file or pasted text and proposes principles, lessons, notes and a training plan in your own words. A review marks duplicates, what you already have and contradictions; you switch proposals on or off, edit them and save. Nothing is sent before you click the button that names your connection. Pictures of chess positions in a Word document can be read into lessons with "Read the position" or "Read all positions"; nothing is read without your click.
- Game notes from your annotated games: "Notes from my annotated games…" in the Game notes tab turns your own comments (at least 40 characters per game, at most 200 games per run) into proposed game notes for you to review and save. Existing notes are never overwritten.
- Lesson from a picture: paste a screenshot or choose a picture of a chess board in a lesson, and your AI connection reads it into the position, with Undo. The picture is never saved.
- Files for training materials: attach a Word, text, Markdown, PDF or PGN file to a training material. Studio keeps its text on this computer, and the Coach reads only the parts a question needs (at most eight) and names where it read. Scanned PDFs cannot be read yet.

### New: repertoires

- Repertoire as one tree: "Combine into one repertoire…" in the Library turns a folder's repertoire files (or, with nothing selected, the files in the Library itself) into one new repertoire with practice progress carried over. The original files stay unchanged, and until you remove them, practice and preparation count their positions twice. A single tree no longer asks for a Start. Chapter titles become names of positions, and "Name this position…" names more.
- Working in a large tree: named positions fold, "Collapse all headings" folds them all again, a line above the moves shows the named positions on the way to the current move ("Caro Kann › Advance"), an opening tree lists the moves the repertoire holds in the current position ("Show opening tree" in the View menu hides it), and "Show lines from here" shows only the part below a move. Practice → Build lists the named positions with their lines and due cards (where two share a name, there and on the Library card, each also shows the move that tells them apart), and "Train this part" practises just one part.
- "Add lines to a repertoire…" in an analysis board's More menu merges the board's moves into a repertoire file or chapter.

### New: databases and the Library

- Folders for databases, created, renamed, moved and deleted in the Library; they are real folders on disk. New downloads file themselves into "Opponents" and "Online games".
- Version history: Studio saves the previous state of a PGN file before changing it (at most once an hour, the newest 30) and lets you restore it, restore it as a copy, or undo a restore. Databases can do the same with a "Keep version history" switch (off by default, the newest 5). Settings → Files & folders → Version history shows the space used and keeps the versions of files deleted outside Studio.
- Drag and drop: drag a PGN file or a single game onto a database in the Library to copy it. PGN files dragged from your file manager are imported on a database or open as boards elsewhere.
- Tournament results: a player card's Tournaments tab lists the player's tournaments with points, rating, opponents' average, performance and expected score, and opens and edits their games. Your own tournaments show on the Personal card and in a database's Events tab.
- Database search: an Event filter with each edition of a tournament, "Show in game list" on a tournament card, and "Search by position".
- Official FIDE ratings: in a player's FIDE info, pick the matching FIDE player once (Change and Unlink correct it) to see current ratings and the rating history. For a linked player, the game data shows the FIDE rating of the game's month with a "Use" button, and "Fill missing ratings" fills it into every game of that player without a rating, after a confirmation.
- Game lists open in game-number order with a "#" column, mark the game you opened last and open on its page. From a game opened from a database, PageUp and PageDown (or the buttons in the Info panel) step to the previous or next game in the same tab.

### New: at the board

- Print: print the current game or save it as PDF from the ⋯ menu, File → Print or Ctrl/Cmd+P, with book-style diagrams that name the side to move and optional engine evaluations.
- Copy and paste PGN: "Copy PGN" (Ctrl/Cmd+K) and "Paste PGN or FEN" (Ctrl/Cmd+V) in every board's ⋯ menu, and "Copy PGN" in a game preview's right-click menu.
- Clock times: the notation shows the recorded clock time after each move ("Show clock times" in the View menu). Where moves carry no time, the board shows the last known clock, marked as estimated, and fills the first moves of a scoresheet game from the time control.
- "Show evaluations" in the notation's View menu shows or hides the engine evaluations after the moves.
- Piece letters in your language: the Move notation setting can show the app language's piece letters (for example K D T L S in German) instead of figurines or English letters, and every move shown in the app follows it.
- Game from a photo: "Game from photo" in a database's actions, File → "Game from Photo…" or Ctrl/Cmd+Shift+P starts a game from a scoresheet photo. The reader takes the time control from the sheet, and selecting a move marks its cell on the photo.

### Improved

- Game review marks: choose which moves a review marks (only moves you have not marked, which is the default, only games you have not annotated, all moves, or none) in Settings and in the report dialog. Key moments combine the engine's findings with your own marks; a mark you change or remove decides, and an "Inaccuracies (?!)" switch hides the small ones. One Evaluation chart shows each side's chances on hover and replaces the Win chance view.
- Several replies of your own: in practice, every reply a repertoire holds counts as correct; a reply marked ?, ?? or ?! is a "why not" line. Importing and combining no longer mark replies "for review", and "Mark as reviewed" is gone. Files saved with such marks by 1.4.0 or 1.5.0 open as before.
- Repertoire colour: a game added to a repertoire takes the colour of the file's chapters, and "+ New game" opens the board from that side. Preparation names files without a colour with a "Set color…" button, and Practice offers "Train as White" or "Train as Black" for such a chapter.
- Downloads: Add database → Web offers Lumbra's Gigabase in its December 2026 release, converted and hosted by ChessRiddle Studio with Michael Jansen's permission and credited under its CC BY-NC 4.0 licence; an older installed copy offers Update, which, after a confirmation, deletes it (including games you added to it) and installs the new release. Caissabase, Ajedrez Data and MillionBase, which came from the En Croissant server, are gone from the list (installed copies stay). The Lichess puzzle database is newly converted from December 2026, and Leela Chess Zero (Windows, NVIDIA) installs version 0.32.1 from the Leela project.
- Board bar: both clocks line up at the right edge and nothing moves while you step through a game; autosave shows a check icon. The ⋯ menu's Layouts list marks the layout in use and shows its shortcut, and Manage layouts separates built-in and your own layouts.
- Player cards: "Prepare on board" sits only on Openings and Preparation, "+ Online account" sits beside the name with linked accounts as chips, and the Openings board takes the arrow keys. The database view's Enlarge arrows are gone; drag the divider instead.
- Database panel: the mostly empty first header row is gone; its controls are icons in the sources line.
- Opponent preparation numbers the moves in the Moves and Uncovered move columns and labels a gap at the start as "Start position".
- Search limit help: wherever you choose Time, Depth, Nodes or Infinite for an engine, a line says what it means there, and Generate report estimates how long it takes.
- Opening search finds variation names such as Najdorf, Dragon or Marshall.
- Tabs: Settings, other pages and workspace tabs share one design with the × on the whole tab.
- Readability: warning, error and success text is readable in every theme.
- Editing a very large repertoire is smoother.
- AI answer too slow: the message now recommends a faster model instead of a lower effort.

### Fixed

- Studio no longer fails to start when the system keyring or the credential folder cannot be opened; only Lichess sign-in is unavailable then.
- Lichess downloads keep the clock time of every move and add them to the games you already have, and no longer fetch the whole history every time.
- PGN files in Latin-1 or Windows-1252 open in the Library.
- After switching a board's panel tab, the arrow keys step through the game again without a click on the board.
- Tablebase moves can be played with the keyboard.
- Coordinate letters stay inside small boards and at large text sizes.
- Hidden moves show a neutral placeholder that gives nothing away, and a game opened with hidden moves starts on Info instead of Database.
- Library sync names the game the website rejected and why, and "Sync now" retries files it rejected before.
- Systems set to a regional language such as en-AU or zh-HK start in US English or Traditional Chinese instead of another variant.
- The Database panel's statistics and games no longer misplace their header when its settings are toggled.
- Merging two player records explains why it is refused when the two played each other.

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
