---
id: library-and-files
title: Files and the Library
summary: Set up a workspace folder, create and organize PGN files, open and save games, and manage the trash.
---

[[page:library]] ({{label:SideBar.Library}}) brings together your workspace PGN files (games, repertoires, tournaments, puzzles, and other files) and your game databases.

Before creating files, choose a workspace folder. If no folder is set yet, click {{label:Files.ChooseFolder}} on [[page:library]], or configure [[setting:files-directory]] ({{label:Settings.Directories.Files}}) under [[settings-category:directories]].

On [[page:library]]:
- Click {{label:Files.CreateFile}} to create a new PGN file or {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} to organize files into subfolders. Rename a folder with {{label:Library.Folders.Rename}} (the pencil in its row); its files keep their training progress. {{label:Library.Folders.OnlineGames}} keeps its name and is always listed last.
- Use the {{label:Common.Search}} input and the {{label:Files.FileType}} dropdown to filter by file type or {{label:Library.GamesDatabase}}.
- Select a file to preview its games (the preview can hide its moves with the eye button, [[setting:hide-preview-moves]]), open it on the analysis board, or use {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}}, and {{label:Common.Delete}}.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} in a file's preview saves an identical copy of the file, for example a repertoire with all its variations, to a place you choose.
- On Linux and macOS, for games downloaded from your accounts and other PGN files with a search index, {{label:Collections.SearchGames}} shows the same games in the database view, with filters and player and opening statistics. A double-click on such a file in the list opens the same view. The PGN file stays the original: changes you make there are saved in it.
- Drag a PGN file or a single game onto a database to copy it. Drop PGN files from your file manager onto a database to import them, or anywhere else to open them as board tabs.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} creates a folder for your databases. Drag databases and folders into it, or use {{label:Files.Move}}. Folders are real folders in your Databases folder. An opponent's downloaded games go into {{label:Library.Folders.Opponents}}. Your own online games go into {{label:Library.Folders.OnlineGames}}: on Windows in your Databases folder, on Linux and macOS as PGN files among your files. You can move the games anywhere.

While editing a file on the analysis board:
- Save changes with the save button in the board's top bar (shown when auto-save is off, unavailable, or failed), {{label:Common.Save}} in the application menu, or the {{label:Settings.Keybinds.Actions.SAVE_FILE}} shortcut.
- Turn on [[setting:auto-save]] ({{label:Settings.AutoSave}}) to save edits to opened files automatically.
- Use {{label:Board.Database.Save}} in the application menu (or {{label:Board.Action.More}} -> {{label:Board.Database.Save}} in the board's top bar) to save the current game into another library file or database.

Moving a file to {{label:Files.Trash}} does not delete it permanently right away. You can immediately click {{label:Common.Undo}} in the notice, or scroll to the {{label:Files.Trash}} section in [[page:library]] to {{label:Files.Restore}} a file, {{label:Files.DeletePermanently}}, or {{label:Files.EmptyTrash}}.

When your ChessRiddle account is connected, click {{label:Library.Sync.Action}} on [[page:library]] to sync selected PGN files and game databases to your private Library on ChessRiddle (up to 100 files, 5 MB, 40,000 moves and 5,000 games per file). Edits, renames, deselections, and removals update your files on ChessRiddle automatically; downloaded game histories stay local. Turning sync off lets you keep or remove the synced files on ChessRiddle. To use your files on another computer, sign in there with the same account and turn on sync; files from your other devices are listed in the sync dialog, and {{label:Library.Sync.Remote.Get}} downloads them. From then on, edits on one device reach the others, and Studio checks ChessRiddle every minute. A new name shows on ChessRiddle, but not on your other computers. If you deselect a file, delete it, or remove it from ChessRiddle on one computer, your other computers keep theirs and show "{{label:Library.Sync.File.RemovedElsewhere}}". There, {{label:Library.Sync.File.UploadAgain}} puts it back on ChessRiddle, and {{label:Files.MoveToTrash}} removes a PGN file from that computer too. If a file was changed on two devices, or your device and ChessRiddle have files with the same name but different content, Studio asks which version to keep: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}}, or {{label:Library.Sync.Conflict.KeepBoth}}. If you choose another database folder and synced databases are not in it, database sync pauses and Studio asks what should happen to their copies on ChessRiddle: {{label:Library.Sync.DatabaseFolder.Keep}} or {{label:Library.Sync.DatabaseFolder.Remove}}. The website itself stays read-only.
