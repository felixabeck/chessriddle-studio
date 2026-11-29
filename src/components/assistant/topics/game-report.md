---
id: game-report
title: Game review and report
summary: Analyze a game with a local engine to review accuracy, evaluation and time charts, opening and repertoire notes, and key moments on the board.
---

The game report analyzes every move of the mainline with a local chess engine and turns the results into a guided review of the game.

To generate a report, open a game on the analysis board, switch to the {{label:Board.Analysis.Report}} tab, and click {{label:Board.Analysis.GenerateReport}} (or press the {{label:Settings.Keybinds.Actions.GENERATE_REPORT}} shortcut).

In the {{label:Board.Analysis.GenerateReport}} dialog:
- Choose a local {{label:Common.Engine}}. If none is installed, add one on [[page:engines]].
- Set the per-move search limit (depth, time, or nodes).
- Under {{label:Board.Analysis.MarkMoves}}, choose which mainline moves get quality symbols (`!!`, `!`, `!?`, `?!`, `?`, `??`): {{label:Settings.ReviewMarks.Unmarked}} keeps the marks you set yourself, {{label:Settings.ReviewMarks.Unannotated}} marks only games you have not annotated (a game counts as annotated when it has any comment or symbol of yours), {{label:Settings.ReviewMarks.All}} replaces your marks too, and {{label:Settings.ReviewMarks.None}} writes no marks. Marks a review wrote are told from yours only until the game is saved and opened again; afterward every mark in the game counts as yours. Evaluations are saved either way, and {{label:Board.Analysis.Report}} shows the engine's findings whatever is written into the game. The same choice is in [[setting:review-marks]] and also applies when you show a stored review.
- Toggle {{label:Board.Analysis.ShowVariations}} to insert better-move variations into the notation.
- Toggle {{label:Board.Analysis.AnnotateNovelties}} to mark the first move leaving your reference database with `N`. This option requires a ready reference database selected in [[page:library]].
- Click {{label:Board.Analysis.Analyze}} to start.

While a report runs, you can cancel it from the progress button. Editing the mainline cancels an in-progress report.

Once finished, {{label:Board.Analysis.Report}} shows:
- A quiet header with the engine, search limit, and date, plus a small {{label:Board.Analysis.Report.Regenerate}} button beside it. The full-width {{label:Board.Analysis.GenerateReport}} button appears only when there is no current report.
- A one-sentence summary above the scoreboard when the game started from a balanced position; no summary sentence is shown from an unbalanced start.
- One scoreboard with player names and ratings, {{label:Board.Analysis.Accuracy}} as the main number, {{label:Board.Analysis.Report.AverageLoss}}, accuracy by game phase, and the six move-quality rows with zero counts dimmed. Clicking a non-zero count jumps to those moves, and hovering or focusing any metric label explains what it measures.
- An {{label:Board.Analysis.Report.Evaluation}} chart with a zero line, explained on hover or keyboard focus. Hover a move in the chart to see its evaluation and each side's winning chances, including the draw chance when the engine reports it. When at least half of the moves have clock times, a {{label:Board.Analysis.Report.TimeUsage}} strip appears below the chart; click any bar to jump to that move.
- An opening and repertoire block showing the opening name, the novelty move (`N`) when present, and a repertoire note for your side only—matched by player name against your connected Lichess, Chess.com, or alias accounts in [[page:accounts]], or whichever side is at the bottom of the board if no name matches (flipping the board changes that side). It shows where you left your repertoire (clicking focuses that position with arrows) or how far you followed it. If the repertoire files could not be read completely, it shows one muted line: {{label:Board.Analysis.Report.RepertoireIncomplete}}
- {{label:Board.Analysis.Report.KeyMoments}}: lists the engine's findings together with the moves you marked (your own only-move mark `□` counts; a move with only a comment is not one). Where your mark and the engine's differ in a game you marked, a row shows both with {{label:Board.Analysis.Report.JudgementYou}} and {{label:Board.Analysis.Report.JudgementEngine}}. Your side is found by player name only (unlike the repertoire note, which falls back to the board's bottom side). Your opponent's moves appear only with a mistake or blunder (`?` or `??`) from the engine or with your own `?`, `??`, `!`, `!!`, or `□`, tagged {{label:Board.Analysis.Report.Tag.Opponent}} with whether you punished or missed it. While the review is current, the six move-quality counts, the count jump, and the chart follow the review's own marks (the chart marks each key moment). Click any row to jump to the position before the move so both board arrows (the played move and the better move) start from that square. Use {{label:Board.Analysis.Report.PreviousMoment}} and {{label:Board.Analysis.Report.NextMoment}} to step through them, or filter by {{label:Board.Analysis.Report.FilterBoth}}, {{label:Board.Analysis.Report.FilterWhite}}, or {{label:Board.Analysis.Report.FilterBlack}}. Moments also show tags such as {{label:Board.Analysis.Report.Tag.TurningPoint}} or {{label:Board.Analysis.Report.Tag.TimeTrouble}}, and the kind of mistake when the engine lines prove it.
- On your `?!`, `?`, and `??` moments, and on an opponent's `?` or `??` moments only, click {{label:Board.Analysis.Report.Explain}} to focus that position and open {{label:Board.Tabs.Coach}} with a question about that moment. This button is hidden when no AI connection is configured.

If you edit the game afterward, regenerate the report with {{label:Board.Analysis.GenerateReport}} or {{label:Board.Analysis.Report.Regenerate}} to update the review.
