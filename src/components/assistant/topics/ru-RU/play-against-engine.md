---
id: play-against-engine
title: Игра против движка
summary: Настройка партии против локального движка или другого человека, выбор контроля времени и дебютных книг, а также игра с любой позиции.
source: 99ededc7612811bf
---

Чтобы начать партию, откройте [[page:new-tab]] и нажмите {{label:Home.Card.PlayChess.Button}}. Вы также можете начать игру с любой позиции на доске анализа, нажав {{label:Board.Action.PlayFromHere}} на верхней панели доски или щёлкнув правой кнопкой по ходу в нотации.

Перед началом партии:
- Для каждой стороны выберите {{label:Board.Opponent.Human}} (с указанием имени) или {{label:Common.Engine}} (выберите установленный движок из [[page:engines]] и при необходимости настройте его параметры UCI для этой партии).
- Нажмите {{label:Board.Action.ChangeColors}}, чтобы поменять белых и чёрных местами.
- В {{label:Board.Opponent.TimeSettings}} сторона человека выбирает {{label:GoMode.Time}} (с {{label:GoMode.Time}} и {{label:Board.Opponent.Increment}}) или {{label:Board.Opponent.Unlimited}}. Сторона движка выбирает {{label:Board.Opponent.PerMove}}: он думает над каждым ходом фиксированное время (3 секунды, если вы это не измените, или вместо этого глубину или число узлов), либо {{label:Board.Opponent.Clock}}: тогда он играет с часами, как человек. Когда обе стороны играют с часами, {{label:Board.Opponent.SameTimeControl}} держит их время одинаковым: если изменить время одной стороны, изменится и время другой. Пока движок играет в режиме {{label:Board.Opponent.PerMove}}, этой опции нет, потому что такой движок сохраняет своё время.
- Для стороны-движка {{label:Board.Opponent.Strength}} предлагает {{label:Board.Opponent.FullStrength}} или {{label:Board.Opponent.LimitedStrength}}. При {{label:Board.Opponent.LimitedStrength}} ползунок задаёт рейтинг, с которым играет движок, например около 1500 Эло. Это появляется только у движков, поддерживающих ограничение силы, например у Stockfish. Потоки процессора и размер хеша движка находятся в разделе {{label:Board.Opponent.AdvancedSettings}}. У Maia нет полной силы: её ползунок задаёт рейтинг Lichess человека, которому она подражает.
- При желании отметьте {{label:Board.Opponent.EnableOpeningBook}}, выберите {{label:Board.Opponent.OpeningBookFile}} и задайте {{label:Board.Opponent.OpeningBookMaxPlies}}. Книга PGN или EPD даёт партии случайное начало; она не используется, если вы начинаете со своей позиции или своих ходов.
- Используйте {{label:Board.Action.EditPosition}} в меню {{label:Board.Action.More}} на верхней панели доски (или нажмите `E`) перед стартом, если хотите сыграть с произвольной позиции.
- Нажмите {{label:Board.Opponent.StartGame}}, чтобы начать.

Во время партии:
- При игре человека против движка доступны предходы.
- Используйте {{label:Board.Action.TakeBack}} на верхней панели доски, чтобы вернуть свой последний ход.
- Нажмите {{label:Board.Opponent.Resign}} (или {{label:Board.Opponent.Abort}} в матче движков), чтобы завершить партию.
- В любой момент нажмите {{label:Board.Analysis.Analyze}}, чтобы переключить вкладку в режим анализа, или {{label:Board.Analysis.Logs}}, чтобы просмотреть логи движка.
- После завершения партии нажмите {{label:Home.NewGame}}, чтобы настроить новую игру.

Чтобы скопировать партию в формате PGN, выберите {{label:Board.Action.CopyPgn}} в меню {{label:Board.Action.More}} (`Ctrl/Cmd+K`). До или после партии {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V`, когда доска в фокусе) открывает PGN или FEN из буфера обмена в новой вкладке анализа. Во время идущей партии это недоступно.
