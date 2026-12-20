---
id: puzzles
title: Головоломки и тактическая тренировка
summary: Решение тактических задач с помощью онлайн-тренировки ChessRiddle или локальных баз головоломок.
source: a5b1d8376f9aa35e
---

Чтобы начать решать задачи, откройте [[page:new-tab]] и нажмите {{label:Home.Card.Puzzle.Title}}.

Когда доступна тренировка ChessRiddle, вы можете переключаться между {{label:Puzzle.Source.ChessRiddle}} и {{label:Puzzle.Source.Offline}} с помощью переключателя источника в верхней части панели задач (или нажать {{label:Puzzle.Source.UseOffline}}, чтобы сразу перейти к локальным задачам). В переключателе также есть {{label:Puzzle.Source.Lessons}}, и он виден, даже когда тренировка ChessRiddle недоступна.

**{{label:Puzzle.Source.ChessRiddle}}** требует подключённого аккаунта ChessRiddle (подключить его можно прямо из панели задач или на странице [[page:accounts]]):
- Выберите в меню режима {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} или {{label:Training.Mistakes}}. Позиционная задача решается ровно одним ходом.
- В режиме {{label:Training.Mixed}} сначала определите, тактическая задача или позиционная. Неверный ответ делает попытку неверной. {{label:Training.Settings.PositionalPercentage}} в настройках задаёт, сколько смешанных задач будут позиционными.
- Три режима учат видеть доску в уме. Всё нужное — в панели под колонкой тренировки; после отправки там появляется движок.
  - {{label:Training.PreMoves}}: панель перечисляет последние сделанные ходы, но доска ещё показывает позицию до них. Решите позицию, к которой они ведут.
  - {{label:Training.Pieceless}}: доска пуста, а панель перечисляет фигуры. {{label:Training.ShowPieces}} выводит их на доску.
  - {{label:Training.OpeningBlunder}}: один ход в списке {{label:Training.OpeningMoves}} был ошибкой соперника. Выберите его, затем введите опровержение. С {{label:Training.ShowOpeningMoves}} доска следует за списком.
  - {{label:Training.Voice.TurnOn}} в заголовке панели: голос читает ходы или фигуры вслух. `Пробел` запускает его и ставит на паузу. Пока вы не ввели ход, стрелки перемещаются по списку.
  - Если показать фигуры или ходы либо взять подсказку, попытка не влияет на рейтинг.
- В режиме {{label:Training.Evaluation.Mode}} ходы не вводятся. Предположите оценку движка от -5 до +5 с помощью шкалы рядом с доской или числа на панели. Плюс лучше для белых. Ваша оценка может отличаться на 40 % от настоящей и всегда на 0,7 пешки. {{label:Training.Settings.ShowMoves}} здесь не влияет на рейтинг.
- В режиме «{{label:Training.Conversion.Mode}}» ваша позиция явно лучше, в режиме «{{label:Training.Resistance.Mode}}» — хуже. Найдите сильнейший ход. В обоих нужен ровно один ход, который может быть хуже лучшего не более чем на 1 пешку, и оба учитываются в позиционном рейтинге.
- После позиционной задачи и в режимах «{{label:Training.Evaluation.Mode}}», «{{label:Training.Conversion.Mode}}» и «{{label:Training.Resistance.Mode}}» {{label:Training.Explanation.Title}} словами рассказывает, почему решение верно, если на chessriddle.com есть такой текст. Нажмите на ход рядом, чтобы увидеть его на доске.
- Введите ходы за обе стороны на доске, а затем отправьте своё решение.
- При подключении ИИ {{label:Training.CoachFeedback}} позволяет тренеру посмотреть задачи вашей текущей серии. Он видит каждый отправленный вариант и почему задача не решена. После каждой задачи можно написать для него короткую заметку: {{label:Training.Note.Title}} после неверной, {{label:Training.Note.Add}} после решённой, или нажмите `N`. Сохранение заметки не запускает тренера. Когда захотите, попросите его разобрать ваши тренировки за неделю или любой другой период: он получит ваши результаты рядом с предыдущим периодом, все ваши заметки и нерешённые задачи. Если подключён аккаунт ChessRiddle, сюда входят и задачи, которые вы решали на chessriddle.com, в приложении или в Studio на другом компьютере. Рейтинговые дуэли тоже учитываются, завершённые арены показаны отдельно, а Riddle Streak и дуэли без рейтинга не входят. Когда тренер называет одну из ваших задач, нажмите на её номер, чтобы открыть её на доске анализа.
- Нажмите {{label:Training.Settings.Title}}, чтобы выбрать {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} и {{label:Training.Settings.TimerMode}}.
- Нажмите {{label:Training.Shortcuts.Title}} (или клавишу `?`), чтобы посмотреть горячие клавиши тренировки.

**{{label:Puzzle.Source.Offline}}** использует локальные базы задач, хранящиеся в [[setting:puzzles-directory]]:
- Откройте выпадающий список баз и выберите {{label:Common.AddNew}}, чтобы загрузить базу задач из каталога, или нажмите {{label:Puzzle.ChooseLocalFolder}}, чтобы указать локальную папку.
- Нажмите {{label:SideBar.Settings}} (значок шестерёнки), чтобы задать {{label:Puzzle.RatingRange}}, отфильтровать по {{label:Puzzle.Theme}} и переключить параметры {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} и {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} или {{label:Training.Reply.Slow}}) определяет, сколько Studio ждёт после вашего хода, прежде чем сыграть ответ соперника. Это та же настройка, что и во вкладке эндшпилей.
- Удалить выбранную базу задач можно кнопкой {{label:Puzzle.DeleteDatabase}}.

**{{label:Puzzle.Source.Lessons}}** тренирует уроки из вашего блокнота, у которых есть позиция, как карточки:
- Доска показывает только позицию и очередь хода; название урока скрыто, пока вы его не откроете.
- Обдумайте позицию, затем сделайте один ход. После этого доска заблокирована, пока вы не нажмёте {{label:LessonTraining.Reveal}}. Урок без последовательности ходов сразу переходит к {{label:LessonTraining.Reveal}}.
- После открытия вы видите название, свою заметку и сохранённую последовательность ходов с вашим ходом как вариантом, а также совпал ли ваш ход с ходом урока. Доска снова свободна, и движок запускается.
- Оцените себя кнопками {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} или {{label:Board.Practice.Easy}} либо нажмите 1–4. Уроки, которые вы знаете, возвращаются реже; урок с оценкой {{label:Board.Practice.Again}} вернётся позже в той же сессии.
- Вверху выберите {{label:LessonTraining.AllGroups}} или одну группу уроков.
