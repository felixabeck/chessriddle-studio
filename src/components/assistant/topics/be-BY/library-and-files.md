---
id: library-and-files
title: Файлы і бібліятэка
summary: Налада працоўнай папкі, стварэнне і ўпарадкаванне файлаў PGN, адкрыццё і захаванне партый, а таксама кіраванне сметніцай.
source: 56a61ccd2c4826f1
---

Раздзел [[page:library]] ({{label:SideBar.Library}}) аб’ядноўвае вашы працоўныя файлы PGN (партыі, рэпертуары, турніры, задачы і іншыя файлы) і базы даных партый.

Перад стварэннем файлаў выберыце працоўную папку. Калі папка яшчэ не зададзена, націсніце {{label:Files.ChooseFolder}} на старонцы [[page:library]] або наладзьце [[setting:files-directory]] ({{label:Settings.Directories.Files}}) у [[settings-category:directories]].

На старонцы [[page:library]]:
- Націсніце {{label:Files.CreateFile}}, каб стварыць новы файл PGN, або {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}}, каб упарадкаваць файлы па падпапках.
- Выкарыстоўвайце поле {{label:Common.Search}} і выпадны спіс {{label:Files.FileType}} для фільтрацыі па тыпе файла або па пункце {{label:Library.GamesDatabase}}.
- Выберыце файл, каб праглядзець яго партыі (папярэдні прагляд можа схаваць хады кнопкай-вокам, [[setting:hide-preview-moves]]), адкрыць яго на дошцы аналізу або выкарыстаць дзеянні {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} і {{label:Common.Delete}}.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} у папярэднім праглядзе файла захоўвае дакладную копію файла, напрыклад рэпертуар з усімі варыянтамі, у выбраным вамі месцы.
- Перацягніце файл PGN або асобную партыю на базу даных, каб скапіраваць яе туды. Перацягніце файлы PGN з файлавага менеджара на базу даных, каб імпартаваць іх, або ў любое іншае месца, каб адкрыць іх ва ўкладках з дошкай.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} стварае папку для вашых баз дадзеных. Перацягвайце ў яе базы дадзеных і папкі або скарыстайцеся {{label:Files.Move}}. Гэта сапраўдныя папкі ў вашай папцы баз дадзеных. Новыя загрузкі вашых уласных анлайн-партый трапляюць у {{label:Library.Folders.OnlineGames}}, партыі саперніка — у {{label:Library.Folders.Opponents}}; іх можна перамясціць куды заўгодна.

Падчас рэдагавання файла на дошцы аналізу:
- Захоўвайце змены кнопкай захавання на верхняй панэлі дошкі (паказваецца, калі аўтазахаванне выключана, недаступнае або завяршылася памылкай), праз {{label:Menu.File}} -> {{label:Common.Save}} або спалучэннем клавіш {{label:Settings.Keybinds.Actions.SAVE_FILE}}.
- Уключыце [[setting:auto-save]] ({{label:Settings.AutoSave}}), каб праўкі ў адкрытых файлах захоўваліся аўтаматычна.
- Выкарыстоўвайце {{label:Menu.File}} -> {{label:Board.Database.Save}} (або {{label:Board.Action.More}} -> {{label:Board.Database.Save}} на верхняй панэлі дошкі), каб захаваць бягучую партыю ў іншы файл бібліятэкі або базу даных.

Перамяшчэнне файла ў {{label:Files.Trash}} не выдаляе яго назаўсёды адразу. Вы можаце неадкладна націснуць {{label:Common.Undo}} у паведамленні або пракруціць да раздзела {{label:Files.Trash}} у [[page:library]], каб выканаць {{label:Files.Restore}}, {{label:Files.DeletePermanently}} або {{label:Files.EmptyTrash}}.

Калі ваш акаўнт ChessRiddle падключаны, націсніце {{label:Library.Sync.Action}} на старонцы [[page:library]], каб сінхранізаваць выбраныя файлы PGN і базы даных партый з вашай прыватнай бібліятэкай на ChessRiddle (да 100 файлаў, 5 МБ, 40 000 хадоў і 5 000 партый на файл). Змены, перайменаванні, зняцце выбару і выдаленні абнаўляюцца аўтаматычна; спампаваныя гісторыі партый застаюцца лакальна. Пры выключэнні сінхранізацыі вы можаце пакінуць або выдаліць сінхранізаваныя файлы на ChessRiddle. Каб карыстацца файламі на іншым камп'ютары, увайдзіце там у той жа акаўнт і ўключыце сінхранізацыю; файлы з іншых прылад з'явяцца ў акне сінхранізацыі, а {{label:Library.Sync.Remote.Get}} спампуе іх. Пасля гэтага змены на адной прыладзе даходзяць да астатніх, а Studio правярае ChessRiddle кожную хвіліну. Калі файл змянілі на дзвюх прыладах, Studio спытае, якую версію пакінуць: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} або {{label:Library.Sync.Conflict.KeepBoth}}. Сам сайт застаецца толькі для чытання.
