---
id: online-accounts
title: Online accounts and opponent preparation
summary: Add Lichess and Chess.com accounts, download your games, and link online accounts to database players to study an opponent's openings.
---

Manage your Lichess and Chess.com accounts on [[page:accounts]] ({{label:SideBar.Accounts}}).

To add an account:
1. Click {{label:Home.Accounts.Add}} on [[page:accounts]].
2. Optionally enter or select a {{label:Home.Accounts.PlayerName}} to group multiple accounts under one player profile.
3. Choose Lichess or Chess.com under {{label:Home.Accounts.Website}} and enter the {{label:Home.Accounts.Username}}.
4. For Lichess, optionally check {{label:Home.Accounts.LoginWithBrowser}} to sign in with OAuth. Signing in unlocks faster game downloads and the Lichess online opening explorers on the analysis board.
5. Click {{label:Common.Add}}.

On each account card on [[page:accounts]]:
- Click {{label:Home.Accounts.UpdateStats}} to refresh your ratings and stats.
- Click the download button to download your games into a local database (subsequent downloads fetch only new games since the last download).
- After the first download, Studio fetches your new games by itself: when it starts, when you come back to its window and every half hour while it is open.
- On Linux and macOS, your downloaded games are kept as a PGN file, which the first download creates in the {{label:Library.Folders.OnlineGames}} folder of [[page:library]].
- Click {{label:Home.Accounts.RemoveAccount}} to remove the account.
- Once games are downloaded, the right side of [[page:accounts]] displays your personal statistics ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}}, and {{label:Home.Personal.Openings}}).

To study an opponent's online openings from a database:
1. Open a database in [[page:library]] and switch to the {{label:Databases.Card.Players}} tab.
2. Select a player to open their player card.
3. Click {{label:Databases.Opponent.AddShort}} beside the player's name to link one or more Lichess or Chess.com usernames to that player.
4. Click {{label:Databases.Opponent.Manage}} to filter by {{label:Databases.OpeningTree.Since}} and {{label:Databases.Opponent.TimeControls}}, or to {{label:Databases.Opponent.RemoveGames}} or {{label:Databases.Opponent.Unlink}}.
5. Click {{label:Databases.Opponent.Download}} (or {{label:Databases.Opponent.Update}}) to fetch their online games.
6. Click {{label:Databases.OpeningTree.Prepare}} from the player card's tabs ({{label:Home.Personal.Preparation}} or {{label:Home.Personal.Openings}}) to open an analysis board with the opponent's games pinned in the explorer; open {{label:Home.Personal.Openings}} first to browse their over-the-board and online opening tree, filter by color and {{label:Databases.OpeningTree.Since}}, and choose a specific line.
