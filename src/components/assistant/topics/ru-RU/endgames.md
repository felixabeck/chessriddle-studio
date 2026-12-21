---
id: endgames
title: Тренировка эндшпиля
summary: Играйте теоретические эндшпили против Studio, который проверяет каждый ход по таблицам эндшпиля.
source: 5dccc0c9b8c936f4
---

Чтобы тренировать эндшпили, откройте [[page:new-tab]] и нажмите {{label:Home.Card.Endgames.Title}}. Studio содержит эндшпильные таблицы для всех окончаний, кроме одного, поэтому вкладка работает без интернета; таблицы для окончания «{{label:Endgames.Family.RookPawnRook}}» загружаются один раз.

Выберите, что тренировать, на панели справа:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} или {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: как {{label:Endgames.Attacker}} вы получаете выигранную позицию и должны её выиграть; как {{label:Endgames.Defender}} вы получаете ничейную позицию без пешки или фигуры и должны удержать ничью. В окончаниях «{{label:Endgames.Family.BishopKnightMate}}» и «{{label:Endgames.Family.QueenRook}}» роли защищающегося нет.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} или {{label:Endgames.Level.Any}}. В более сложных позициях чаще результат сохраняет только один ход, и больше ходов его упускают. Пешка, которая просто бежит в ферзи, бывает только на самом лёгком уровне.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} или {{label:Endgames.Random}}. Это определяет только, за какую сторону вы играете.
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} или {{label:Training.Reply.Slow}}. Определяет, сколько Studio ждёт после вашего хода, прежде чем ответить.

Если изменить выбор до первого хода или после окончания позиции, сразу начинается подходящая позиция. Если вы уже сделали ход в позиции, Studio сначала спрашивает: {{label:Endgames.NewPosition}} начинает подходящую позицию, а {{label:Endgames.KeepPlaying}} оставляет позицию на доске. Новый выбор тогда действует со следующей позиции.

Когда вы впервые выбираете «{{label:Endgames.Family.RookPawnRook}}», на месте кнопки «{{label:Endgames.NewPosition}}» появляется карточка с эндшпильными таблицами (33 МБ). Нажмите «{{label:Common.Install}}»: после загрузки начнётся первая позиция, а следующие сеансы работают без интернета. В поле «{{label:Endgames.TechniqueLabel}}» атакующий выбирает «{{label:Endgames.Technique.Lucena}}», защищающийся — «{{label:Endgames.Technique.Philidor}}», «{{label:Endgames.Technique.Vancura}}» или «{{label:Endgames.Technique.ShortSide}}».

Нажмите {{label:Endgames.NewPosition}} и сделайте ход на доске. Studio отвечает самой упорной защитой или самой опасной атакой. Как атакующий, Studio стремится выиграть: пока может, он избегает разменов и повторений.

Если ход упускает результат, игра сразу останавливается, и Studio объясняет причину. Затем выберите:
- {{label:Endgames.TakeBack}}: ход отменяется, и вы пробуете другой.
- {{label:Endgames.ShowMove}}: ход отменяется, а стрелка показывает правильный ход. Позиция тогда считается нерешённой.
- {{label:Endgames.NewPosition}}: вы покидаете эту позицию.

Позиция решена, когда результат обеспечен: для атакующего при мате или когда материал меняется и выигрыш сохраняется; для защищающегося при ничьей по правилам, когда материал меняется и ничья сохраняется, когда Studio больше не может вас проверить, или когда вы удержали её 40 ходов. Нажмите {{label:Endgames.NextPosition}} для следующей позиции или {{label:Endgames.Analyse}}, чтобы открыть ходы на доске для анализа.

Счётчики вверху показывают результаты этой сессии: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} и {{label:Endgames.Results.NotSolved}}.

С подключением к ИИ ваш личный тренер может прочитать, как прошла каждая позиция: ваши ходы, взятые назад ходы и показанный ход.
