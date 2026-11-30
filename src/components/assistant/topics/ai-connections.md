---
id: ai-connections
title: Coach and AI connections
summary: Connect an AI provider or local model to enable the Coach on the analysis board and the Assistant.
---

AI connections power both the Coach (on the analysis board) and the Assistant. Manage your connections in [[settings-category:coach]] ({{label:Settings.AI}}).

A connection can also read a lesson's position from a picture in [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): only the picture is sent, after a notice that asks once per connection.

To add a connection, choose one of these options in [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: sign in with your ChatGPT account in the browser.
- {{label:Settings.Coach.SignIn.Grok}}: sign in with Grok using a device code (unofficial).
- {{label:Settings.Coach.Connections.Add}}: enter an OpenAI-compatible base address and optional API key. Presets are available for OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama, and LM Studio.

Keys and sign-in credentials are stored in your computer's system keyring. Once at least one connection is saved, the Assistant appears in the {{label:Menu.Help}} menu ({{label:Menu.Help.Assistant}}) and in the navigation row ({{label:Navigation.Assistant}}).

Choose the connection, model, and reasoning effort in [[setting:coach-model]] ({{label:Settings.Coach.Model}}). The Coach and the Assistant both answer with that one choice. The model button beside {{label:Coach.Send}} in either panel shows which model answers and changes the same choice; {{label:Coach.NewConversation}} sits beside it.

Use {{label:Settings.Coach.Connection.Check}} on a connection to verify it and list its available models, or {{label:Settings.Coach.Connection.Remove}} to remove it.

To use the Coach on the analysis board:
- Open the {{label:Board.Tabs.Coach}} tab (or press the {{label:Settings.Keybinds.Actions.COACH_TAB}} shortcut).
- The Coach requires a local chess engine to verify its analysis lines. Choose which engine it uses in [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), or install an engine on [[page:engines]] ({{label:SideBar.Engines}}).
- Ask questions about the current position. Before the first message to a connection, Studio shows a notice listing what is sent (the position, current game PGN, engine analysis, reference database move statistics if selected, and matching repertoire lines).
- Move lines in Coach answers can be hovered or clicked to preview on a mini board without changing the game. Click {{label:Coach.InsertLine}} beside a line to insert it as a variation.

To use your personal Coach:
- Your personal Coach knows your training plan and materials, your notebook, your training log and reviews, and your reviewed games, and talks with you about your training, games, and progress. For your rating it uses the newest rated game of each site and time control among the reviewed games it reads, each with the date of that game, so an old rating shows as old. Of each training material it knows the title, kind, area, note, whether you finished it and the time you logged with it, never its location, and it cannot open the material itself.
- Turn it on per AI connection with {{label:PersonalCoach.TurnOn}} on the introduction card at [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) or in the side panel's {{label:PersonalCoach.Title}} mode. Turn it off per connection under [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Before turning it on, Studio shows a notice listing what each question sends to that connection's provider: your question and the current conversation; the Coach's notes; your training plan; your principles in focus; your training log and reviews, with the material of each session; your training materials with their notes, whether each is finished and the time logged with it; notebook entries and game notes the Coach looks up; a summary of your reviewed games with dates, results, opponents' names, both players' ratings and whether a game was played on Lichess, on Chess.com or elsewhere, with your newest rating for each site and time control; and what the open page shows. Studio tells the Coach what the open page shows on every question. When you ask from an analysis board, the question also sends the position, the game with your comments, what your repertoire files play from that position, the review of the game and your game note for it, and what the engine and your reference database on this computer say about the position. When you ask about games you played, the Coach looks them up among your reviewed games, and the question then also sends those games: their moves, your comments in them, their review and your game note for them. When you import notes into your notebook, their text is sent to that provider part by part once you start the reading.
- Once turned on, click {{label:Navigation.AskCoach}} in the header to open the side panel in {{label:PersonalCoach.Title}} mode beside any non-analysis page (a switch at the top swaps between {{label:PersonalCoach.Title}} and {{label:Assistant.Title}}), or open [[page:coach]] ({{label:SideBar.Coach}}). On an analysis board, {{label:Navigation.AskCoach}} opens the board's {{label:Board.Tabs.Coach}} panel, which answers about the position. There it is the same Coach with the same conversation: it also sees the game, checks lines with the engine, and you can insert its lines as variations. At the board it needs an engine. The conversation belongs to the window, not to the game, and is gone after a restart; a conversation the board's {{label:Board.Tabs.Coach}} panel kept with a tab before comes back when you turn the personal Coach off.
- In [[page:coach]] → {{label:Coach.Section.MyGames}}, {{label:Coach.Insights.AskCoach}} asks the Coach what repeats in the games the section shows, with its window and filters; the Coach then reads one line per game, up to 100. On the newest weekly and the newest monthly review in [[page:coach-training]], {{label:Coach.Training.Review.Discuss}} talks that review through. Both appear only with the personal Coach on.
- Ask the Coach about games you played, such as your last games, a game against someone, or a game in an opening or from a certain time: it looks them up among your reviewed games and reads the ones the question needs, with your comments, the review and your game note. While it works, it shows when it looks through your games and which game it reads. Only reviewed games can be found: games that are long enough, not too long and inside the review window.
- The Coach keeps notes in [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) under {{label:Coach.Notebook.Tab.CoachNotes}}, marked "{{label:Coach.Notebook.Badge.WrittenByCoach}}". Click {{label:Coach.Notebook.Changes.Action.Undo}} under an answer or in {{label:Coach.Notebook.Tab.CoachNotes}} to undo a change.
- It only proposes training plans for you to open with {{label:PersonalCoach.Proposal.Review}} in [[page:coach-training]] ({{label:Coach.Section.Training}}) and save yourself. Your conversation is not kept after the window closes.
