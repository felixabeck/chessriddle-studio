---
id: chessbase-import
title: Importing databases from ChessBase
summary: Import a ChessBase database or archive straight into a Studio database.
---

ChessRiddle Studio imports ChessBase databases (`.cbh`, `.2cbh`) and ChessBase archives (`.cbv`, `.cbz`) directly. Variations, comments in every language, symbols, colored arrows and squares, engine evaluations and time annotations come along.

Follow these steps to import from ChessBase:
1. Open [[page:library]], click {{label:Library.AddDatabase}} and switch to the {{label:Common.Local}} tab.
2. Pick the database's `.cbh` or `.2cbh` file, or a `.cbv` or `.cbz` archive. You can also drop the file on the window.
3. Give the database a {{label:Common.Name}}. For a `.cbz` archive, also enter the {{label:Databases.Add.ArchivePassword}}.
4. Click {{label:Databases.Add.Convert}}.

Studio reads a temporary copy of the database and never changes your ChessBase files. A large database such as the Mega Database takes a while and needs free disk space for that copy.

Studio cannot import `.cbone` or `.cbf` databases. Save them as a `.cbh` database in ChessBase, or export them as PGN, and import that file. If you pick one of them, Studio opens the {{label:ChessBaseGuide.Title}} dialog.

The imported database appears in [[page:library]], where you can explore its games, players and tournaments or set it as your {{label:Databases.Settings.ReferenceDatabase}}. To take your games elsewhere, export the database as PGN.

Opening books (`.ctg`) are not imported; Studio reads them where they are and never changes them. Add one to the board's opening explorer with {{label:Board.Database.AddBook}}, or choose it as {{label:Board.Opponent.OpeningBookFile}} when you play against an engine. Keep the book's `.ctg`, `.cto` and `.ctb` files in one folder.
