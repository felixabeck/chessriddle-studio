---
id: chess-books
title: Chess books (PDF)
summary: Open a chess book as a PDF beside the board, click a diagram to put its position on the board, and analyze it.
---

To open a chess book, choose {{label:Menu.File.OpenBook}} in the application menu or click {{label:Home.Card.OpenBook.Button}} on [[page:new-tab]], then pick a PDF file. The book opens in an analysis tab: the board on the left, the pages in the {{label:Board.Tabs.Book}} panel on the right. Studio remembers the page you were on, also after a restart.

- {{label:Book.FitPage}} shows one whole page, and the wheel turns the pages. {{label:Book.FitWidth}} shows all pages as one long list. Hold Ctrl (Cmd on a Mac) and turn the wheel to zoom, or use the buttons with the magnifying glass.
- Your last books stand in the list on [[page:new-tab]] with the page you were on, also under {{label:Home.Library.Books}}. Click one to read on there.
- {{label:Book.Contents.Title}} opens the book's table of contents and {{label:Book.Search.Open}} finds a text in it, if the PDF has them. A scanned book holds no text to search.
- Studio finds the diagrams on each page by itself. Move the pointer over a diagram to see its outline and click it.
- If a diagram has no outline, click {{label:Book.SelectDiagram}} and draw a box around it.
- A dialog shows the position Studio recognized. Compare it with the book, correct squares if needed, choose who is to move and click {{label:Book.Dialog.Analyse}}. If the book prints the board from Black's side, click {{label:Book.Dialog.TurnBoard}} first.
- The position replaces the game on the board of this tab. If that game has unsaved changes, Studio asks first.
- Recognition runs on this computer and needs no AI connection. With an AI connection in [[settings-category:coach]], the dialog can also read the diagram with AI. Before the first reading, Studio says what it sends.
- With an AI connection, {{label:Book.Dialog.AnalyseWithMoves}} also reads the moves the book gives after the diagram, from its page and, when the text goes on there, the next page. Studio checks every move: a move that cannot be played ends its line and stays as a comment "Unclear in the book". Before the first reading, Studio says what it sends.
- If the book's file was moved or renamed, the panel offers {{label:Book.OpenAgain}}.
