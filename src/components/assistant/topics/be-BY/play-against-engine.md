---
id: play-against-engine
title: Гульня супраць рухавіка
summary: Налада партыі супраць лакальнага рухавіка або іншага чалавека, выбар кантролю часу і дэбютных кніг, а таксама гульня з любой пазіцыі.
source: 99ededc7612811bf
---

Каб пачаць партыю, адкрыйце [[page:new-tab]] і націсніце {{label:Home.Card.PlayChess.Button}}. Вы таксама можаце згуляць з любой пазіцыі на дошцы аналізу, націснуўшы {{label:Board.Action.PlayFromHere}} на верхняй панэлі дошкі або пстрыкнуўшы правай кнопкай па ходзе ў натацыі.

Перад пачаткам гульні:
- Для кожнага боку выберыце {{label:Board.Opponent.Human}} (з імем) або {{label:Common.Engine}} (выберыце ўсталяваны рухавік са старонкі [[page:engines]] і наладзьце яго параметры UCI для гэтай гульні).
- Націсніце {{label:Board.Action.ChangeColors}}, каб памяняць белых і чорных месцамі.
- У {{label:Board.Opponent.TimeSettings}} бок чалавека выбірае {{label:GoMode.Time}} (з {{label:GoMode.Time}} і {{label:Board.Opponent.Increment}}) або {{label:Board.Opponent.Unlimited}}. Бок рухавіка выбірае {{label:Board.Opponent.PerMove}}: ён думае над кожным ходам фіксаваны час (3 секунды, калі вы гэта не зменіце, або замест гэтага глыбіню ці колькасць вузлоў). Або {{label:Board.Opponent.Clock}}: тады ён гуляе з гадзіннікам, як чалавек. Калі абодва бакі гуляюць з гадзіннікам, {{label:Board.Opponent.SameTimeControl}} трымае іх час аднолькавым: калі змяніць час аднаго боку, зменіцца і час другога. Пакуль рухавік гуляе ў рэжыме {{label:Board.Opponent.PerMove}}, гэтай опцыі няма, бо такі рухавік захоўвае свой час.
- Для боку-рухавіка {{label:Board.Opponent.Strength}} прапануе {{label:Board.Opponent.FullStrength}} або {{label:Board.Opponent.LimitedStrength}}. Пры {{label:Board.Opponent.LimitedStrength}} паўзунок задае рэйтынг, з якім гуляе рухавік, напрыклад каля 1500 Эла. Гэта з'яўляецца толькі ў рухавікоў, якія падтрымліваюць абмежаванне сілы, напрыклад у Stockfish. Патокі працэсара і памер хэша рухавіка знаходзяцца ў раздзеле {{label:Board.Opponent.AdvancedSettings}}. У Maia няма поўнай сілы: яе паўзунок задае рэйтынг Lichess чалавека, якога яна пераймае.
- Па жаданні адзначце {{label:Board.Opponent.EnableOpeningBook}}, выберыце {{label:Board.Opponent.OpeningBookFile}} і задайце {{label:Board.Opponent.OpeningBookMaxPlies}}. Кніга PGN або EPD дае партыі выпадковы пачатак; яна не выкарыстоўваецца, калі вы пачынаеце з уласнай пазіцыі або ўласных хадоў.
- Выкарыстоўвайце {{label:Board.Action.EditPosition}} у меню {{label:Board.Action.More}} верхняй панэлі дошкі (або націсніце `E`) перад стартам, калі хочаце згуляць з адвольнай пазіцыі.
- Націсніце {{label:Board.Opponent.StartGame}}, каб пачаць.

Падчас партыі:
- Пры гульні чалавека супраць рухавіка ўключаны папярэднія хады (прэмувы).
- Выкарыстоўвайце {{label:Board.Action.TakeBack}} на верхняй панэлі дошкі, каб вярнуць свой апошні ход.
- Націсніце {{label:Board.Opponent.Resign}} (або {{label:Board.Opponent.Abort}} у матчы рухавікоў), каб завяршыць гульню.
- У любы момант націсніце {{label:Board.Analysis.Analyze}}, каб пераключыць укладку ў рэжым аналізу, або {{label:Board.Analysis.Logs}}, каб праглядзець логі рухавіка.
- Пасля завяршэння гульні націсніце {{label:Home.NewGame}}, каб наладзіць новую партыю.

Каб скапіяваць партыю ў фармаце PGN, выберыце {{label:Board.Action.CopyPgn}} у меню {{label:Board.Action.More}} (`Ctrl/Cmd+K`). Да або пасля партыі {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V`, калі дошка ў фокусе) адкрывае PGN або FEN з буфера абмену ў новай укладцы аналізу. Падчас гульні гэта недаступна.
