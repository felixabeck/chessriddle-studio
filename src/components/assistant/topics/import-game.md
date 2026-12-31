---
id: import-game
title: Importing a game
summary: Import a game from a PGN file, pasted PGN text, a Lichess or Chess.com URL, a FEN position, or photos or PDF scans of a handwritten scoresheet.
---

To import a game or position, open [[page:new-tab]] and click {{label:Home.Card.ImportGame.Button}} to open the {{label:Home.Card.ImportGame.Title}} dialog. You can also open a PGN file directly from {{label:Menu.File.OpenFile}} in the application menu (or the {{label:Settings.Keybinds.Actions.OPEN_FILE}} shortcut). When AI features are available, you can also go straight to reading a scoresheet: click {{label:Import.PhotoGame}} beside {{label:Databases.NewGame}} in a database's details in [[page:library]], or choose {{label:Menu.File.GameFromPhoto}} in the application menu (or the {{label:Settings.Keybinds.Actions.PHOTO_GAME}} shortcut).

In the {{label:Home.Card.ImportGame.Title}} dialog, choose one of the options:
- **PGN**: pick a {{label:Common.PGNFile}} from your computer or paste text into {{label:Common.PGNGame}}. Check {{label:Import.SaveToCollection}} to save a copy into your workspace folder in [[page:library]], then enter a {{label:Common.Name}} and pick a {{label:Files.FileType}}. Pasted text with several games is always stored as a file in your [[page:library]].
- **{{label:Import.Online}}**: paste a Lichess or Chess.com {{label:Import.GameURL}} to fetch the game and open it on an analysis board.
- **FEN**: paste a FEN string to open an analysis board starting from that position.
- **{{label:Import.FromPhoto}}** (when AI features are available): transcribe 1 to 4 photos or PDF pages of a handwritten scoresheet into a new game. This requires at least one AI connection in [[settings-category:coach]] ({{label:Settings.AI}}).

For PGN, {{label:Import.Online}}, and FEN, click {{label:Home.Card.ImportGame.Button}} to load the game into the current tab.

To import with **{{label:Import.FromPhoto}}**:
- Add up to 4 JPEG, PNG, or WebP photos or PDF pages using {{label:Scoresheet.Intake.ChoosePhotos}}, {{label:Scoresheet.Intake.PasteFromClipboard}} (or Ctrl+V / Cmd+V while the pane is open), or by dragging and dropping photos or PDF files onto the open pane. Pasting works for photos only. Each PDF page counts as one photo; from a longer PDF, the first pages are used.
- Choose the AI connection and vision-capable model with the model button or in [[setting:coach-model]] ({{label:Settings.Coach.Model}}).
- Click {{label:Scoresheet.Read.Button}} to start. Before the first reading on a connection, {{label:Scoresheet.Notice.Title}} explains that the selected photos (including player names and anything else written on the sheet) are sent to that provider, with metadata such as camera location removed first and no other data sent.
- Studio checks every move against standard chess rules from the starting position and opens the game in a new unsaved analysis tab with the {{label:Board.Tabs.Photo}} panel beside the board.
- Clock times written beside the moves are read too and show after each move in the notation. If a time control is written on the sheet, Studio fills it in. While you review, the {{label:Board.Tabs.Photo}} panel shows the game's {{label:GameInfo.TimeControl}}; a time control you pick there is also used for the next sheet that has none written.
- If you only write the time when it changes, turn on {{label:Scoresheet.CopyBlankTimes}} in the panel: a move without a time then gets the time of that player's move before and counts like a written one, also for the next sheets. Nothing is copied after a player's last written time, across extra time added at a time control, or for a player who wrote the time for fewer than half of the moves.
- To complete the player names and ratings, click {{label:Scoresheet.Players.FindInFide}} beside a name under {{label:Scoresheet.Players}} in the {{label:Board.Tabs.Photo}} panel. Correct the name in the search field if the sheet was misread, then click {{label:Databases.FIDE.UseForGame}} on the right player: Studio writes the FIDE spelling of the name, remembers the player's FIDE ID, and fills an empty Elo with the FIDE rating of the game's month. An Elo already in the game is kept.
- Doubtful or corrected moves are marked as unsure in the notation. Step through them in the {{label:Board.Tabs.Photo}} panel and click {{label:Scoresheet.MarkAsChecked}} as you verify each move. If you correct a move in the middle or continue past a stop point, click {{label:Scoresheet.ContinueWithSheet}} to replay the following legal moves from the sheet. The marks stay until each move is corrected or marked as checked, and the {{label:Board.Tabs.Photo}} panel can be dragged out of the tabs and placed like the other panels.
- Save the game into a file or database using the normal save flow ({{label:Common.Save}} in the application menu, the save button, or {{label:Board.Database.Save}}). A game started with {{label:Import.PhotoGame}} in a database is saved straight into that database.
- Studio stores the photos on this computer as soon as the game is imported. When you save the game in a PGN file or a database, it keeps a reference to them, so the {{label:Board.Tabs.Photo}} panel shows them again whenever the game is opened. Photos are never uploaded, and Library sync does not send them.
- If a photo is not on this computer (for example a PGN copied from another computer), the panel says so and {{label:Scoresheet.LoadPhotoAgain}} attaches it again without sending it anywhere.
- Photos no longer referenced by any game Studio knows about are removed after a day, so a game copied outside Studio keeps only a reference to its photos.
