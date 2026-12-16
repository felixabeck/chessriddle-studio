---
id: chessbase-import
title: Імпарт баз з ChessBase
summary: Імпартуйце базу або архіў ChessBase проста ў базу Studio.
source: 82575b7dc213ad38
---

ChessRiddle Studio наўпрост імпартуе базы ChessBase (`.cbh`, `.2cbh`) і архівы ChessBase (`.cbv`, `.cbz`). Пераносяцца варыянты, каментарыі на ўсіх мовах, сімвалы, каляровыя стрэлкі і палі, ацэнкі рухавіка і адзнакі часу.

Каб імпартаваць базу з ChessBase:
1. Адкрыйце [[page:library]], націсніце {{label:Library.AddDatabase}} і перайдзіце на ўкладку {{label:Common.Local}}.
2. Абярыце файл `.cbh` або `.2cbh` базы ці архіў `.cbv` або `.cbz`. Файл таксама можна перацягнуць у акно.
3. Задайце базе {{label:Common.Name}}. Для архіва `.cbz` увядзіце таксама {{label:Databases.Add.ArchivePassword}}.
4. Націсніце {{label:Databases.Add.Convert}}.

Studio чытае часовую копію базы і ніколі не змяняе вашы файлы ChessBase. Вялікая база, напрыклад Mega Database, імпартуецца доўга і патрабуе вольнага месца на дыску для гэтай копіі.

Studio не імпартуе базы `.cbone` і `.cbf`. Захавайце іх у ChessBase як базу `.cbh` або экспартуйце ў PGN і імпартуйце гэты файл. Калі вы абярэце такі файл, Studio адкрые акно {{label:ChessBaseGuide.Title}}.

Імпартаваная база з’явіцца ў [[page:library]], дзе можна праглядаць яе партыі, гульцоў і турніры або зрабіць яе сваёй {{label:Databases.Settings.ReferenceDatabase}}. Каб выкарыстаць партыі ў іншым месцы, экспартуйце базу ў PGN.

Дэбютныя кнігі (`.ctg`) не імпартуюцца: Studio чытае іх там, дзе яны ляжаць, і ніколі не змяняе. Дадайце кнігу ў аглядальнік дэбютаў каля дошкі з дапамогай {{label:Board.Database.AddBook}} або выберыце яе як {{label:Board.Opponent.OpeningBookFile}}, калі гуляеце супраць рухавіка. Трымайце файлы `.ctg`, `.cto` і `.ctb` кнігі ў адной папцы.
