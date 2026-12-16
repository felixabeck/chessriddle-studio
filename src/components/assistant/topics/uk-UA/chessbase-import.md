---
id: chessbase-import
title: Імпорт баз із ChessBase
summary: Імпортуйте базу чи архів ChessBase просто в базу Studio.
source: 82575b7dc213ad38
---

ChessRiddle Studio безпосередньо імпортує бази ChessBase (`.cbh`, `.2cbh`) та архіви ChessBase (`.cbv`, `.cbz`). Переносяться варіанти, коментарі всіма мовами, символи, кольорові стрілки й поля, оцінки рушія та позначки часу.

Щоб імпортувати базу з ChessBase:
1. Відкрийте [[page:library]], натисніть {{label:Library.AddDatabase}} і перейдіть на вкладку {{label:Common.Local}}.
2. Виберіть файл `.cbh` або `.2cbh` бази чи архів `.cbv` або `.cbz`. Файл також можна перетягнути у вікно.
3. Задайте базі {{label:Common.Name}}. Для архіву `.cbz` введіть також {{label:Databases.Add.ArchivePassword}}.
4. Натисніть {{label:Databases.Add.Convert}}.

Studio читає тимчасову копію бази й ніколи не змінює ваші файли ChessBase. Велика база, як-от Mega Database, імпортується довго й потребує вільного місця на диску для цієї копії.

Studio не імпортує бази `.cbone` і `.cbf`. Збережіть їх у ChessBase як базу `.cbh` або експортуйте в PGN та імпортуйте цей файл. Якщо ви виберете такий файл, Studio відкриє вікно {{label:ChessBaseGuide.Title}}.

Імпортована база з’явиться в [[page:library]], де можна переглядати її партії, гравців і турніри або зробити її своєю {{label:Databases.Settings.ReferenceDatabase}}. Щоб використати партії деінде, експортуйте базу в PGN.

Книги дебютів (`.ctg`) не імпортуються: Studio читає їх там, де вони лежать, і ніколи не змінює. Додайте книгу до оглядача дебютів біля дошки за допомогою {{label:Board.Database.AddBook}} або виберіть її як {{label:Board.Opponent.OpeningBookFile}}, коли граєте проти рушія. Тримайте файли `.ctg`, `.cto` і `.ctb` книги в одній теці.
