---
id: coach-notebook
title: Coach: your notebook
summary: Keep your own chess principles, position lessons, and study notes in Studio, with daily backups and Markdown export.
---

Open [[page:coach]] ({{label:SideBar.Coach}}) and switch to [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) to keep your own chess principles, position lessons, and study notes in one place. The notebook starts empty, stays on this computer, and works without an AI connection.

The notebook has three tabs with counts:
- {{label:Coach.Notebook.Tab.Principles}}: rules and habits you want to play by. Put up to five principles in focus so they appear first under {{label:Coach.Notebook.Focus.Heading}}. Studio recommends around three; archiving a principle removes it from focus.
- {{label:Coach.Notebook.Tab.Lessons}}: key positions with an optional move line and notes. Click {{label:Coach.Notebook.Action.OpenInAnalysis}} on a lesson card to open that position and its line in a new analysis tab.
- {{label:Coach.Notebook.Tab.Notes}}: free-form study notes, reflections, and reminders.

Click {{label:Coach.Notebook.Action.New}} to create an entry, or {{label:Coach.Notebook.Action.Edit}} on a card to change it:
- Add an optional group label to organize cards under group headings, with ungrouped entries first. Existing group labels appear as suggestions.
- Write notes in plain text with light markup: paragraphs, `-` and `1.` lists, `**bold**`, `*italic*`, and inline code in backticks.
- Use the search box to filter by title, notes, group, or source.
- Use {{label:Coach.Notebook.Action.Archive}} to hide entries you no longer need active, turn on {{label:Coach.Notebook.ShowArchived}} to see them, and click {{label:Coach.Notebook.Action.Restore}} to bring them back. {{label:Coach.Notebook.Action.Delete}} asks once and deletes permanently.

To save a position from an analysis board, open {{label:Board.Action.More}} in the top bar and choose {{label:Board.Action.SavePositionToNotebook}}. Studio prefills the selected position, board orientation, up to ten following moves, and a source from the game headers without changing the game.

Open the {{label:Coach.Notebook.Menu.Label}} menu to export or check backups:
- Choose {{label:Coach.Notebook.Menu.Export}} to save one Markdown document with all active entries and an appendix of archived entries.
- Studio saves a daily backup before your first change each day and keeps the seven newest backups. The menu shows the date of the latest backup.
- If the notebook file is ever damaged, Studio leaves it untouched and offers two recovery actions: restore the newest valid backup, or choose {{label:Coach.Notebook.Recovery.StartEmpty}}. Both actions keep the damaged file as a separate copy.
