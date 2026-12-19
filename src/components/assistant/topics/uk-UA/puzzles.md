---
id: puzzles
title: Задачі та тактичне тренування
summary: Розв’язуйте тактичні задачі за допомогою онлайн-тренування ChessRiddle або офлайн-баз задач.
source: 28c758e742e78786
---

Щоб почати розв’язувати задачі, відкрийте [[page:new-tab]] та натисніть {{label:Home.Card.Puzzle.Title}}.

Коли доступне тренування ChessRiddle, ви можете перемикатися між {{label:Puzzle.Source.ChessRiddle}} і {{label:Puzzle.Source.Offline}} за допомогою перемикача джерела у верхній частині панелі задач (або натиснути {{label:Puzzle.Source.UseOffline}}, щоб одразу перейти до локальних задач). У перемикачі також є {{label:Puzzle.Source.Lessons}}, і його видно, навіть коли тренування ChessRiddle недоступне.

**{{label:Puzzle.Source.ChessRiddle}}** вимагає підключеного облікового запису ChessRiddle (підключити його можна безпосередньо з панелі задач або на сторінці [[page:accounts]]):
- Виберіть у меню режиму {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} або {{label:Training.Mistakes}}. Позиційна задача розв'язується рівно одним ходом.
- У режимі {{label:Training.Mixed}} спочатку визначте, тактична задача чи позиційна. Неправильна відповідь робить спробу неправильною. {{label:Training.Settings.PositionalPercentage}} у налаштуваннях визначає, скільки змішаних задач будуть позиційними.
- Три режими вчать бачити дошку подумки. Усе потрібне — у панелі під колонкою тренування; після надсилання там з’являється рушій.
  - {{label:Training.PreMoves}}: панель перелічує останні зроблені ходи, але дошка ще показує позицію до них. Розв’яжіть позицію, до якої вони ведуть.
  - {{label:Training.Pieceless}}: дошка порожня, а панель перелічує фігури. {{label:Training.ShowPieces}} показує їх.
  - {{label:Training.OpeningBlunder}}: один хід у списку {{label:Training.OpeningMoves}} був помилкою суперника. Виберіть його, потім введіть спростування. З {{label:Training.ShowOpeningMoves}} дошка йде за списком.
  - {{label:Training.Voice.TurnOn}} у заголовку панелі: голос читає ходи або фігури вголос. `Пробіл` запускає його та ставить на паузу. Поки ви не ввели хід, стрілки рухаються списком. Голос говорить англійською.
  - Якщо показати фігури чи ходи або взяти підказку, спроба не впливає на рейтинг.
- У режимі {{label:Training.Evaluation.Mode}} ходи не вводяться. Припустіть оцінку рушія від -5 до +5 за допомогою шкали біля дошки або числа на панелі. Плюс кращий для білих. Ваша оцінка може відрізнятися на 40 % від справжньої і завжди на 0,7 пішака. {{label:Training.Settings.ShowMoves}} тут не впливає на рейтинг.
- У режимі «{{label:Training.Conversion.Mode}}» ваша позиція явно краща, у режимі «{{label:Training.Resistance.Mode}}» — гірша. Знайдіть найсильніший хід. В обох потрібен рівно один хід, який може бути гіршим за найкращий не більше ніж на 1 пішака, і обидва враховуються в позиційному рейтингу.
- Після позиційної задачі та в режимах «{{label:Training.Evaluation.Mode}}», «{{label:Training.Conversion.Mode}}» і «{{label:Training.Resistance.Mode}}» {{label:Training.Explanation.Title}} словами розповідає, чому рішення правильне, якщо на chessriddle.com є такий текст. Натисніть на хід поруч, щоб побачити його на дошці.
- Введіть ходи за обидві сторони на дошці, а потім надішліть своє рішення.
- З підключенням ШІ {{label:Training.CoachFeedback}} дає тренеру змогу переглянути задачі вашої поточної серії. Він бачить кожен надісланий варіант і чому задачу не розв'язано. Після кожної задачі можна написати для нього коротку нотатку: {{label:Training.Note.Title}} після неправильної, {{label:Training.Note.Add}} після розв'язаної, або натисніть `N`. Збереження нотатки не запускає тренера. Коли забажаєте, попросіть його розібрати ваші тренування за тиждень чи будь-який інший період: він отримає ваші результати поруч із попереднім періодом, усі ваші нотатки й нерозв'язані задачі. Якщо під'єднано обліковий запис ChessRiddle, сюди входять і задачі, які ви розв'язували на chessriddle.com, у застосунку або в Studio на іншому комп'ютері. Коли тренер називає одну з ваших задач, натисніть на її номер, щоб відкрити її на дошці аналізу.
- Натисніть {{label:Training.Settings.Title}}, щоб вибрати {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} та {{label:Training.Settings.TimerMode}}.
- Натисніть {{label:Training.Shortcuts.Title}} (або `?`), щоб переглянути клавіатурні скорочення тренування.

**{{label:Puzzle.Source.Offline}}** використовує локальні бази задач, що зберігаються в [[setting:puzzles-directory]]:
- Відкрийте випадний список баз даних і виберіть {{label:Common.AddNew}}, щоб завантажити базу задач із каталогу, або натисніть {{label:Puzzle.ChooseLocalFolder}}, щоб вибрати локальну теку.
- Натисніть {{label:SideBar.Settings}} (значок шестірні), щоб задати {{label:Puzzle.RatingRange}}, відфільтрувати за {{label:Puzzle.Theme}} і перемкнути {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} та {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} або {{label:Training.Reply.Slow}}) визначає, скільки Studio чекає після вашого ходу, перш ніж зіграти відповідь суперника. Це те саме налаштування, що й у вкладці ендшпілів.
- Видалити вибрану базу задач можна за допомогою {{label:Puzzle.DeleteDatabase}}.

**{{label:Puzzle.Source.Lessons}}** тренує уроки з вашого блокнота, що мають позицію, як картки:
- Дошка показує лише позицію й чергу ходу; назва уроку прихована, доки ви його не відкриєте.
- Обміркуйте позицію, потім зробіть один хід. Після цього дошку заблоковано, доки ви не натиснете {{label:LessonTraining.Reveal}}. Урок без послідовності ходів одразу переходить до {{label:LessonTraining.Reveal}}.
- Після відкриття ви бачите назву, свою нотатку й збережену послідовність ходів із вашим ходом як варіантом, а також чи збігся ваш хід із ходом уроку. Дошка знову вільна, і рушій запускається.
- Оцініть себе кнопками {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} або {{label:Board.Practice.Easy}} чи натисніть 1–4. Уроки, які ви знаєте, повертаються рідше; урок з оцінкою {{label:Board.Practice.Again}} повернеться пізніше в тій самій сесії.
- Угорі виберіть {{label:LessonTraining.AllGroups}} або одну групу уроків.
