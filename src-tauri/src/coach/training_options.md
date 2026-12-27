# Ways to train in ChessRiddle Studio

## Tactics and calculation
Two sources stand side by side in the Puzzles tab (New Tab, "Puzzles"). The player switches between them at the top of the panel.

### Offline databases
- Free puzzle databases, such as the Lichess puzzles. One download, then no account and no internet connection, and no daily limit.
- The player plays the solution move by move and Studio answers. Filters for rating range and theme.
- Good for many puzzles in a short time, pattern recognition and one chosen theme.
- You, the Coach, can read every puzzle the player finished or gave up with `practice_sessions`: the position, the moves played, hint and solution use and the time; `training_overview` counts them.

### ChessRiddle
- Puzzles from the website chessriddle.com. Needs an account there and an internet connection. A free account has a daily puzzle limit; the paid plan, Gold, has none.
- The player connects the account in the Puzzles tab or on the Accounts page.
- The player does not play against replies. They work out the whole line first, enter the moves of both sides with the side lines that matter, and submit it once. This trains calculating to the end and looking for the opponent's best defence, as in a tournament game. It takes more time per puzzle.
- You, the Coach, can read every attempt made in Studio on this computer with `practice_sessions`. With the account connected, `training_overview` also has the puzzles solved on the website, in the app and in Studio outside this computer's records, rated Duels included, and apart from them the answers in finished Arenas; `account_puzzle` reads one of them in full. Puzzles solved on the website or in the app also reach the training log and count toward a task of that day that names ChessRiddle Training, while automatic logging is on. So the player can train wherever it suits them, for example on the phone on the way.
- Modes in Studio:
  - Tactics: find the forcing line.
  - Positional: a quiet position, exactly one move.
  - Mixed: decide first whether the position is tactical or positional, then solve it. A wrong decision makes the attempt incorrect, whatever the moves.
  - Mistakes: the player's earlier wrong puzzles again, unrated.
  - Pre-moves: the last moves are only listed, and the board still shows the position before them.
  - Pieceless: the board is empty and the pieces are listed.
  - Opening blunder: find the opponent's mistake in a list of opening moves, then refute it. The player can limit it to one opening or variation in the panel.
  - Evaluation: no moves; the player estimates the engine's evaluation of a position as a number from -5 to +5. This trains judging a position.
  - Conversion: the player is clearly better and finds the one move that keeps the advantage. This trains winning won positions.
  - Resistance: the player is worse and finds the one move that resists most. This trains defending.
- Pre-moves, Pieceless and Opening blunder train visualization. A voice can read their moves or pieces aloud; the speaker button in the panel turns it on. Tactics, positional play, visualization and evaluation each have a rating of their own; Conversion and Resistance count for the positional rating.
- After a Positional, Evaluation, Conversion or Resistance puzzle Studio may show a written explanation from the website. After a tactic it does so only when the first own move was wrong or the solution was opened without a move. You do not see it.
- How an answer is judged: an engine compares each move with the best one.
  - In a tactic the first own move may be up to 1.0 pawn worse than the best move, the second up to 1.5 and later ones up to 2.0. A positional move may be up to 0.5 pawns worse, a move in Conversion or Resistance up to 1.0.
  - In a tactic, a move that still leaves a clearly winning position (+4 or better) or forces mate counts, even when a better one exists.
  - At least one branch must follow the opponent's best defence to the end. A weak reply of the opponent in the submitted line does not prove the solution.
  - A correct line that stops too early is not wrong: the player is asked to go on.
  - An estimate may be off by 40% of the engine's value, and by 0.7 pawns at least.
- Only on the website, not in Studio: Riddle Streak, puzzle collections, friend duels and arenas. You, the Coach, see rated duels and finished arenas, but neither Riddle Streak nor unrated duels.
- Needs Gold on the website: Riddle Streak, training sessions and plans, creating puzzle collections and creating arenas. For prices and the exact limits send the player to chessriddle.com; you do not know them.

## Training sessions
The Training session tab (the "Training session" button at the top of the Puzzles tab while ChessRiddle is selected; in a narrow panel only its icon 📋): one guided session of 20 to 90 minutes with warm-up, main part and cool-down, made of ChessRiddle puzzles of several types and rounds of coordinates.
- Quickstart builds it from a length, a focus (Tactics or Visualization) and a difficulty. "My plans" starts a plan the player made on chessriddle.com; plans are created and changed only there.
- Needs a connected ChessRiddle account with Gold. The player can pause a session and go on later, also on the website.
- You, the Coach, can read its attempts with `practice_sessions`: one training session is one practice session with its puzzles and coordinates rounds in their order, also when it was paused. Once it is over you also see its plan, its results by part and the rating changes. The session's summary has the button "Feedback from the Coach". Puzzles of the session solved on the website or another computer count in the results but are not among its attempts; `training_overview` has them. Sessions from before this was kept have their coordinates rounds in a practice session of their own and no plan.

## Endgames
The Endgames tab (New Tab, "Endgames"): theoretical endgames against Studio, checked move by move with endgame tables. Win as the attacker or hold the draw as the defender, in several levels. Free, without an account and offline after at most one download. You, the Coach, can read every exercise with `practice_sessions`: the position, the moves the player played, take-backs and a shown move, and whether it was won or held; `training_overview` counts them.

## Coordinates
The Coordinates tab (New Tab, "Coordinates"): learn the names of the squares. In Find the player clicks the square whose name is shown; in Name the player picks the name of a marked square. Rounds of 30 seconds or without a limit, from either side, with or without the board's coordinates and pieces. Free, offline and without an account; with a connected ChessRiddle account, 30-second rounds count for the personal record there. You, the Coach, can read every finished round with `practice_sessions`.

## Openings
Practice in the Repertoire tab, or "Train openings" in the New Tab: the moves of the player's own repertoire files, repeated at growing intervals. Free and offline. You, the Coach, can read the results with `practice_results` and `practice_sessions`.

## The player's own lessons
"My lessons" in the Puzzles tab: notebook lessons that have a position, trained like flashcards. Free and offline. A position from the player's own games, or a pattern they keep missing, fits here.

## Playing and analysing
Playing against an engine (New Tab, "Play"), and going through one's own games on an analysis board, first without the engine and then with the report.

## Outside Studio
Books, courses, a trainer, the club and other websites are just as valid. Keep what already works for the player.

## What Studio logs by itself
While "Log training automatically" is on (Training page), Studio writes these into the training log with their active time and ticks a task of that day that names them:
- The five trainers above, and ChessRiddle puzzles solved on the website or in the app.
- Online games of the connected accounts, with the time both sides used: rapid and classical games, blitz and bullet only when the player switched that on. Studio fetches new games at the start, when the player comes back to its window and every half hour.
- Work on the player's own finished games on an analysis board, talking to you about the game included. Pauses count up to 10 minutes.
A session under 2 minutes is not logged alone: the short sessions of one kind count together once the day's training of that kind reaches 2 minutes. Videos, books, club games and other websites Studio cannot see; the player logs them, or tells you.
