---
id: library-and-files
title: Pliki i Biblioteka
summary: Skonfiguruj folder roboczy, twórz i porządkuj pliki PGN, otwieraj i zapisuj partie oraz zarządzaj koszem.
source: ea0025a9a75510d5
---

[[page:library]] ({{label:SideBar.Library}}) łączy pliki PGN z Twojego obszaru roboczego (partie, repertuary, turnieje, zagadki i inne pliki) z Twoimi bazami partii.

Zanim utworzysz pliki, wybierz folder roboczy. Jeśli żaden folder nie jest jeszcze ustawiony, kliknij {{label:Files.ChooseFolder}} w [[page:library]] lub skonfiguruj [[setting:files-directory]] ({{label:Settings.Directories.Files}}) w [[settings-category:directories]].

W [[page:library]]:
- Kliknij {{label:Files.CreateFile}}, aby utworzyć nowy plik PGN, lub {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}}, aby uporządkować pliki w podfolderach. Zmień nazwę folderu przyciskiem {{label:Library.Folders.Rename}} (ołówek w jego wierszu); pliki zachowują postępy treningu. {{label:Library.Folders.OnlineGames}} zachowuje swoją nazwę i zawsze jest na końcu.
- Użyj pola {{label:Common.Search}} oraz listy rozwijanej {{label:Files.FileType}}, aby filtrować według typu pliku lub {{label:Library.GamesDatabase}}.
- Wybierz plik, aby podejrzeć jego partie (podgląd może ukryć ruchy przyciskiem oka, [[setting:hide-preview-moves]]), otworzyć go na tablicy analizy lub użyć {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} i {{label:Common.Delete}}.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} w podglądzie pliku zapisuje identyczną kopię pliku, na przykład repertuar ze wszystkimi wariantami, w wybranym przez Ciebie miejscu.
- W systemach Linux i macOS w przypadku partii pobranych z twoich kont i innych plików PGN z indeksem wyszukiwania {{label:Collections.SearchGames}} pokazuje te same partie w widoku bazy danych, z filtrami oraz statystykami graczy i debiutów. Dwukrotne kliknięcie takiego pliku na liście otwiera ten sam widok. Plik PGN pozostaje oryginałem: zmiany wprowadzone w tym widoku są w nim zapisywane.
- Przeciągnij plik PGN lub pojedynczą partię na bazę danych, aby je do niej skopiować. Upuść pliki PGN z menedżera plików na bazę danych, aby je zaimportować, lub w dowolnym innym miejscu, aby otworzyć je w kartach szachownicy.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} tworzy folder na Twoje bazy danych. Przeciągaj do niego bazy danych i foldery albo użyj {{label:Files.Move}}. Foldery są prawdziwymi folderami w Twoim folderze baz danych. Pobrane partie przeciwnika trafiają do {{label:Library.Folders.Opponents}}. Twoje własne partie online trafiają do {{label:Library.Folders.OnlineGames}}: w systemie Windows w Twoim folderze baz danych, w systemach Linux i macOS jako pliki PGN wśród Twoich plików. Partie możesz przenieść w dowolne miejsce.

Podczas edycji pliku na tablicy analizy:
- Zapisz zmiany przyciskiem zapisu na górnym pasku szachownicy (widocznym, gdy automatyczny zapis jest wyłączony, niedostępny lub nie powiódł się), przez {{label:Common.Save}} w menu aplikacji lub skrótem {{label:Settings.Keybinds.Actions.SAVE_FILE}}.
- Włącz [[setting:auto-save]] ({{label:Settings.AutoSave}}), aby automatycznie zapisywać zmiany w otwartych plikach.
- Użyj {{label:Board.Database.Save}} w menu aplikacji (lub {{label:Board.Action.More}} -> {{label:Board.Database.Save}} na górnym pasku szachownicy), aby zapisać bieżącą partię w innym pliku biblioteki lub bazie danych.

Przeniesienie pliku do {{label:Files.Trash}} nie usuwa go od razu na stałe. Możesz od razu kliknąć {{label:Common.Undo}} w powiadomieniu albo przewinąć do sekcji {{label:Files.Trash}} w [[page:library]], aby użyć {{label:Files.Restore}}, {{label:Files.DeletePermanently}} lub {{label:Files.EmptyTrash}}.

Gdy Twoje konto ChessRiddle jest połączone, kliknij {{label:Library.Sync.Action}} w [[page:library]], aby zsynchronizować wybrane pliki PGN i bazy danych partii z prywatną biblioteką w ChessRiddle (do 100 plików, 5 MB, 40 000 posunięć i 5 000 partii na plik). Edycje, zmiany nazw, odznaczenia i usunięcia automatycznie aktualizują Twoje pliki w ChessRiddle; pobrane historie partii pozostają lokalnie. Wyłączenie synchronizacji pozwala zachować lub usunąć zsynchronizowane pliki w ChessRiddle. Aby używać plików na innym komputerze, zaloguj się tam na to samo konto i włącz synchronizację; pliki z innych urządzeń pojawią się w oknie synchronizacji, a {{label:Library.Sync.Remote.Get}} je pobierze. Od tej chwili edycje na jednym urządzeniu docierają do pozostałych, a Studio sprawdza ChessRiddle co minutę. Nowa nazwa pojawia się w ChessRiddle, ale nie na innych Twoich komputerach. Jeśli na jednym komputerze odznaczysz plik, usuniesz go lub usuniesz go z ChessRiddle, pozostałe komputery zachowają swój plik i pokażą „{{label:Library.Sync.File.RemovedElsewhere}}”. Tam {{label:Library.Sync.File.UploadAgain}} przywraca go w ChessRiddle, a {{label:Files.MoveToTrash}} usuwa plik PGN także z tego komputera. Jeśli plik zmieniono na dwóch urządzeniach albo pliki na urządzeniu i na ChessRiddle mają tę samą nazwę, ale inną zawartość, Studio zapyta, którą wersję zachować: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} lub {{label:Library.Sync.Conflict.KeepBoth}}. Jeśli wybierzesz inny folder baz danych, a zsynchronizowanych baz w nim nie ma, synchronizacja baz danych zostanie wstrzymana, a Studio zapyta, co zrobić z ich kopiami na ChessRiddle: {{label:Library.Sync.DatabaseFolder.Keep}} lub {{label:Library.Sync.DatabaseFolder.Remove}}. Sama strona pozostaje tylko do odczytu.
