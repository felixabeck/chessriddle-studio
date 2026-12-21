---
id: endgames
title: Тренування ендшпілю
summary: Грайте теоретичні ендшпілі проти Studio, який перевіряє кожен хід за таблицями ендшпілю.
source: 5dccc0c9b8c936f4
---

Щоб тренувати ендшпілі, відкрийте [[page:new-tab]] і натисніть {{label:Home.Card.Endgames.Title}}. Studio містить ендшпільні таблиці для всіх закінчень, крім одного, тому вкладка працює без інтернету; таблиці для закінчення «{{label:Endgames.Family.RookPawnRook}}» завантажуються один раз.

Виберіть, що тренувати, на панелі праворуч:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} або {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: як {{label:Endgames.Attacker}} ви отримуєте виграну позицію і маєте її виграти; як {{label:Endgames.Defender}} ви отримуєте нічийну позицію без пішака або фігури і маєте утримати нічию. У закінченнях «{{label:Endgames.Family.BishopKnightMate}}» і «{{label:Endgames.Family.QueenRook}}» ролі захисника немає.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} або {{label:Endgames.Level.Any}}. У складніших позиціях частіше результат зберігає лише один хід, і більше ходів його упускають. Пішак, який просто біжить у ферзі, буває лише на найлегшому рівні.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} або {{label:Endgames.Random}}. Це визначає лише, за яку сторону ви граєте.
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} або {{label:Training.Reply.Slow}}. Визначає, скільки Studio чекає після вашого ходу, перш ніж відповісти.

Якщо змінити вибір до першого ходу або після завершення позиції, одразу починається відповідна позиція. Якщо ви вже зробили хід у позиції, Studio спершу питає: {{label:Endgames.NewPosition}} починає відповідну позицію, а {{label:Endgames.KeepPlaying}} залишає позицію на дошці. Новий вибір тоді діє з наступної позиції.

Коли ви вперше вибираєте «{{label:Endgames.Family.RookPawnRook}}», на місці кнопки «{{label:Endgames.NewPosition}}» з’являється картка з ендшпільними таблицями (33 МБ). Натисніть «{{label:Common.Install}}»: після завантаження почнеться перша позиція, а наступні сеанси працюють без інтернету. У полі «{{label:Endgames.TechniqueLabel}}» атакувальна сторона вибирає «{{label:Endgames.Technique.Lucena}}», захисник — «{{label:Endgames.Technique.Philidor}}», «{{label:Endgames.Technique.Vancura}}» або «{{label:Endgames.Technique.ShortSide}}».

Натисніть {{label:Endgames.NewPosition}} і зробіть хід на дошці. Studio відповідає найупертішим захистом або найнебезпечнішою атакою. Як атакуючий, Studio прагне виграти: поки може, він уникає розмінів і повторень.

Якщо хід упускає результат, гра одразу зупиняється, і Studio пояснює причину. Потім виберіть:
- {{label:Endgames.TakeBack}}: хід скасовується, і ви пробуєте інший.
- {{label:Endgames.ShowMove}}: хід скасовується, а стрілка показує правильний хід. Позиція тоді вважається не розв’язаною.
- {{label:Endgames.NewPosition}}: ви залишаєте цю позицію.

Позицію розв’язано, коли результат забезпечено: для атакуючого при маті або коли матеріал змінюється і виграш зберігається; для захисника при нічиї за правилами, коли матеріал змінюється і нічия зберігається, коли Studio більше не може вас перевірити, або коли ви втримали її 40 ходів. Натисніть {{label:Endgames.NextPosition}} для наступної позиції або {{label:Endgames.Analyse}}, щоб відкрити ходи на дошці аналізу.

Лічильники вгорі показують результати цієї сесії: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} і {{label:Endgames.Results.NotSolved}}.

З підключенням до ШІ ваш особистий тренер може прочитати, як пройшла кожна позиція: ваші ходи, повернені ходи й показаний хід.
