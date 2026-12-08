---
id: endgames
title: Трэніроўка эндшпілю
summary: Гуляйце тэарэтычныя эндшпілі супраць Studio, які правярае кожны ход па табліцах эндшпілю.
source: 48dec6944f9c0aa3
---

Каб трэніраваць эндшпілі, адкрыйце [[page:new-tab]] і націсніце {{label:Home.Card.Endgames.Title}}. Studio змяшчае эндшпільныя табліцы для ўсіх эндшпіляў, акрамя аднаго, таму ўкладка працуе без інтэрнэту; табліцы для эндшпіля «{{label:Endgames.Family.RookPawnRook}}» спампоўваюцца адзін раз.

Выберыце, што трэніраваць, на панэлі справа:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} або {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: як {{label:Endgames.Attacker}} вы атрымліваеце выйграную пазіцыю і павінны яе выйграць; як {{label:Endgames.Defender}} вы атрымліваеце нічыйную пазіцыю без пешкі або фігуры і павінны ўтрымаць нічыю. У эндшпілях «{{label:Endgames.Family.BishopKnightMate}}» і «{{label:Endgames.Family.QueenRook}}» ролі абаронцы няма.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} або {{label:Endgames.Level.Any}}. Складаныя пазіцыі патрабуюць больш хадоў, і часцей вынік захоўвае толькі адзін ход.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} або {{label:Endgames.Random}}. Гэта вызначае толькі, за які бок вы гуляеце.
- {{label:Endgames.ReplyLabel}}: {{label:Endgames.Reply.Instant}}, {{label:Endgames.Reply.Normal}} або {{label:Endgames.Reply.Slow}}. Вызначае, колькі Studio чакае пасля вашага ходу, перш чым адказаць.

Калі змяніць выбар да першага ходу або пасля заканчэння пазіцыі, адразу пачынаецца адпаведная пазіцыя. Калі вы ўжо зрабілі ход у пазіцыі, Studio спачатку пытаецца: {{label:Endgames.NewPosition}} пачынае адпаведную пазіцыю, а {{label:Endgames.KeepPlaying}} пакідае пазіцыю на дошцы. Новы выбар тады дзейнічае з наступнай пазіцыі.

Калі вы ўпершыню выбіраеце «{{label:Endgames.Family.RookPawnRook}}», на месцы кнопкі «{{label:Endgames.NewPosition}}» з’яўляецца картка з эндшпільнымі табліцамі (33 МБ). Націсніце «{{label:Common.Install}}»: пасля спампоўкі пачнецца першая пазіцыя, а наступныя сеансы працуюць без інтэрнэту. У полі «{{label:Endgames.TechniqueLabel}}» атакуючы выбірае «{{label:Endgames.Technique.Lucena}}», абаронца — «{{label:Endgames.Technique.Philidor}}», «{{label:Endgames.Technique.Vancura}}» або «{{label:Endgames.Technique.ShortSide}}».

Націсніце {{label:Endgames.NewPosition}} і зрабіце ход на дошцы. Studio адказвае самай упартай абаронай або самай небяспечнай атакай.

Калі ход упускае вынік, гульня адразу спыняецца, і Studio тлумачыць прычыну. Потым выберыце:
- {{label:Endgames.TakeBack}}: ход адмяняецца, і вы спрабуеце іншы.
- {{label:Endgames.ShowMove}}: ход адмяняецца, а стрэлка паказвае правільны ход. Пазіцыя тады лічыцца не вырашанай.
- {{label:Endgames.NewPosition}}: вы пакідаеце гэту пазіцыю.

Пазіцыя вырашана, калі вынік забяспечаны: для атакуючага пры маце або калі матэрыял мяняецца і выйгрыш захоўваецца; для абаронцы пры нічыі па правілах, калі матэрыял мяняецца і нічыя захоўваецца, або калі Studio больш не можа вас праверыць. Націсніце {{label:Endgames.NextPosition}} для наступнай пазіцыі або {{label:Endgames.Analyse}}, каб адкрыць хады на дошцы для аналізу.

Лічыльнікі ўверсе паказваюць вынікі гэтай сесіі: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} і {{label:Endgames.Results.NotSolved}}.
