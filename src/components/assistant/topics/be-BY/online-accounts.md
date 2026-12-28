---
id: online-accounts
title: Анлайн-акаўнты і падрыхтоўка да саперніка
summary: Даданне акаўнтаў Lichess і Chess.com, спампоўка вашых партый і прывязка анлайн-акаўнтаў да гульцоў базы для вывучэння дэбютаў саперніка.
source: c1c1f3821a5679bc
---

Кіруйце сваімі акаўнтамі Lichess і Chess.com на старонцы [[page:accounts]] ({{label:SideBar.Accounts}}).

Каб дадаць акаўнт:
1. Націсніце {{label:Home.Accounts.Add}} на старонцы [[page:accounts]].
2. Па жаданні ўвядзіце або выберыце {{label:Home.Accounts.PlayerName}}, каб згрупаваць некалькі акаўнтаў пад адным профілем гульца.
3. Выберыце Lichess або Chess.com у полі {{label:Home.Accounts.Website}} і ўвядзіце {{label:Home.Accounts.Username}}.
4. Для Lichess па жаданні адзначце {{label:Home.Accounts.LoginWithBrowser}}, каб увайсці праз OAuth. Уваход адкрывае хутчэйшую спампоўку партый і анлайн-аглядальнікі дэбютаў Lichess на дошцы аналізу.
5. Націсніце {{label:Common.Add}}.

На картцы кожнага акаўнта на старонцы [[page:accounts]]:
- Націсніце {{label:Home.Accounts.UpdateStats}}, каб абнавіць свае рэйтынгі і статыстыку.
- Націсніце кнопку спампоўкі, каб спампаваць вашы партыі ў лакальную базу дадзеных (наступныя спампоўкі атрымліваюць толькі новыя партыі з часу апошняй спампоўкі).
- Пасля першай спампоўкі Studio сама атрымлівае вашы новыя партыі: пры запуску, калі вы вяртаецеся да яе акна, і кожныя паўгадзіны, пакуль яна адкрыта.
- У Linux і macOS спампаваныя партыі захоўваюцца ў файле PGN, які першая спампоўка стварае ў папцы {{label:Library.Folders.OnlineGames}} на старонцы [[page:library]].
- Націсніце {{label:Home.Accounts.RemoveAccount}}, каб выдаліць акаўнт.
- Пасля спампоўкі партый справа на старонцы [[page:accounts]] адлюстроўваецца ваша асабістая статыстыка ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} і {{label:Home.Personal.Openings}}).

Каб вывучыць анлайн-дэбюты саперніка з базы дадзеных:
1. Адкрыйце базу дадзеных у [[page:library]] і перайдзіце на ўкладку {{label:Databases.Card.Players}}.
2. Выберыце гульца, каб адкрыць яго картку.
3. Націсніце {{label:Databases.Opponent.AddShort}} побач з імем гульца, каб прывязаць адно або некалькі імён карыстальнікаў Lichess ці Chess.com да гэтага гульца.
4. Націсніце {{label:Databases.Opponent.Manage}}, каб адфільтраваць па {{label:Databases.OpeningTree.Since}} і {{label:Databases.Opponent.TimeControls}}, або выканаць {{label:Databases.Opponent.RemoveGames}} ці {{label:Databases.Opponent.Unlink}}.
5. Націсніце {{label:Databases.Opponent.Download}} (або {{label:Databases.Opponent.Update}}), каб спампаваць яго анлайн-партыі.
6. Націсніце {{label:Databases.OpeningTree.Prepare}} на ўкладках карткі гульца ({{label:Home.Personal.Preparation}} або {{label:Home.Personal.Openings}}), каб адкрыць дошку аналізу з замацаванымі партыямі саперніка ў аглядальніку; адкрыйце спачатку {{label:Home.Personal.Openings}}, каб праглядзець яго дрэва вочных і анлайн-дэбютаў, адфільтраваць па колеры і перыядзе {{label:Databases.OpeningTree.Since}} ды выбраць пэўны варыянт.
