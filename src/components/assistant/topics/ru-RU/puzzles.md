---
id: puzzles
title: Головоломки и тактическая тренировка
summary: Решение тактических задач с помощью онлайн-тренировки ChessRiddle или локальных баз головоломок.
source: 25b687a377ecd247
---

Чтобы начать решать задачи, откройте [[page:new-tab]] и нажмите {{label:Home.Card.Puzzle.Title}}.

Когда доступна тренировка ChessRiddle, вы можете переключаться между {{label:Puzzle.Source.ChessRiddle}} и {{label:Puzzle.Source.Offline}} с помощью переключателя источника в верхней части панели задач (или нажать {{label:Puzzle.Source.UseOffline}}, чтобы сразу перейти к локальным задачам).

**{{label:Puzzle.Source.ChessRiddle}}** требует подключённого аккаунта ChessRiddle (подключить его можно прямо из панели задач или на странице [[page:accounts]]):
- Выберите в меню режима {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} или {{label:Training.Mistakes}}. Позиционная задача решается ровно одним ходом.
- В режиме {{label:Training.Mixed}} сначала определите, тактическая задача или позиционная. Неверный ответ делает попытку неверной. {{label:Training.Settings.PositionalPercentage}} в настройках задаёт, сколько смешанных задач будут позиционными.
- Введите ходы за обе стороны на доске, а затем отправьте своё решение.
- Нажмите {{label:Training.Settings.Title}}, чтобы выбрать {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} и {{label:Training.Settings.TimerMode}}.
- Нажмите {{label:Training.Shortcuts.Title}} (или клавишу `?`), чтобы посмотреть горячие клавиши тренировки.

**{{label:Puzzle.Source.Offline}}** использует локальные базы задач, хранящиеся в [[setting:puzzles-directory]]:
- Откройте выпадающий список баз и выберите {{label:Common.AddNew}}, чтобы загрузить базу задач из каталога, или нажмите {{label:Puzzle.ChooseLocalFolder}}, чтобы указать локальную папку.
- Нажмите {{label:SideBar.Settings}} (значок шестерёнки), чтобы задать {{label:Puzzle.RatingRange}}, отфильтровать по {{label:Puzzle.Theme}} и переключить параметры {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} и {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} или {{label:Training.Reply.Slow}}) определяет, сколько Studio ждёт после вашего хода, прежде чем сыграть ответ соперника. Это та же настройка, что и во вкладке эндшпилей.
- Удалить выбранную базу задач можно кнопкой {{label:Puzzle.DeleteDatabase}}.
