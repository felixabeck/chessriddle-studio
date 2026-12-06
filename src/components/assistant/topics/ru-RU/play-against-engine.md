---
id: play-against-engine
title: Игра против движка
summary: Настройка партии против локального движка или другого человека, выбор контроля времени и дебютных книг, а также игра с любой позиции.
source: d1a33227c979f2cf
---

Чтобы начать партию, откройте [[page:new-tab]] и нажмите {{label:Home.Card.PlayChess.Button}}. Вы также можете начать игру с любой позиции на доске анализа, нажав {{label:Board.Action.PlayFromHere}} на верхней панели доски или щёлкнув правой кнопкой по ходу в нотации.

Перед началом партии:
- Для каждой стороны выберите {{label:Board.Opponent.Human}} (с указанием имени) или {{label:Common.Engine}} (выберите установленный движок из [[page:engines]] и при необходимости настройте его параметры UCI для этой партии).
- Нажмите {{label:Board.Action.ChangeColors}}, чтобы поменять белых и чёрных местами.
- В {{label:Board.Opponent.TimeSettings}} сторона человека выбирает {{label:GoMode.Time}} (с {{label:GoMode.Time}} и {{label:Board.Opponent.Increment}}) или {{label:Board.Opponent.Unlimited}}. Сторона движка выбирает {{label:Board.Opponent.PerMove}}: он думает над каждым ходом фиксированное время (3 секунды, если вы это не измените, или вместо этого глубину или число узлов), либо {{label:Board.Opponent.Clock}}: тогда он играет с часами, как человек. {{label:Board.Opponent.SameTimeControl}} даёт обеим сторонам одинаковые часы; движок с {{label:Board.Opponent.PerMove}} сохраняет своё время.
- При желании отметьте {{label:Board.Opponent.EnableOpeningBook}}, выберите {{label:Board.Opponent.OpeningBookFile}} и задайте {{label:Board.Opponent.OpeningBookMaxPlies}}.
- Используйте {{label:Board.Action.EditPosition}} в меню {{label:Board.Action.More}} на верхней панели доски (или нажмите `E`) перед стартом, если хотите сыграть с произвольной позиции.
- Нажмите {{label:Board.Opponent.StartGame}}, чтобы начать.

Во время партии:
- При игре человека против движка доступны предходы.
- Используйте {{label:Board.Action.TakeBack}} на верхней панели доски, чтобы вернуть свой последний ход.
- Нажмите {{label:Board.Opponent.Resign}} (или {{label:Board.Opponent.Abort}} в матче движков), чтобы завершить партию.
- В любой момент нажмите {{label:Board.Analysis.Analyze}}, чтобы переключить вкладку в режим анализа, или {{label:Board.Analysis.Logs}}, чтобы просмотреть логи движка.
- После завершения партии нажмите {{label:Home.NewGame}}, чтобы настроить новую игру.

Чтобы скопировать партию в формате PGN, выберите {{label:Board.Action.CopyPgn}} в меню {{label:Board.Action.More}} (`Ctrl/Cmd+K`). До или после партии {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V`, когда доска в фокусе) открывает PGN или FEN из буфера обмена в новой вкладке анализа. Во время идущей партии это недоступно.
