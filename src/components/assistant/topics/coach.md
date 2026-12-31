---
id: coach
title: Coach: your games and insights
summary: Automatically review your own games in the background with your local engine, track cross-game insights, and view stored reviews without re-analyzing.
---

Open [[page:coach]] ({{label:SideBar.Coach}}) from the pinned header link to review your own games and track patterns across them. The review runs locally with your own chess engine, and your games and reviews stay on this computer. Something goes to an AI provider only when you use an AI connection. The topic “Coach and AI connections” lists what is sent.

In a smaller window, {{label:Coach.Section.MyGames}} has three tabs: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} and {{label:Coach.Games.SetupTab}}. A wide window shows everything side by side.

Under {{label:Coach.YourGames.Title}}, Studio combines your connected Lichess, Chess.com, or alias accounts from [[page:accounts]] with any player names you enter with {{label:Coach.YourGames.AddName}}. Account collections and account databases are included automatically; any other collection or database in your library can be switched on or off as a game source. A game counts as yours when exactly one player matches one of your names, and unmatched games trigger a prompt to add another name.

Under {{label:Coach.Status.Title}}, background review is on by default and runs one game at a time while Studio is open:
- Choose a local chess engine on [[page:engines]] ({{label:SideBar.Engines}}) if none is installed yet.
- Background review pauses automatically whenever you run a manual game report. You can also use {{label:Coach.Status.Pause}} and {{label:Coach.Status.Resume}} at any time.
- Turn automatic review off with [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}), here or under [[settings-category:analysis]].
- By default, Studio reviews games from the last 12 months, newest first. Turn on [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) to include older games too.
- [[setting:background-review-strength]] sets how long the engine searches each position: {{label:Settings.BackgroundReview.Strength.Quick}} or {{label:Settings.BackgroundReview.Strength.Own}}, which uses the limit you last chose for a report. It applies to games reviewed from then on; a stronger review takes longer.

The Coach can check your repertoire against ChessDB, a public database of evaluated positions. Ask it to, and say which repertoire it should check and from which loss on a move matters to you. Studio then asks ChessDB about every position in which it is your move, about one per second, in the background. The first time it shows you what is sent, and nothing is sent before you accept. A line in the Coach panel and on this page shows how far the check is, with {{label:Coach.Status.Pause}} and {{label:Common.Stop}}. Then ask the Coach what it found: it names the moves with links to the positions and can have your engine look at the serious ones. Tell it which moves you play on purpose: they come back only when their evaluation gets clearly worse.

The Coach can have your engine look at any position, on every page. It can also work through a large task on its own, for example translate the comments of a whole repertoire, add explanations, or add lines to many games. Ask for it in the chat and say which chapters or games you mean. The Coach then starts a job: while Studio is open, it works on one chapter or game after the other in the background, and you do not have to ask it to continue. The job changes only these chapters and games, only in the way you asked for, and never the moves that were played. A line in the Coach panel and on this page shows how far it is, with {{label:Coach.Status.Pause}}, {{label:Coach.Status.Resume}} and {{label:Common.Stop}}. After a restart the job goes on. A chapter or game with unsaved changes waits until you save it, and your own use of the engine comes first. When the limit of your AI plan is reached, the job pauses and keeps its place. At the end the line lists what was left out. Once the job is paused or over, {{label:Coach.Notebook.Changes.Action.UndoAll}} takes back what it changed, except in chapters and games that were changed again since.

Under {{label:Coach.Insights.Title}}, filter by window (last 30 games, last 100 games, or last 12 months), time control, and color to see:
- Overall accuracy and accuracy by game phase (opening, middlegame, endgame).
- Mistakes per game by kind and by phase.
- How often games have clock data, reach time trouble, and have mistakes in time trouble.
- How often you left your repertoire first and your most frequent departure points. Click a departure point to show that position in your repertoire, or to open one of the games that left it there; the board shows the position before the departing move.

At least 5 matching reviewed games are needed before numbers appear, and changes against the preceding window appear once both windows have enough games. Ratings, win rates, and game results are not shown in Insights.

Under {{label:Coach.Games.Title}}, Studio lists up to 50 of your newest reviewed games. Click any row to open that game on the analysis board with {{label:Board.Analysis.Report}} in front.

Whenever you open a game whose moves match a stored review, the review opens by itself, without running the engine again: {{label:Board.Analysis.Report}} shows it, and its evaluations and move marks stand in the notation as your choice in [[setting:review-marks]] says. It is only shown, never saved into the game, and your own marks stay.
