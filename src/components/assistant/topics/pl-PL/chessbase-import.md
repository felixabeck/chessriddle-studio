---
id: chessbase-import
title: Import baz z ChessBase
summary: Zaimportuj bazę lub archiwum ChessBase bezpośrednio do bazy Studio.
source: 82575b7dc213ad38
---

ChessRiddle Studio importuje bezpośrednio bazy ChessBase (`.cbh`, `.2cbh`) i archiwa ChessBase (`.cbv`, `.cbz`). Importowane są warianty, komentarze w każdym języku, symbole, kolorowe strzałki i pola, oceny silnika oraz adnotacje czasu.

Aby zaimportować bazę z ChessBase:
1. Otwórz [[page:library]], kliknij {{label:Library.AddDatabase}} i przejdź na kartę {{label:Common.Local}}.
2. Wybierz plik `.cbh` lub `.2cbh` bazy albo archiwum `.cbv` lub `.cbz`. Możesz też upuścić plik na okno.
3. Nadaj bazie {{label:Common.Name}}. W przypadku archiwum `.cbz` podaj też {{label:Databases.Add.ArchivePassword}}.
4. Kliknij {{label:Databases.Add.Convert}}.

Studio odczytuje tymczasową kopię bazy i nigdy nie zmienia Twoich plików ChessBase. Duża baza, taka jak Mega Database, importuje się dłużej i wymaga wolnego miejsca na dysku na tę kopię.

Studio nie importuje baz `.cbone` ani `.cbf`. Zapisz je w ChessBase jako bazę `.cbh` albo wyeksportuj jako PGN i zaimportuj ten plik. Jeśli wybierzesz taki plik, Studio otworzy okno {{label:ChessBaseGuide.Title}}.

Zaimportowana baza pojawi się w [[page:library]], gdzie możesz przeglądać jej partie, graczy i turnieje albo ustawić ją jako {{label:Databases.Settings.ReferenceDatabase}}. Aby użyć partii gdzie indziej, wyeksportuj bazę jako PGN.

Ksiąg debiutowych (`.ctg`) się nie importuje; Studio czyta je tam, gdzie leżą, i nigdy ich nie zmienia. Dodaj księgę do eksploratora debiutów przy szachownicy za pomocą {{label:Board.Database.AddBook}} albo wybierz ją jako {{label:Board.Opponent.OpeningBookFile}}, gdy grasz z silnikiem. Trzymaj pliki `.ctg`, `.cto` i `.ctb` księgi w jednym folderze.
