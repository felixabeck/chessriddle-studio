---
id: import-game
title: Importowanie partii
summary: Importuj partię z pliku PGN, wklejonego tekstu PGN, adresu URL z Lichess lub Chess.com, pozycji FEN albo zdjęć lub skanów PDF ręcznie zapisanego blankietu partii.
source: 243ff82655f11449
---

Aby zaimportować partię lub pozycję, otwórz [[page:new-tab]] i kliknij {{label:Home.Card.ImportGame.Button}}, aby otworzyć okno {{label:Home.Card.ImportGame.Title}}. Możesz też otworzyć plik PGN bezpośrednio przez {{label:Menu.File}} -> {{label:Menu.File.OpenFile}} (lub skrót {{label:Settings.Keybinds.Actions.OPEN_FILE}}). Gdy funkcje AI są dostępne, możesz też od razu przejść do odczytu blankietu: kliknij {{label:Import.PhotoGame}} obok {{label:Databases.NewGame}} w szczegółach bazy danych w [[page:library]] albo wybierz {{label:Menu.File}} -> {{label:Menu.File.GameFromPhoto}} (lub skrót {{label:Settings.Keybinds.Actions.PHOTO_GAME}}).

W oknie {{label:Home.Card.ImportGame.Title}} wybierz jedną z opcji:
- **PGN**: wybierz {{label:Common.PGNFile}} z komputera lub wklej tekst do pola {{label:Common.PGNGame}}. Zaznacz {{label:Import.SaveToCollection}}, aby zapisać kopię w folderze roboczym w [[page:library]], wpisz {{label:Common.Name}} i wybierz {{label:Files.FileType}}. Wklejony tekst z kilkoma partiami jest zawsze zapisywany jako plik w [[page:library]].
- **{{label:Import.Online}}**: wklej {{label:Import.GameURL}} z Lichess lub Chess.com, aby pobrać partię i otworzyć ją na tablicy analizy.
- **FEN**: wklej zapis FEN, aby otworzyć tablicę analizy od tej pozycji.
- **{{label:Import.FromPhoto}}** (gdy funkcje AI są dostępne): odczytaj od 1 do 4 zdjęć lub stron PDF ręcznie zapisanego blankietu partii do nowej partii. Wymaga to co najmniej jednego połączenia AI w [[settings-category:coach]] ({{label:Settings.AI}}).

Dla PGN, {{label:Import.Online}} i FEN kliknij {{label:Home.Card.ImportGame.Button}}, aby wczytać partię w bieżącej karcie.

Aby zaimportować za pomocą **{{label:Import.FromPhoto}}**:
- Dodaj maksymalnie 4 zdjęcia JPEG, PNG lub WebP albo strony PDF przyciskiem {{label:Scoresheet.Intake.ChoosePhotos}}, {{label:Scoresheet.Intake.PasteFromClipboard}} (lub skrótem Ctrl+V / Cmd+V przy otwartym panelu) albo przeciągając i upuszczając zdjęcia lub pliki PDF na otwarty panel. Wklejanie działa tylko ze zdjęciami. Każda strona PDF liczy się jako jedno zdjęcie; z dłuższego pliku PDF używane są pierwsze strony.
- Wybierz połączenie AI oraz model obsługujący obrazy za pomocą przycisku modelu lub w [[setting:coach-model]] ({{label:Settings.Coach.Model}}).
- Kliknij {{label:Scoresheet.Read.Button}}, aby rozpocząć. Przed pierwszym odczytem na danym połączeniu komunikat {{label:Scoresheet.Notice.Title}} wyjaśnia, że wybrane zdjęcia (w tym nazwiska graczy i wszystko inne zapisane na blankiecie) są wysyłane do tego dostawcy, metadane takie jak lokalizacja aparatu są najpierw usuwane, a żadne inne dane nie są wysyłane.
- Studio sprawdza każde posunięcie zgodnie ze standardowymi zasadami szachów od pozycji początkowej i otwiera partię w nowej niezapisanej karcie analizy z panelem {{label:Board.Tabs.Photo}} obok szachownicy.
- Czasy zegara zapisane obok ruchów też są odczytywane i pojawiają się po każdym ruchu w notacji. Jeśli na blankiecie zapisano tempo gry, Studio je uzupełnia. Podczas sprawdzania panel {{label:Board.Tabs.Photo}} pokazuje {{label:GameInfo.TimeControl}} partii; tempo wybrane tam jest też używane dla następnego blankietu, na którym go nie zapisano.
- Jeśli zapisujesz czas tylko wtedy, gdy się zmienia, włącz w panelu {{label:Scoresheet.CopyBlankTimes}}: ruch bez czasu otrzyma czas poprzedniego ruchu tego gracza i będzie liczony jak zapisany, także na następnych blankietach. Nic nie jest kopiowane po ostatnim zapisanym czasie gracza, poza moment dodania czasu przy kontroli ani dla gracza, który zapisał czas przy mniej niż połowie ruchów.
- Aby uzupełnić nazwiska i rankingi graczy, kliknij {{label:Scoresheet.Players.FindInFide}} obok nazwiska w sekcji {{label:Scoresheet.Players}} panelu {{label:Board.Tabs.Photo}}. Popraw nazwisko w polu wyszukiwania, jeśli formularz został źle odczytany, a następnie kliknij {{label:Databases.FIDE.UseForGame}} przy właściwym graczu: Studio wpisuje nazwisko w pisowni FIDE, zapamiętuje identyfikator FIDE gracza i uzupełnia puste pole Elo rankingiem FIDE z miesiąca partii. Elo już wpisane w partii pozostaje bez zmian.
- Wątpliwe lub poprawione posunięcia są oznaczone w zapisie jako niepewne. Przejdź przez nie w panelu {{label:Board.Tabs.Photo}} i klikaj {{label:Scoresheet.MarkAsChecked}} po sprawdzeniu każdego posunięcia. Jeśli poprawisz posunięcie w środku partii lub wznowisz po zatrzymaniu, kliknij {{label:Scoresheet.ContinueWithSheet}}, aby odtworzyć kolejne legalne posunięcia z blankietu. Oznaczenia pozostają, dopóki każde posunięcie nie zostanie poprawione lub oznaczone jako sprawdzone, a panel {{label:Board.Tabs.Photo}} można wyciągnąć z kart i umieścić jak pozostałe panele.
- Zapisz partię do pliku lub bazy danych zwykłą metodą zapisu ({{label:Menu.File}} -> {{label:Common.Save}}, przycisk zapisu lub {{label:Board.Database.Save}}). Partia rozpoczęta przyciskiem {{label:Import.PhotoGame}} w bazie danych zapisuje się bezpośrednio w tej bazie.
- Studio zapisuje zdjęcia na tym komputerze od razu po zaimportowaniu partii. Gdy zapiszesz partię w pliku PGN lub bazie danych, zachowuje ona odwołanie do nich, dzięki czemu panel {{label:Board.Tabs.Photo}} wyświetla je ponownie przy każdym otwarciu partii. Zdjęcia nigdy nie są wysyłane na serwer, a synchronizacja biblioteki ich nie przesyła.
- Jeśli zdjęcia nie ma na tym komputerze (na przykład gdy plik PGN skopiowano z innego komputera), panel informuje o tym, a przycisk {{label:Scoresheet.LoadPhotoAgain}} ponownie je dołącza bez wysyłania gdziekolwiek.
- Zdjęcia, do których nie odwołuje się już żadna znana Studio partia, są usuwane po jednym dniu, dlatego partia skopiowana poza Studio zachowuje jedynie odwołanie do swoich zdjęć.
