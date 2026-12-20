---
id: puzzles
title: Галаваломкі і тактычная трэніроўка
summary: Рашэнне тактычных задач з дапамогай анлайн-трэніроўкі ChessRiddle або аўтаномных баз задач.
source: a5b1d8376f9aa35e
---

Каб пачаць рашаць галаваломкі, адкрыйце [[page:new-tab]] і націсніце {{label:Home.Card.Puzzle.Title}}.

Калі даступная трэніроўка ChessRiddle, вы можаце пераключацца паміж {{label:Puzzle.Source.ChessRiddle}} і {{label:Puzzle.Source.Offline}} з дапамогай пераключальніка крыніцы ў верхняй частцы панэлі задач (або націснуць {{label:Puzzle.Source.UseOffline}}, каб адразу перайсці да аўтаномных задач). У пераключальніку таксама ёсць {{label:Puzzle.Source.Lessons}}, і ён бачны, нават калі трэніроўка ChessRiddle недаступная.

**{{label:Puzzle.Source.ChessRiddle}}** патрабуе падключанага акаўнта ChessRiddle (падключыць яго можна непасрэдна з панэлі задач або на старонцы [[page:accounts]]):
- Выберыце ў меню рэжыму {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} або {{label:Training.Mistakes}}. Пазіцыйная задача вырашаецца роўна адным ходам.
- У рэжыме {{label:Training.Mixed}} спачатку вызначце, тактычная задача ці пазіцыйная. Няправільны адказ робіць спробу няправільнай. {{label:Training.Settings.PositionalPercentage}} у наладах вызначае, колькі змешаных задач будуць пазіцыйнымі.
- Тры рэжымы вучаць бачыць дошку ў думках. Усё патрэбнае — у панэлі пад калонкай трэніроўкі; пасля адпраўкі там з’яўляецца рухавік.
  - {{label:Training.PreMoves}}: панэль пералічвае апошнія зробленыя хады, але дошка яшчэ паказвае пазіцыю да іх. Рашыце пазіцыю, да якой яны вядуць.
  - {{label:Training.Pieceless}}: дошка пустая, а панэль пералічвае фігуры. {{label:Training.ShowPieces}} выводзіць іх на дошку.
  - {{label:Training.OpeningBlunder}}: адзін ход у спісе {{label:Training.OpeningMoves}} быў памылкай саперніка. Выберыце яго, потым увядзіце абвяржэнне. З {{label:Training.ShowOpeningMoves}} дошка ідзе за спісам.
  - {{label:Training.Voice.TurnOn}} у загалоўку панэлі: голас чытае хады або фігуры ўголас. `Прабел` запускае яго і ставіць на паўзу. Пакуль вы не ўвялі ход, стрэлкі рухаюцца па спісе. Голас гаворыць па-англійску.
  - Калі паказаць фігуры або хады ці ўзяць падказку, спроба не ўплывае на рэйтынг.
- У рэжыме {{label:Training.Evaluation.Mode}} хады не ўводзяцца. Мяркуй ацэнку рухавіка ад -5 да +5 з дапамогай шкалы побач з дошкай або ліку на панэлі. Плюс лепшы для белых. Твая ацэнка можа адрознівацца на 40 % ад сапраўднай і заўсёды на 0,7 пешкі. {{label:Training.Settings.ShowMoves}} тут не ўплывае на рэйтынг.
- У рэжыме «{{label:Training.Conversion.Mode}}» твая пазіцыя відавочна лепшая, у рэжыме «{{label:Training.Resistance.Mode}}» — горшая. Знайдзі наймацнейшы ход. У абодвух патрэбны роўна адзін ход, які можа быць горшым за найлепшы не больш чым на 1 пешку, і абодва ўлічваюцца ў пазіцыйным рэйтынгу.
- Пасля пазіцыйнай задачы і ў рэжымах «{{label:Training.Evaluation.Mode}}», «{{label:Training.Conversion.Mode}}» і «{{label:Training.Resistance.Mode}}» {{label:Training.Explanation.Title}} словамі расказвае, чаму рашэнне правільнае, калі на chessriddle.com ёсць такі тэкст. Націсні на ход побач, каб убачыць яго на дошцы.
- Увядзіце хады за абодва бакі на дошцы, а затым адпраўце сваё рашэнне.
- З падключэннем ШІ {{label:Training.CoachFeedback}} дазваляе трэнеру паглядзець задачы вашай бягучай серыі. Ён бачыць кожны адпраўлены варыянт і чаму задача не вырашана. Пасля кожнай задачы можна напісаць для яго кароткую нататку: {{label:Training.Note.Title}} пасля няправільнай, {{label:Training.Note.Add}} пасля вырашанай, або націсніце `N`. Захаванне нататкі не запускае трэнера. Калі захочаце, папрасіце яго разабраць вашы трэніроўкі за тыдзень ці любы іншы перыяд: ён атрымае вашы вынікі побач з папярэднім перыядам, усе вашы нататкі і нявырашаныя задачы. Калі падключаны ўліковы запіс ChessRiddle, сюды ўваходзяць і задачы, якія вы рашалі на chessriddle.com, у праграме або ў Studio на іншым камп'ютары. Рэйтынгавыя дуэлі таксама ўлічваюцца, завершаныя арэны паказваюцца асобна, а Riddle Streak і дуэлі без рэйтынгу не ўваходзяць. Калі трэнер называе адну з вашых задач, націсніце на яе нумар, каб адкрыць яе на дошцы аналізу.
- Націсніце {{label:Training.Settings.Title}}, каб выбраць {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} і {{label:Training.Settings.TimerMode}}.
- Націсніце {{label:Training.Shortcuts.Title}} (або `?`), каб праглядзець спалучэнні клавіш трэніроўкі.

**{{label:Puzzle.Source.Offline}}** выкарыстоўвае лакальныя базы задач, якія захоўваюцца ў [[setting:puzzles-directory]]:
- Адкрыйце выпадны спіс баз даных і выберыце {{label:Common.AddNew}}, каб спампаваць базу задач з каталога, або націсніце {{label:Puzzle.ChooseLocalFolder}}, каб выбраць лакальную папку.
- Націсніце {{label:SideBar.Settings}} (значок шасцярні), каб задаць {{label:Puzzle.RatingRange}}, адфільтраваць па {{label:Puzzle.Theme}} і пераключыць {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} і {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} ці {{label:Training.Reply.Slow}}) вызначае, колькі Studio чакае пасля вашага ходу, перш чым згуляць адказ саперніка. Гэта тая ж налада, што і ва ўкладцы эндшпіляў.
- Выдаліце выбраную базу задач кнопкай {{label:Puzzle.DeleteDatabase}}.

**{{label:Puzzle.Source.Lessons}}** трэніруе ўрокі з вашага нататніка, якія маюць пазіцыю, як карткі:
- Дошка паказвае толькі пазіцыю і чаргу ходу; назва ўрока схавана, пакуль вы яго не адкрыеце.
- Абдумайце пазіцыю, потым зрабіце адзін ход. Пасля гэтага дошка заблакаваная, пакуль вы не націснеце {{label:LessonTraining.Reveal}}. Урок без паслядоўнасці ходаў адразу пераходзіць да {{label:LessonTraining.Reveal}}.
- Пасля адкрыцця вы бачыце назву, сваю нататку і захаваную паслядоўнасць ходаў з вашым ходам як варыянтам, а таксама ці супаў ваш ход з ходам урока. Дошка зноў вольная, і рухавік запускаецца.
- Ацаніце сябе кнопкамі {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} або {{label:Board.Practice.Easy}} ці націсніце 1–4. Урокі, якія вы ведаеце, вяртаюцца радзей; урок з ацэнкай {{label:Board.Practice.Again}} вернецца пазней у той жа сесіі.
- Уверсе выберыце {{label:LessonTraining.AllGroups}} або адну групу ўрокаў.
