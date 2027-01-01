---
id: engines
title: Chess engines and the analysis panel
summary: Install or add local and cloud engines, configure UCI options, and use live analysis on the board.
---

Manage your chess engines on [[page:engines]] ({{label:SideBar.Engines}}).

To add an engine, click {{label:Common.AddNew}} on [[page:engines]] to open {{label:Engines.Add.Title}}:
- {{label:Common.Download}}: install a preconfigured engine (such as Stockfish) from the catalog with {{label:Common.Install}}. Maia plays like a human of the rating you choose. Leela Chess Zero, offered on Windows, needs an NVIDIA graphics card.
- {{label:Engines.Add.Cloud}}: add online analysis engines (ChessDB or Lichess Cloud) with {{label:Common.Add}}.
- {{label:Engines.Add.FromFile}}: register a UCI engine binary already on your computer.

Select any engine on [[page:engines]] to configure it. For local engines you can edit general details, set default UCI options (such as Threads, Hash, and MultiPV), attach resource files like Syzygy tablebases, click {{label:Engines.Settings.Reset}} to restore defaults, {{label:Common.Duplicate}} to copy the configuration, or {{label:Common.Remove}} to remove it. For cloud engines you can edit the name and {{label:Engines.Settings.NumOfLines}}. For every engine you can pick the {{label:Settings.Drawing.Color}} of its card and its arrows on the board, and click its picture to choose another one.

To use a newer version of an engine, or when its program file was moved or replaced, click {{label:Engines.Upgrade.Title}}: pick a build from the catalog or {{label:Engines.Program.ChooseFile}}. The engine keeps every setting the new program supports, and its color and picture.

On the analysis board, open the {{label:Board.Tabs.Analysis}} tab:
- Click {{label:Board.Analysis.SelectEngines}} to choose which installed engines are loaded in the panel, or {{label:Board.Analysis.ManageEngines}} to jump to [[page:engines]].
- Click {{label:Board.Analysis.EnableEngine}} or {{label:Board.Analysis.DisableEngine}} on an engine card to start or pause analysis, or use {{label:Board.Analysis.EnableAllEngines}} in the bottom row.
- The first time you open a board, it starts engines by itself as set in [[setting:engine-start]]: by default the engines you last started by hand.
- Click {{label:Board.Analysis.CheckThreat}} (or press the {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}} shortcut) to analyze the opponent's threat.
- Use the line selector on a card to pick 1 to 5 lines, or click {{label:Board.Analysis.EngineSettings}} to adjust per-tab settings like search limit and UCI options.
- Drag an engine card by its six-dot grip ({{label:Board.Analysis.ReorderEngine}}) to reorder it or pull it out onto the board as its own window, or click the grip to move it by keyboard. Click {{label:Board.Area.ReturnToEngines}} or drag the window back over the tab list (or the {{label:Board.Tabs.Analysis}} header) to return it. Click the engine's name in its window to put another of your engines in the same place. To show an engine on another screen, choose {{label:Board.SecondWindow.Move}} in the menu of its grip or in the header of its window (widen a narrow window to see it); the topic “Analysis board, variations, comments, and arrows” explains the second window.
- When an engine fails, click {{label:Board.Analysis.Logs}} beside {{label:Board.Analysis.RetryEngine}} to inspect its UCI communication. For a running engine, the same button is under {{label:Board.Analysis.EngineSettings}} on its card.

Control engine arrows on the board with [[setting:arrows]] ({{label:Settings.Arrows}}). Local engines are stored in the folder set at [[setting:engines-directory]].
