---
id: coach-notebook
title: Coach: your notebook
summary: Keep your own chess principles, position lessons, study notes, and game notes with a mistake tally in Studio, with daily backups and Markdown export.
---

Open [[page:coach]] ({{label:SideBar.Coach}}) and switch to [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) to keep your own chess principles, position lessons, study notes, and game notes in one place. The notebook starts empty, stays on this computer, and works without an AI connection.

The notebook has four tabs with counts:
- {{label:Coach.Notebook.Tab.Principles}}: rules and habits you want to play by. Put up to five principles in focus with the target button: a principle in focus shows a filled target and {{label:Coach.Notebook.Badge.InFocus}} on its card, and the card stays where it is. When the list is loaded, principles in focus come first. Studio recommends around three; archiving a principle removes it from focus. A principle shows "kept in N of M rated games" across the newest ten game notes that rate it.
- {{label:Coach.Notebook.Tab.Lessons}}: key positions with an optional move line and notes. Click {{label:Coach.Notebook.Action.OpenInAnalysis}} on a lesson card to open that position and its line in a new analysis tab. Click {{label:LessonTraining.TrainLessons}} to train the lessons that have a position on {{label:Puzzle.Source.Lessons}}, with their titles hidden.
- {{label:Coach.Notebook.Tab.Notes}}: free-form study notes, reflections, and reminders.
- {{label:Coach.Notebook.Tab.GameNotes}}: conclusions, move takeaways, principle ratings, and a mistake tally for your games.

Click {{label:Coach.Notebook.Action.New}} to create a principle, lesson, or note, or {{label:Coach.Notebook.Action.Edit}} on a card to change it:
- Add an optional group label to organize cards under group headings, with ungrouped entries first. Existing group labels appear as suggestions.
- In a lesson, play the moves of {{label:Coach.Notebook.Dialog.LineLabel}} on the board beside the position, or type them in the field. {{label:Coach.Notebook.Dialog.TakeBack}} removes the last move.
- Write notes in plain text with light markup: paragraphs, `-` and `1.` lists, `**bold**`, `*italic*`, and inline code in backticks.
- Use the search box to filter by title, notes, group, or source.
- Use {{label:Coach.Notebook.Action.Archive}} to hide entries you no longer need active, turn on {{label:Coach.Notebook.ShowArchived}} to see them, and click {{label:Coach.Notebook.Action.Restore}} to bring them back. {{label:Coach.Notebook.Action.Delete}} asks once and deletes permanently.

To save a position from an analysis board, open {{label:Board.Action.More}} in the top bar and choose {{label:Board.Action.SavePositionToNotebook}}. Studio prefills the selected position, board orientation, up to ten following moves, and a source from the game headers without changing the game.

A lesson can keep a picture of its position, such as a screenshot from a book or an online course:
- In the lesson dialog, click {{label:Coach.Notebook.Picture.Paste}} (or press Ctrl/Cmd+V outside a text field) or {{label:Coach.Notebook.Picture.Choose}} to pick a JPEG, PNG, or WebP file. Studio saves the picture with the lesson on this computer, also without an AI connection, and the lesson's card shows it until the lesson has a position. {{label:Coach.Notebook.Picture.Remove}} takes it off the lesson.
- To put the position on the board yourself, click {{label:Coach.Notebook.Dialog.SetUpPosition}}: drag pieces onto the board from beside it, drag a piece off the board to remove it, choose {{label:Coach.Notebook.Dialog.SideToMove}}, and click {{label:Coach.Notebook.SetUp.Apply}}. The picture stands beside the board while you copy it.
- With an AI connection, click the button that names your connection to read the position. When the picture does not show whose move it is, set {{label:Coach.Notebook.Dialog.SideToMove}} first; the reading uses your choice. Before the first picture goes to a connection, Studio asks once ({{label:Coach.Notebook.Picture.Notice.Title}}).
- The position appears in {{label:Coach.Notebook.Dialog.PositionLabel}}, and {{label:Common.Undo}} brings back what the field held before. Correct a misread piece in that field or with {{label:Coach.Notebook.Dialog.SetUpPosition}}.

With an AI connection, you can bring notes you keep elsewhere, such as a training document, into the notebook:
- Open the {{label:Coach.Notebook.Menu.Label}} menu and choose {{label:Coach.Notebook.Menu.Import}}. Choose a Word document (.docx), a text file (.txt), or a Markdown file (.md), or paste text. PDF files cannot be imported. A picture in a Word document becomes `[picture 1]`, `[picture 2]`, and so on in the text and is not sent with it; Studio keeps up to 200 pictures of a document as small copies while you import.
- The dialog shows the size of the text and in how many parts it is read. Nothing is sent before you click the button that names your connection; then the text goes to that provider part by part. If that connection has not accepted the Coach notice yet, the dialog offers {{label:PersonalCoach.ShowNotice}} first.
- The model sorts your notes into principles, lessons, and notes in your own words, and proposes a training plan when the notes describe how you train. It adds no advice of its own. A proposal that speaks about a pictured board shows that picture; click it to see it larger.
- Studio then marks proposals that are already in your notebook and the later copies of a proposal that appears twice in the text; these start switched off, and the first copy stays on unless it is already in your notebook. The model also marks proposals that say the same or contradict each other, with its reason. Click {{label:Coach.Import.SkipCompare}} to open the review without the model's marks.
- In the review, switch each proposal on or off, and click {{label:Coach.Import.Review.Edit}} to change its title, notes, group, or kind. Review a proposed plan with {{label:PersonalCoach.Proposal.Review}}, and see under {{label:Coach.Import.Review.NotImported}} what was left out.
- To give such a proposal its position, click the button on it that names your connection, or read the positions of all pictures at once with the button above the proposals. Only then is a picture sent to that provider, one at a time; {{label:Common.Stop}} ends the reading. The read position appears on a small board beside the picture. Correct it in {{label:Coach.Notebook.Dialog.PositionLabel}}, with {{label:Coach.Notebook.Dialog.SideToMove}} or {{label:Coach.Notebook.Dialog.FlipBoard}}, then click {{label:Coach.Import.Picture.Use}}: the proposal becomes a lesson that opens on that position. {{label:Coach.Import.Picture.NoPosition}} leaves the proposal as it was, and {{label:Coach.Import.Picture.UseAll}} takes every read position as it stands. Studio never saves a picture: the lesson keeps only the position.
- {{label:Coach.Import.Save.Button}} saves every switched-on proposal at once as your own entry, with a source that names the import, the file (or pasted text), and the date. Nothing is saved before that, and closing the review asks once.

Write a game note from an analysis board without changing the game:
- Open {{label:Board.Action.More}} and choose {{label:Board.Action.GameNote}} to write or edit the note for the open game.
- Click {{label:Board.Analysis.Report.Note}} on a key moment in the {{label:Board.Analysis.Report}} panel to add a prefilled takeaway for that move.
- Right-click a mainline move and choose {{label:Coach.Notebook.GameNote.AddTakeaway}} to add a takeaway for that move. Side-line moves do not have this item.
- Write a {{label:Coach.Notebook.GameNote.ConclusionLabel}}, add {{label:Coach.Notebook.GameNote.TakeawaysLabel}} for mainline moves or the whole game with a kind of mistake, and mark your principles in focus by hand as {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}}, or {{label:Coach.Notebook.GameNote.NotRated}}.
- Studio starts with four default kinds of mistake in your interface language: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}}, and {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Choose {{label:Coach.Notebook.GameNote.ManageCategories}} in the note dialog or beside the tally to add, rename, reorder, or remove categories; renaming keeps all counts, while removing keeps the takeaway text and clears its category.
- A game note belongs to the game's moves, not to a file or database slot. Two games with the same moves share one note. If you change a game's moves later, the changed game starts without a note and the old note stays in {{label:Coach.Notebook.Tab.GameNotes}}.

With an AI connection, games you annotated yourself can become game notes without writing them again:
- In the {{label:Coach.Notebook.Tab.GameNotes}} tab, click {{label:Coach.GameImport.Entry}} and choose a source of your games from {{label:Coach.Section.MyGames}}. If the connection has not accepted the Coach notice yet, the dialog offers {{label:PersonalCoach.ShowNotice}} first.
- Studio looks through the newest 2,000 games of that source on this computer. It reads a game only when it is yours and holds at least 40 characters of your own comments. A game that already has a game note is left out; of two games with the same moves, only the newer one is read. When the whole game is too long to send, its main line goes with every comment on it but without the side lines; a game whose main line is too long with its comments is left out rather than sent without them. The dialog shows how many games were looked at and why games were left out.
- Nothing is sent before you click the button that names your connection. Then each game goes to that provider with its moves, headers, and your comments, one game at a time, at most 200 games in one run. Click {{label:Coach.GameImport.Stop}} to stop; the games read so far stay in the review.
- The model uses only what you wrote in your comments. It writes a conclusion and takeaways in your own words and adds no evaluation or advice of its own. A takeaway gets one of your kinds of mistake only where your comment makes it plain. Old games get no principle marks.
- In {{label:Coach.GameImport.Review.Title}}, switch each proposed note on or off and edit its conclusion and takeaways. The lists below show which games held nothing to note and which could not be read.
- The save button stores every switched-on note at once. Nothing is saved before that, an existing game note is never overwritten, and closing the review asks once. The next run goes on with the games that have no game note yet.

With an AI connection, a separate record of your games, such as a tracking sheet with one row per game, can become game notes as well:
- In the {{label:Coach.Notebook.Tab.GameNotes}} tab, click {{label:Coach.SheetImport.Entry}}, choose the source of your games, then a Word, text or Markdown file, or paste the text.
- Nothing is sent before you click the button that names your connection. Then the sheet goes to that provider part by part. The model only copies what you wrote about each game: the date, opponent, colour and result it names, all your text about the game as its conclusion, and a takeaway for each move your text names.
- Studio finds each game among your games on this computer by date, opponent, colour and result; your games are not sent. When several games fit, you choose one; an entry without a game of yours is not saved.
- In {{label:Coach.SheetImport.Review.Title}}, switch each note on or off and edit it. When a game already has a game note, the text is added below it and the review shows the result. Text that is already in the note is not added again, and the rest of the note stays as it is.

Use the {{label:Coach.Notebook.Tab.GameNotes}} tab to review notes and spot patterns:
- Search by player names, conclusion, and takeaway text, edit or delete notes, or show a takeaway's position on a small board.
- Click {{label:Common.OpenGame}} to open a copy of the stored moves in a new analysis tab (not your own annotated game). Click {{label:Coach.Notebook.Action.OpenInAnalysis}} on a takeaway to open that copy at its move.
- {{label:Coach.Notebook.Tally.Title}} counts takeaways by category across {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}}, or {{label:Coach.Notebook.Tally.WindowAll}} game notes and draws bars beside the numbers. Once your notes cover games of different time controls, the buttons beside it count only the ones you choose. The choice also applies to the principle ratings and to training reviews.

Open the {{label:Coach.Notebook.Menu.Label}} menu to export or check backups:
- Choose {{label:Coach.Notebook.Menu.Export}} to save one Markdown document with all active entries, an appendix of archived entries, and your game notes. It also contains your profile with your chess background, your training plan and training records, and your notes on puzzles.
- Studio saves a daily backup before your first change each day and keeps the seven newest backups. Before upgrading the notebook format for game notes, Studio also saves a separate backup (`notebook-before-v2.db3`) in the backups folder. The menu shows the date of the latest backup.
- If the notebook file is ever damaged, Studio leaves it untouched and offers two recovery actions: restore the newest valid backup, or choose {{label:Coach.Notebook.Recovery.StartEmpty}}. Both actions keep the damaged file as a separate copy.
