---
id: databases
title: Databases, explorer, position search, players, and tournaments
summary: Add or download game databases, pick a reference database, search positions in the explorer, and browse games, players, and tournaments.
---

Databases live in [[page:library]] ({{label:SideBar.Library}}) alongside your PGN files, and are stored in [[setting:databases-directory]].

To add a database, open [[page:library]] and click {{label:Library.AddDatabase}}:
- {{label:Databases.Add.Web}}: download curated game databases from the catalog.
- {{label:Common.Local}}: pick a local PGN file (including `.pgn.zst` or `.pgn.bz2`), enter a {{label:Common.Name}} and optional {{label:Common.Description}}, and click {{label:Databases.Add.Convert}}.

Select a database in [[page:library]] to manage it:
- Check {{label:Databases.Settings.ReferenceDatabase}} to make it the default reference database for the explorer, repertoire builder, game report novelties, and the Coach.
- Check {{label:Databases.Settings.Indexed}} to create or remove search indexes for faster lookups.
- Click {{label:Databases.Settings.Explore}} to open the database table view.
- Under {{label:Databases.Settings.Actions}}, use {{label:Databases.Settings.AddGames}} to append PGN files, {{label:Databases.Settings.ExportPGN}} to export to PGN, or {{label:Common.Delete}} to remove the database.
- Under {{label:Databases.Settings.AdvancedTools}}, use {{label:Databases.Settings.MergePlayers}} to combine duplicate player entries, or {{label:Databases.Settings.RemoveDup}} and {{label:Databases.Settings.RemoveEmpty}} to clean up games.

Inside the database table view, switch between {{label:Common.Games}}, {{label:Databases.Card.Players}}, and {{label:Databases.Settings.Events}}:
- Search and sort games, preview a game (the preview can hide its moves with the eye button, [[setting:hide-preview-moves]]), or open it on the analysis board. Click {{label:Common.MoreOptions}} for further filters, including {{label:Databases.Game.Event}} (each edition of a recurring tournament is listed with its year); while they are hidden, a dot on the button shows that one of them is set. {{label:Databases.Game.SearchByPosition}} opens a board whose {{label:Board.Tabs.Database}} panel shows this database's games for the position you set up or play there.
- Select several games: Ctrl/Cmd-click adds or removes a game, Shift-click selects the rows in between, Ctrl/Cmd+A selects every result of the search, and Escape clears the selection. The bar above the list offers {{label:Databases.Selection.Export}} and {{label:Databases.Selection.Copy}}; you can also drag the selection onto a database in the panel that opens at the right. Games are written in the order the list shows.
- {{label:Databases.Renumber.Action}} in the ⋯ menu ({{label:Databases.Menu.Label}}) gives every game of the database the numbers 1 to N in the current sort of {{label:Common.Games}}. Search filters do not apply. For a linked collection the PGN file is rewritten in that order; with version history on, the previous state is saved as a version first.
- In {{label:Databases.Card.Players}}, select a player to view {{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}}, and {{label:Home.Personal.Openings}} (an interactive opening tree), plus FIDE info via {{label:Databases.FIDE.Info}}. Use {{label:Databases.OpeningTree.Prepare}} on {{label:Home.Personal.Openings}} to carry over the selected line, color, and {{label:Databases.OpeningTree.Since}} period.
- To see a player's official FIDE ratings, open {{label:Databases.FIDE.Info}} and pick the matching player with {{label:Databases.FIDE.ThisIsThePlayer}}. Studio remembers the choice, shows the current FIDE ratings under the player's name, and shows the rating history in {{label:Databases.FIDE.Info}}. {{label:Databases.FIDE.Change}} and {{label:Databases.FIDE.Unlink}} correct the choice.
- For a linked player, the game data in {{label:Board.Tabs.Info}} and in {{label:Databases.Game.EditData}} shows the FIDE rating of the game's month under that player's Elo field; {{label:Databases.FIDE.UseRating}} puts it in. The time control decides between standard, rapid and blitz. On the player's card, {{label:Databases.FIDE.FillMissing}} puts the FIDE rating of each game's month into every game of that player without a rating, after a confirmation with the number of games.
- In {{label:Databases.Settings.Events}}, search tournaments by name and sort by date, players, games, or average ELO. Select a tournament to see its games: double-click a game or press Enter to open it, and click the pencil ({{label:Databases.Game.EditData}}) or press F2 to edit its game data. {{label:Databases.Tournament.ShowInGameList}} on a tournament opens {{label:Common.Games}} filtered to that tournament.

In a player's {{label:Home.Personal.Preparation}} tab, compare their games with your repertoire files:
- Choose the opponent's color, the {{label:Databases.OpeningTree.Since}} period, and (with linked online accounts) {{label:Databases.OpeningTree.OverTheBoard}}, {{label:Databases.OpeningTree.Online}}, or {{label:Databases.Preparation.Both}}. Click {{label:Databases.Preparation.Refresh}} to run the comparison again, or click {{label:Databases.OpeningTree.Prepare}} to open the start position on an analysis board using that tab's color and {{label:Databases.OpeningTree.Since}} period.
- Raise {{label:Databases.Preparation.MinGames}} to hide lines and gaps the opponent played only rarely; your file folds those lines away and the training leaves them out.
- Review the lines the opponent plays and {{label:Databases.Preparation.GapsTitle}}. Click any row to open your repertoire file at that position with other side lines hidden; switch between {{label:Notation.PreparationOpponentLines}} and {{label:Notation.PreparationAllLines}} in the notation header.
- Click {{label:Databases.Preparation.TrainLines}} to start a timed practice run over those lines; your answers update the normal spaced-repetition schedule.
- To prepare against an opponent who only has a Lichess or Chess.com account, click {{label:Library.OnlineOpponent}} in [[page:library]] to look up their account, download their games, and open their card directly on the {{label:Home.Personal.Preparation}} tab (entering the same account again reopens it without downloading again).

On the analysis board, open {{label:Board.Tabs.Database}} to use the opening explorer:
- Choose {{label:Board.Database.LichessAll}} or {{label:Board.Database.LichessMaster}} in the source drop-down and in {{label:Board.Database.CompareWith}} (the Lichess online explorers require a signed-in Lichess account on [[page:accounts]]).
- {{label:Board.Database.Stats}} (move statistics) appear on top and {{label:Board.Database.Games}} (matching games) appear below; while both regions are shown, drag the divider between them to share the height. Use {{label:Board.Database.HideGames}} or {{label:Board.Database.ShowGames}} to hide or show the games list, and the settings gear to open or fold the source controls — both live in the panel header when the panel is its own tile and at the end of the source row when it is in the tabs. The {{label:Board.Area.Notation}} column shows each game's moves from the board position, with the next move in bold.
- Click {{label:Board.Database.CompareWith}} to view two sources side by side, or open {{label:Board.Database.Local.Position}} to switch between {{label:Board.Database.Local.Exact}} and {{label:Board.Database.Local.Partial}} position search (including {{label:Board.Database.Local.SimilarStructure}} for pawn-structure search and {{label:Fen.Empty}} for custom patterns).
- You can also show {{label:Board.Tabs.Database}} as its own area on the analysis board and use {{label:Board.Area.ReturnToTabs}} to send it back to the tabs.
- When {{label:Databases.OpeningTree.Prepare}} opens a board for a database player, the explorer starts with your reference database as a further column beside the opponent's games; click {{label:Board.Database.RemoveReference}} to hide a column or {{label:Board.Database.AddColumn}} to add another.
