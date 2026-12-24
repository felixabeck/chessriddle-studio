---
id: play-against-engine
title: Playing against an engine
summary: Configure a game against a local engine or another human, set time controls and opening books, and play from any position.
---

To start a game, open [[page:new-tab]] and click {{label:Home.Card.PlayChess.Button}}. You can also play from any position on an analysis board by clicking {{label:Board.Action.PlayFromHere}} in the board's top bar or right-clicking a move in the notation.

Before starting the game:
- For each side, choose {{label:Board.Opponent.Human}} (with a name) or {{label:Common.Engine}} (pick an installed engine from [[page:engines]] and adjust its per-game UCI options).
- Click {{label:Board.Action.ChangeColors}} to swap White and Black.
- Under {{label:Board.Opponent.TimeSettings}}, a human side chooses {{label:GoMode.Time}} (with {{label:GoMode.Time}} and {{label:Board.Opponent.Increment}}) or {{label:Board.Opponent.Unlimited}}. An engine side chooses {{label:Board.Opponent.PerMove}}, where it thinks a fixed time for each move (3 seconds unless you change it, or a depth or a number of nodes instead), or {{label:Board.Opponent.Clock}}, where it plays on a clock like a human. When both sides play on a clock, {{label:Board.Opponent.SameTimeControl}} keeps their times equal: changing one side's time changes the other's. The option is hidden while an engine plays {{label:Board.Opponent.PerMove}}, because that engine keeps its own time.
- For an engine side, {{label:Board.Opponent.Strength}} offers {{label:Board.Opponent.FullStrength}} or {{label:Board.Opponent.LimitedStrength}}. With {{label:Board.Opponent.LimitedStrength}}, a slider sets the rating the engine plays at, for example about 1500 Elo. It appears only for engines that support a strength limit, such as Stockfish. The engine's CPU threads and hash size are under {{label:Board.Opponent.AdvancedSettings}}. Maia has no full strength: its slider sets the Lichess rating of the human it plays like.
- Optionally check {{label:Board.Opponent.EnableOpeningBook}}, choose an {{label:Board.Opponent.OpeningBookFile}}, and set {{label:Board.Opponent.OpeningBookMaxPlies}}. A PGN or EPD book gives the game a random start; it is not used if you start from your own position or moves.
- Use {{label:Board.Action.EditPosition}} in the {{label:Board.Action.More}} menu of the board's top bar (or press `E`) before starting if you want to play from a custom position.
- Click {{label:Board.Opponent.StartGame}} to begin.

During a game:
- Premoves are enabled when playing as a human against an engine.
- Use {{label:Board.Action.TakeBack}} in the board's top bar to take back your last move.
- Click {{label:Board.Opponent.Resign}} (or {{label:Board.Opponent.Abort}} in an engine-vs-engine match) to end the game.
- Click {{label:Board.Analysis.Analyze}} at any time to switch the tab to analysis mode, or {{label:Board.Analysis.Logs}} to inspect engine logs.
- When a game finishes, click {{label:Home.NewGame}} to set up another game.

To copy the game as PGN, choose {{label:Board.Action.CopyPgn}} in the {{label:Board.Action.More}} menu (`Ctrl/Cmd+K`). Before or after a game, {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V` while the board has focus) opens the PGN or FEN from the clipboard in a new analysis tab. It is not available while a game is running.
