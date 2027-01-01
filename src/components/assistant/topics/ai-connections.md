---
id: ai-connections
title: Coach and AI connections
summary: Connect an AI provider or local model to enable the Coach.
---

AI connections power the Coach, on every page and at the board. Ask it about your chess or about how Studio works. Manage your connections in [[settings-category:coach]] ({{label:Settings.AI}}).

A connection can also read a lesson's position from a picture in [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): only the picture is sent, after a notice that asks once per connection.

To add a connection, choose one of these options in [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: sign in with your ChatGPT account in the browser. It needs a ChatGPT Plus or Pro plan: ChatGPT does not let other apps use a free account.
- {{label:Settings.Coach.SignIn.Grok}}: sign in with Grok using a device code (unofficial).
- {{label:Settings.Coach.Connections.Add}}: enter an OpenAI-compatible base address and optional API key. Presets are available for OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama, and LM Studio. The Coach sends more than 20,000 tokens with every question, before your own words. A local model in Ollama or LM Studio therefore needs a context length of at least 64,000 tokens, which you set in that program. With less, questions fail, or the model never sees part of them.

Keys and sign-in credentials are stored in your computer's system keyring. Once at least one connection is saved, the Coach appears in the {{label:Menu.Help}} menu ({{label:Navigation.AskCoach}}) and in the navigation row ({{label:Navigation.AskCoach}}).

Choose the connection, model, and reasoning effort in [[setting:coach-model]] ({{label:Settings.Coach.Model}}). The Coach answers with that choice. The model button beside {{label:Coach.Send}} shows which model answers and changes the same choice; {{label:Coach.NewConversation}} sits beside it.

Use {{label:Settings.Coach.Connection.Check}} on a connection to verify it and list its available models, or {{label:Settings.Coach.Connection.Remove}} to remove it.

To use the Coach on the analysis board:
- Open the {{label:Board.Tabs.Coach}} tab (or press the {{label:Settings.Keybinds.Actions.COACH_TAB}} shortcut).
- The Coach requires a local chess engine to verify its analysis lines. Choose which engine it uses in [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), or install an engine on [[page:engines]] ({{label:SideBar.Engines}}).
- Ask about the position on the board, the whole game or your training. The Coach checks the position with the engine only when your question needs it.
- Move lines in Coach answers can be hovered or clicked to preview on a mini board without changing the game. Click {{label:Coach.InsertLine}} beside a line to insert it as a variation.

What the Coach knows and does:
- The Coach knows your training plan and materials, your notebook, your training log and reviews, and your reviewed games, and talks with you about your training, games, and progress. For your rating it uses the newest rated game of each site and time control among the reviewed games it reads, each with the date of that game, so an old rating shows as old. Of each training material it knows the title, kind, area, note, source, series, status and the time you logged with it, never its location, and it cannot open the material itself. When you attach a file to a material, the Coach can look through it and read the parts a question needs.
- The first question you send with an AI connection opens the Coach notice; click {{label:PersonalCoach.Notice.Accept}} to send the question (nothing is sent before). The notice lists what is sent to that connection's provider; the same list is at the end of this page. You can also open the notice beforehand with {{label:PersonalCoach.ShowNotice}} on the introduction card at [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}), or when an import dialog or a started action offers it for a connection that has not accepted it yet. To stop the Coach for a connection, remove the connection under [[settings-category:coach]] ({{label:Settings.AI}}). When a new notice text changes what is sent, the Coach asks once more before your next question; the introduction card and the Coach panel say so.
- Click {{label:Navigation.AskCoach}} in the header to open the side panel with the Coach beside any non-analysis page, or open [[page:coach]] ({{label:SideBar.Coach}}). On an analysis board, {{label:Navigation.AskCoach}} opens the board's {{label:Board.Tabs.Coach}} panel. There it is the same Coach with the same conversation: it also sees the game, checks lines with the engine, and you can insert its lines as variations. To check lines it needs an engine. When the Coach names a move of the game, click it to put the board on that move. With {{label:Board.SecondWindow.Move}} at the top of the side panel, the Coach moves to a second window and stays there while you change boards and pages. You can mark and copy any question or answer. The conversation belongs to the window, not to the game. Studio keeps it on this computer, so it is open again after a restart. {{label:Coach.Conversations}} beside {{label:Coach.NewConversation}} lists your earlier conversations by day to open, rename or delete, with a search once there are more than a few; an earlier conversation you open reads the game that is open now.
- The first time you open the side panel, while the Coach has no notes about you yet, a card offers to let the Coach get to know you: {{label:PersonalCoach.Setup.Start}} begins a few short questions about your goal, your time and how you train, any of which you can skip, and the Coach can then suggest a training plan. {{label:PersonalCoach.Setup.NotNow}} puts the card away, and {{label:PersonalCoach.Setup.Button}} starts the questions later.
- In [[page:coach]] → {{label:Coach.Section.MyGames}}, {{label:Coach.Insights.AskCoach}} asks the Coach what repeats in the games the section shows, with its window and filters; the Coach then reads one line per game, up to 100. On the newest weekly and the newest monthly review in [[page:coach-training]], {{label:Coach.Training.Review.Discuss}} talks that review through. Both appear while an AI connection exists.
- Ask the Coach about games you played, such as your last games, a game against someone, or a game in an opening or from a certain time: it looks them up among your reviewed games and reads the ones the question needs, with your comments, the review and your game note. While it works, it shows when it looks through your games and which game it reads. Only reviewed games can be found: games that are long enough, not too long and inside the review window. When the Coach names one of your games in an answer, a button beside it opens the game with its review.
- When one of your games has no review yet, the Coach can tell you why, and you can ask it to have the game reviewed: up to 20 games at a time, also games older than 12 months and with automatic review off. Your engine reviews them in the background on this computer, before any other game. Ask the Coach again later to go through the result. Only games you played yourself can be reviewed this way.
- The Coach keeps its memory of you in [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): your profile and {{label:Coach.Profile.CoachNotesTitle}}, which it keeps up to date on its own and reads with every question. Your chess background is there too; the Coach reads it when a question needs it. When you ask it, or after you discussed it, the Coach also changes your own notebook entries, marked "{{label:Coach.Notebook.Badge.ChangedByCoach}}", and it creates training materials from text you send it. Click {{label:Coach.Notebook.Changes.Action.Undo}} under an answer or under {{label:Coach.Profile.CoachNotesTitle}} to undo a change. It also writes game notes on its own while {{label:Coach.WriteAccess.GameNotes}} is on under {{label:Coach.WriteAccess.Title}} in [[page:coach]] → {{label:Coach.Section.MyGames}}: it adds to a note you wrote and replaces your own text only after you agree. When one answer made several changes, {{label:Coach.Notebook.Changes.Action.UndoAll}} undoes them together.
- What you can do by hand, the Coach does when you ask, and your request is enough: principles in focus, archived entries, kinds of mistake, deleting notebook entries, opening a game, a page or a trainer, starting a practice session, and changing the settings of Studio that the list at the end of this page names. Three switches under {{label:Coach.WriteAccess.Title}} limit what else it writes; all are on at first. While {{label:Coach.WriteAccess.GameComments}} is on, the Coach writes comments, variations and move symbols into your stored games and repertoires when you ask, changes the details of your games, and adds games, lines, chapters and repertoire files. It deletes game notes only while {{label:Coach.WriteAccess.GameNotes}} is on, and changes or deletes training materials only while {{label:Coach.WriteAccess.Training}} is on. You can undo its changes, except a new repertoire file, settings and which games count as yours, which you change back yourself. It never deletes files or databases, changes the moves you played, spends money, or changes its own connections and switches. Apart from what goes to your AI connection's provider, it sends data out of Studio in one case only: when you ask it to check your repertoire, Studio sends positions from it to ChessDB, and nothing is sent before you accept a notice. It reads your practice sessions from repertoire Practice, ChessRiddle Training, the offline puzzles, the endgame trainer and the coordinates trainer. When you tell it that games under another name or in another database are yours, it adds the name or switches the source on under {{label:Coach.YourGames.Title}} in [[page:coach]]; you change that back there yourself. Ask it what your ChessBase opening books give in a position: it reads the books you added to the opening explorer ({{label:Board.Database.OpeningBooks}}) and no others.
- While write access for {{label:Coach.WriteAccess.Training}} is on under {{label:Coach.WriteAccess.Title}}, as it is at first, the Coach saves training plans itself. When it is off, it only proposes them for you to open with {{label:PersonalCoach.Proposal.Review}} in [[page:coach-training]] ({{label:Coach.Section.Training}}) and save yourself.
- Click the speaker ({{label:CoachVoice.Read}}) under an answer to hear it. The first time, Studio offers the speech program and a voice for the answer's language to download; not every language has a voice yet. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) sets when answers are read by themselves, and [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) how fast. The voice runs on this computer.
- Click the microphone ({{label:CoachVoice.Input.Start}}) beside the question field to speak your question, and click it again or press Enter to stop. A recording lasts at most 2 minutes. Studio writes down what you said on this computer and puts it into the field, where you can change it; it is sent only when you send it. The recording is not kept.

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
