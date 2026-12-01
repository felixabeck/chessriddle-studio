---
id: coach-training
title: Coach: your training
summary: Keep your own training plan, study materials, session notes in minutes, and weekly or monthly reviews in Studio—all local and on your own rules.
---

Open [[page:coach]] ({{label:SideBar.Coach}}) and switch to [[page:coach-training]] ({{label:Coach.Section.Training}}) to keep your training plan, materials, session notes, and reviews in one place. Everything here works without an AI connection, nothing is required, and nothing leaves this computer unless you plan with the Coach.

When no plan exists yet, {{label:Coach.Section.Training}} asks how you want to set up your plan:
- {{label:Coach.Training.Setup.PlanWithCoach}}: shown while the personal Coach is turned on. It opens the Coach in the side panel and asks it, in your current conversation, to help you build a training plan. A plan the Coach proposes is stored only when you save it in the plan editor.
- {{label:Coach.Training.Setup.StartFromTemplate}}: enter how many hours per week (1 to 40) you want to train and choose {{label:Coach.Training.Setup.UseTemplate}}. The simple template splits the hours 3:3:2:2 across four areas (playing and analyzing own games, tactics and calculation, openings, and endgames and strategy), with three weekly questions and three monthly questions. It knows nothing about you; change anything before you save.
- {{label:Coach.Training.Setup.HavePlan}}: opens an empty plan editor so you can enter your own structure from scratch.
- {{label:Coach.Training.Setup.NotNow}}: skips setup for now and remembers your choice; you can return to the same question anytime with {{label:Coach.Training.Plan.StartPlan}} under {{label:Coach.Training.Tab.Plan}}.

Without the personal Coach, a line under the choices leads to {{label:Coach.Training.Setup.OpenAiSettings}}, where you can connect a Coach.

The section has four views, plus {{label:Coach.Training.Action.LogSession}} in the header:
- {{label:Coach.Training.Tab.Week}}: shows the current week (starting on the weekday set in your plan, Monday by default), arrows to move to earlier or later weeks, bars for logged minutes beside each area's optional weekly target, minutes logged without an area, the total and session count, and the week's session notes newest first. No rating, result, or streak is shown here.
- {{label:Coach.Training.Tab.Plan}}: shows your goal, free note (where you write your own rules such as rest days—Studio has no weekday schedule), the week's starting day, your training areas with optional weekly targets, and your weekly and monthly review questions. Click {{label:Coach.Notebook.Action.Edit}} to change anything; renaming an area keeps its logged sessions, and removing one leaves those sessions without an area.
- {{label:Coach.Training.Tab.Materials}}: lists books, courses, puzzle sets, or other resources with an optional kind, area, location, and note. Web addresses open in your browser when clicked; shelf notes or other locations stay plain text. Use {{label:Coach.Training.Materials.Finish}} to mark a resource done, turn on {{label:Coach.Training.Materials.ShowFinished}} to see finished items, and {{label:Coach.Training.Materials.Reopen}} to bring one back.
- {{label:Coach.Training.Tab.Reviews}}: shows any offered review and your saved weekly and monthly reviews, newest first.

A material can hold one file. With the personal Coach turned on, {{label:Coach.Training.Materials.File.Attach}} on a material lets you choose a Word document (.docx), a text or Markdown file (.txt, .md), a PDF or a PGN file. Studio reads the file once and keeps its text in parts on this computer; the file itself stays where it is, and Studio keeps only its name, never its location. A PDF needs real text: scanned pages and pictures cannot be read, and diagrams are left out. Nothing is sent when you attach a file. When a question needs it, the personal Coach looks at the file's parts, searches them and reads the ones it needs; only those parts go to your AI provider, with the file's name. {{label:Coach.Training.Materials.File.Replace}} reads another file in its place, and {{label:Coach.Training.Materials.File.Remove}} deletes the kept text. The kept text is not part of the export or the notebook's backups; the export names the file.

Click {{label:Coach.Training.Action.LogSession}} from anywhere in {{label:Coach.Section.Training}} to record a session by hand in minutes—whether it took place in Studio, with a book, or over the board. Choose a date (today by default), minutes, an optional area, an optional unfinished material, and a note, or edit and delete notes later.

Weekly and monthly reviews are offered, never forced:
- When you open [[page:coach]], Studio checks whether the last ended week or last ended calendar month has not yet been reviewed or skipped and either a plan exists or you logged a session in that period. Only the last ended period is ever offered, never a backlog, and nothing is shown outside [[page:coach]].
- Choose {{label:Coach.Training.Review.Skip}} to dismiss an offer without writing a review, or start the review to see three fact blocks side by side with your questions: {{label:Coach.Training.Review.Facts.Training}} (logged minutes vs. targets), {{label:Coach.Training.Review.Facts.OwnGames}} (reviewed game count and mistakes by kind from your local review cache), and {{label:Coach.Training.Review.Facts.GameNotes}} (note count, takeaways by category, and principles kept or broken).
- Monthly reviews also include {{label:Coach.Training.Review.RatingsTitle}}, where you type any rating lines by hand (such as rapid or over-the-board ratings), with labels and up to six earlier values from previous monthly reviews shown beside them. Leave a value blank to omit that line when saving.
- Reviews keep the stored facts as shown when saved; editing a review later updates your answers and ratings without rewriting the stored facts, and {{label:Common.Delete}} asks once before removing a review.

Training lives in the same local database as [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}). Open {{label:Coach.Notebook.Menu.Label}} in the Notebook section to run {{label:Coach.Notebook.Menu.Export}}—which includes your training plan, materials, session notes by month, and reviews—and to rely on the same daily backups and recovery options.
