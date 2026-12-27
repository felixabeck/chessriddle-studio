---
id: puzzles
title: Puzzles and tactical training
summary: Solve tactics with ChessRiddle online training or offline puzzle databases.
---

To start solving puzzles, open [[page:new-tab]] and click {{label:Home.Card.Puzzle.Title}}.

When ChessRiddle training is available, you can switch between {{label:Puzzle.Source.ChessRiddle}} and {{label:Puzzle.Source.Offline}} using the source selector at the top of the puzzle panel (or click {{label:Puzzle.Source.UseOffline}} to go straight to offline puzzles). The selector also offers {{label:Puzzle.Source.Lessons}} and is shown even when ChessRiddle training is not available.

**{{label:Puzzle.Source.ChessRiddle}}** requires a connected ChessRiddle account (you can connect directly from the puzzle panel or on [[page:accounts]]):
- Choose {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} or {{label:Training.Mistakes}} in the mode menu. A positional puzzle takes exactly one move.
- In {{label:Training.Mixed}}, first decide whether the puzzle is tactical or positional. A wrong guess makes the attempt incorrect. {{label:Training.Settings.PositionalPercentage}} in the settings sets how many mixed puzzles are positional.
- Three modes train seeing the board in your head. What you need is in the panel under the training column, where the engine appears after you submit.
  - {{label:Training.PreMoves}}: the panel lists the moves that were just played, but the board still shows the position before them. Solve the position they lead to.
  - {{label:Training.Pieceless}}: the board is empty and the panel lists the pieces. {{label:Training.ShowPieces}} shows them.
  - {{label:Training.OpeningBlunder}}: one move in the {{label:Training.OpeningMoves}} list was a mistake by your opponent. Select it, then enter the refutation. {{label:Training.ShowOpeningMoves}} lets the board follow the list. {{label:Training.Opening.All}} above the list lets you train a single opening or variation instead.
  - {{label:Training.Voice.TurnOn}} in the panel's header lets a voice read the moves or pieces aloud. `Space` plays and pauses it. Until you enter a move, the arrow keys step through the list.
  - Showing the pieces or moves, or asking for a hint, makes the attempt unrated.
- In {{label:Training.Evaluation.Mode}}, you play no moves. Estimate the engine's evaluation from -5 to +5 with the bar beside the board or the number in the panel. Plus is better for White. Your estimate may be off by 40% of the real value, and always by 0.7 pawns. {{label:Training.Settings.ShowMoves}} does not affect the rating here.
- In {{label:Training.Conversion.Mode}} you are clearly better, in {{label:Training.Resistance.Mode}} you are worse. Find the strongest move. Both take exactly one move, which may be up to 1 pawn worse than the best one, and both count for your positional rating.
- After a positional puzzle, or one in {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} or {{label:Training.Resistance.Mode}}, {{label:Training.Explanation.Title}} tells you in words why the solution works, if chessriddle.com has a text for it. Click the move beside it to see it on the board. After a tactic, the explanation appears only if your first move was wrong or you chose {{label:Training.ShowSolution}} without entering a move.
- Enter moves for both sides on the board, then submit your line.
- With an AI connection, {{label:Training.CoachFeedback}} lets the Coach look at the puzzles of your current run. It sees every line you submitted and why a puzzle failed. After each puzzle you can write a short note for it: {{label:Training.Note.Title}} after a wrong one, {{label:Training.Note.Add}} after a solved one, or press `N`. With {{label:Training.Settings.AskNote}} in the settings, the note opens by itself when you go on after a wrong puzzle; {{label:TrainingRun.Skip}} goes on without one. Saving a note does not start the Coach. The Coach can also write, change or remove such a note when you ask it to. Whenever you like, ask it to review your training of a week or any other period: it gets your results beside the period before, all your notes and the puzzles you missed. With your ChessRiddle account connected, the puzzles you solved on chessriddle.com, in the app or in Studio on another computer are part of it. Rated Duels count as well, finished Arenas are listed on their own, and Riddle Streak and unrated Duels stay out. When the Coach names one of your puzzles, click its number to open it on an analysis board.
- Click {{label:Training.Settings.Title}} to choose {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}}, and {{label:Training.Settings.TimerMode}}.
- Click {{label:Training.Shortcuts.Title}} (or press `?`) to view training keyboard shortcuts.

**{{label:Puzzle.Source.Offline}}** uses local puzzle databases stored in [[setting:puzzles-directory]]:
- Open the database dropdown and choose {{label:Common.AddNew}} to download a puzzle database from the catalog or click {{label:Puzzle.ChooseLocalFolder}} to pick a local folder.
- Click {{label:SideBar.Settings}} (the gear icon) to set {{label:Puzzle.RatingRange}}, filter by {{label:Puzzle.Theme}}, and toggle {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}}, and {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} or {{label:Training.Reply.Slow}}) sets how long Studio waits after your move before it plays the opponent's reply. It is the same setting as in the Endgames tab.
- Remove the selected puzzle database with {{label:Puzzle.DeleteDatabase}}.
- With an AI connection, your personal Coach can read the first result of each puzzle: the moves you played, a hint or the shown solution, and the time.

**{{label:Puzzle.Source.Lessons}}** trains the lessons of your notebook that have a position, like flashcards:
- The board shows only the position and the side to move; the lesson's title stays hidden until you reveal it.
- Think the position through, then play one move. The board then locks until you click {{label:LessonTraining.Reveal}}. A lesson without a move line goes straight to {{label:LessonTraining.Reveal}}.
- After revealing you see the title, your note and the stored line, with your own move as a variation, and whether your move was the lesson's. The board is free again and the engine starts.
- Rate yourself with {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} or {{label:Board.Practice.Easy}}, or press 1 to 4. Lessons you know come back less often; a lesson rated {{label:Board.Practice.Again}} comes back later in the same session.
- Choose {{label:LessonTraining.AllGroups}} or one group of your lessons at the top.
