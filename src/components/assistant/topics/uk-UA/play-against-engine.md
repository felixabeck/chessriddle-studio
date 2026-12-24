---
id: play-against-engine
title: Гра проти рушія
summary: Налаштування партії проти локального рушія чи іншої людини, вибір контролю часу та дебютних книг і гра з будь-якої позиції.
source: 99ededc7612811bf
---

Щоб розпочати партію, відкрийте [[page:new-tab]] та натисніть {{label:Home.Card.PlayChess.Button}}. Ви також можете зіграти з будь-якої позиції на дошці аналізу, натиснувши {{label:Board.Action.PlayFromHere}} на верхній панелі дошки або клацнувши правою кнопкою по ходу в нотації.

Перед початком гри:
- Для кожної сторони виберіть {{label:Board.Opponent.Human}} (з іменем) або {{label:Common.Engine}} (виберіть установлений рушій зі сторінки [[page:engines]] та налаштуйте його параметри UCI для цієї партії).
- Натисніть {{label:Board.Action.ChangeColors}}, щоб поміняти білих і чорних місцями.
- У {{label:Board.Opponent.TimeSettings}} сторона людини вибирає {{label:GoMode.Time}} (з {{label:GoMode.Time}} і {{label:Board.Opponent.Increment}}) або {{label:Board.Opponent.Unlimited}}. Сторона рушія вибирає {{label:Board.Opponent.PerMove}}: він думає над кожним ходом фіксований час (3 секунди, якщо ви це не зміните, або замість цього глибину чи кількість вузлів), або {{label:Board.Opponent.Clock}}: тоді він грає з годинником, як людина. Коли обидві сторони грають з годинником, {{label:Board.Opponent.SameTimeControl}} тримає їхній час однаковим: якщо змінити час однієї сторони, зміниться й час іншої. Поки рушій грає в режимі {{label:Board.Opponent.PerMove}}, цієї опції немає, бо такий рушій зберігає свій час.
- Для сторони-рушія {{label:Board.Opponent.Strength}} пропонує {{label:Board.Opponent.FullStrength}} або {{label:Board.Opponent.LimitedStrength}}. За {{label:Board.Opponent.LimitedStrength}} повзунок задає рейтинг, з яким грає рушій, наприклад близько 1500 Ело. Це з'являється лише в рушіїв, що підтримують обмеження сили, як-от Stockfish. Потоки процесора й розмір хешу рушія містяться в розділі {{label:Board.Opponent.AdvancedSettings}}. Maia не має повної сили: її повзунок задає рейтинг Lichess людини, яку вона наслідує.
- За потреби позначте {{label:Board.Opponent.EnableOpeningBook}}, виберіть {{label:Board.Opponent.OpeningBookFile}} і задайте {{label:Board.Opponent.OpeningBookMaxPlies}}. Книга PGN або EPD дає партії випадковий початок; вона не використовується, якщо ви починаєте з власної позиції або власних ходів.
- Використовуйте {{label:Board.Action.EditPosition}} у меню {{label:Board.Action.More}} верхньої панелі дошки (або натисніть `E`) перед початком, якщо хочете зіграти з довільної позиції.
- Натисніть {{label:Board.Opponent.StartGame}}, щоб почати.

Під час партії:
- Під час гри людини проти рушія увімкнено попередні ходи (премуви).
- Скористайтеся {{label:Board.Action.TakeBack}} на верхній панелі дошки, щоб повернути свій останній хід.
- Натисніть {{label:Board.Opponent.Resign}} (або {{label:Board.Opponent.Abort}} у матчі рушій проти рушія), щоб завершити гру.
- У будь-який момент натисніть {{label:Board.Analysis.Analyze}}, щоб перемкнути вкладку в режим аналізу, або {{label:Board.Analysis.Logs}}, щоб переглянути журнали рушія.
- Після завершення гри натисніть {{label:Home.NewGame}}, щоб налаштувати нову партію.

Щоб скопіювати партію у форматі PGN, виберіть {{label:Board.Action.CopyPgn}} у меню {{label:Board.Action.More}} (`Ctrl/Cmd+K`). До або після партії {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V`, коли дошка у фокусі) відкриває PGN або FEN з буфера обміну в новій вкладці аналізу. Під час гри це недоступно.
