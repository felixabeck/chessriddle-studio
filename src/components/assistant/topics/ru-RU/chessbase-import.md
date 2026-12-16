---
id: chessbase-import
title: Импорт баз из ChessBase
summary: Импортируйте базу или архив ChessBase прямо в базу Studio.
source: 82575b7dc213ad38
---

ChessRiddle Studio напрямую импортирует базы ChessBase (`.cbh`, `.2cbh`) и архивы ChessBase (`.cbv`, `.cbz`). Переносятся варианты, комментарии на всех языках, символы, цветные стрелки и поля, оценки движка и отметки времени.

Чтобы импортировать базу из ChessBase:
1. Откройте [[page:library]], нажмите {{label:Library.AddDatabase}} и перейдите на вкладку {{label:Common.Local}}.
2. Выберите файл `.cbh` или `.2cbh` базы либо архив `.cbv` или `.cbz`. Файл можно также перетащить в окно.
3. Задайте базе {{label:Common.Name}}. Для архива `.cbz` введите также {{label:Databases.Add.ArchivePassword}}.
4. Нажмите {{label:Databases.Add.Convert}}.

Studio читает временную копию базы и никогда не изменяет ваши файлы ChessBase. Большая база, например Mega Database, импортируется долго и требует свободного места на диске для этой копии.

Studio не импортирует базы `.cbone` и `.cbf`. Сохраните их в ChessBase как базу `.cbh` или экспортируйте в PGN и импортируйте этот файл. Если вы выберете такой файл, Studio откроет окно {{label:ChessBaseGuide.Title}}.

Импортированная база появится в [[page:library]], где можно просматривать её партии, игроков и турниры или сделать её своей {{label:Databases.Settings.ReferenceDatabase}}. Чтобы использовать партии в другом месте, экспортируйте базу в PGN.

Дебютные книги (`.ctg`) не импортируются: Studio читает их там, где они лежат, и никогда не изменяет. Добавьте книгу в обозреватель дебютов у доски с помощью {{label:Board.Database.AddBook}} или выберите её как {{label:Board.Opponent.OpeningBookFile}}, когда играете против движка. Храните файлы `.ctg`, `.cto` и `.ctb` книги в одной папке.
