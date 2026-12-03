---
id: databases
title: Bazy danych, eksplorator, wyszukiwanie pozycji, gracze i turnieje
summary: Dodawaj lub pobieraj bazy partii, wybieraj bazę odniesienia, wyszukuj pozycje w eksploratorze i przeglądaj partie, graczy oraz turnieje.
source: 1157c916e38ead30
---

Bazy danych znajdują się w [[page:library]] ({{label:SideBar.Library}}) obok plików PGN i są przechowywane w [[setting:databases-directory]].

Aby dodać bazę danych, otwórz [[page:library]] i kliknij {{label:Library.AddDatabase}}:
- {{label:Databases.Add.Web}}: pobieraj wybrane bazy partii z katalogu.
- {{label:Common.Local}}: wybierz lokalny plik PGN (w tym `.pgn.zst` lub `.pgn.bz2`), podaj {{label:Common.Name}} oraz opcjonalny {{label:Common.Description}} i kliknij {{label:Databases.Add.Convert}}.

Wybierz bazę danych w [[page:library]], aby nią zarządzać:
- Zaznacz {{label:Databases.Settings.ReferenceDatabase}}, aby ustawić ją jako domyślną bazę odniesienia dla eksploratora, kreatora repertuaru, nowinek w raporcie partii i Coach.
- Zaznacz {{label:Databases.Settings.Indexed}}, aby utworzyć lub usunąć indeksy wyszukiwania w celu przyspieszenia zapytań.
- Kliknij {{label:Databases.Settings.Explore}}, aby otworzyć widok tabeli bazy danych.
- W sekcji {{label:Databases.Settings.Actions}} użyj {{label:Databases.Settings.AddGames}}, aby dopisać pliki PGN, {{label:Databases.Settings.ExportPGN}}, aby wyeksportować do PGN, lub {{label:Common.Delete}}, aby usunąć bazę.
- W sekcji {{label:Databases.Settings.AdvancedTools}} użyj {{label:Databases.Settings.MergePlayers}}, aby połączyć zduplikowane wpisy graczy, albo {{label:Databases.Settings.RemoveDup}} i {{label:Databases.Settings.RemoveEmpty}}, aby uporządkować partie.

W widoku tabeli bazy danych przełączaj się między {{label:Common.Games}}, {{label:Databases.Card.Players}} i {{label:Databases.Settings.Events}}:
- Wyszukuj i sortuj partie, podejrzyj partię (podgląd może ukryć ruchy przyciskiem oka, [[setting:hide-preview-moves]]) lub otwórz ją na tablicy analizy. Kliknij {{label:Common.MoreOptions}}, aby zobaczyć więcej filtrów, w tym {{label:Databases.Game.Event}} (każda edycja cyklicznego turnieju jest pokazana z rokiem); gdy są zwinięte, kropka na przycisku oznacza, że któryś z nich jest ustawiony. {{label:Databases.Game.SearchByPosition}} otwiera szachownicę, której panel {{label:Board.Tabs.Database}} pokazuje partie z tej bazy dla pozycji ustawionej lub rozegranej na niej.
- W {{label:Databases.Card.Players}} wybierz gracza, aby zobaczyć {{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} i {{label:Home.Personal.Openings}} (interaktywne drzewo debiutowe), a także informacje FIDE poprzez {{label:Databases.FIDE.Info}}. Przycisk {{label:Databases.OpeningTree.Prepare}} w {{label:Home.Personal.Openings}} przenosi wybrany wariant, kolor oraz okres {{label:Databases.OpeningTree.Since}}.
- Aby zobaczyć oficjalne rankingi FIDE zawodnika, otwórz {{label:Databases.FIDE.Info}} i wybierz właściwego zawodnika przyciskiem {{label:Databases.FIDE.ThisIsThePlayer}}. Studio zapamięta wybór, pokaże aktualne rankingi FIDE pod nazwiskiem zawodnika i historię rankingu w {{label:Databases.FIDE.Info}}. {{label:Databases.FIDE.Change}} i {{label:Databases.FIDE.Unlink}} poprawiają wybór.
- Dla powiązanego zawodnika dane partii w {{label:Board.Tabs.Info}} i w {{label:Databases.Game.EditData}} pokazują pod jego polem Elo ranking FIDE z miesiąca partii; {{label:Databases.FIDE.UseRating}} go wpisuje. Tempo gry decyduje między klasycznym, szybkim i błyskawicznym. Na karcie zawodnika {{label:Databases.FIDE.FillMissing}} wpisuje ranking FIDE z miesiąca każdej partii do wszystkich jego partii bez rankingu, po potwierdzeniu z liczbą partii.
- W {{label:Databases.Settings.Events}} wyszukuj turnieje po nazwie i sortuj według daty, graczy, partii lub średniego Elo. Wybierz turniej, aby zobaczyć jego partie: kliknij dwukrotnie partię lub naciśnij Enter, aby ją otworzyć, a kliknij ołówek ({{label:Databases.Game.EditData}}) lub naciśnij F2, aby edytować jej dane. {{label:Databases.Tournament.ShowInGameList}} przy turnieju otwiera {{label:Common.Games}} odfiltrowane do tego turnieju.

Na karcie gracza otwórz kartę {{label:Home.Personal.Preparation}}, aby porównać jego partie z twoimi plikami repertuaru:
- Wybierz kolor przeciwnika, okres {{label:Databases.OpeningTree.Since}} oraz (przy powiązanych kontach internetowych) {{label:Databases.OpeningTree.OverTheBoard}}, {{label:Databases.OpeningTree.Online}} lub {{label:Databases.Preparation.Both}}. Kliknij {{label:Databases.Preparation.Refresh}}, aby uruchomić porównanie ponownie, albo kliknij {{label:Databases.OpeningTree.Prepare}}, aby otworzyć pozycję początkową na tablicy analizy z kolorem i okresem {{label:Databases.OpeningTree.Since}} z tej karty.
- Zwiększ {{label:Databases.Preparation.MinGames}}, aby ukryć warianty i luki, które przeciwnik grał tylko rzadko; Twój plik zwija te warianty, a trening je pomija.
- Przejrzyj warianty grane przez przeciwnika oraz {{label:Databases.Preparation.GapsTitle}}. Kliknij dowolny wiersz, aby otworzyć swój plik repertuaru w tej pozycji z ukrytymi pozostałymi wariantami pobocznymi; w nagłówku notacji przełączaj się między {{label:Notation.PreparationOpponentLines}} a {{label:Notation.PreparationAllLines}}.
- Kliknij {{label:Databases.Preparation.TrainLines}}, aby rozpocząć sesję treningową na czas dla tych wariantów; twoje odpowiedzi aktualizują zwykły harmonogram powtórek.
- Aby przygotować się na przeciwnika, który ma tylko konto na Lichess lub Chess.com, kliknij {{label:Library.OnlineOpponent}} w [[page:library]], aby wyszukać jego konto, pobrać partie i otworzyć jego kartę od razu na karcie {{label:Home.Personal.Preparation}} (ponowne wpisanie tego samego konta otwiera ją bez kolejnego pobierania).

Na tablicy analizy otwórz {{label:Board.Tabs.Database}}, aby korzystać z eksploratora debiutów:
- Wybierz {{label:Board.Database.LichessAll}} lub {{label:Board.Database.LichessMaster}} w menu źródeł oraz w {{label:Board.Database.CompareWith}} (internetowe eksploratory Lichess wymagają zalogowanego konta Lichess w [[page:accounts]]).
- {{label:Board.Database.Stats}} (statystyki ruchów) wyświetla się u góry, a {{label:Board.Database.Games}} (pasujące partie) na dole; dopóki widoczne są oba obszary, przeciągnij linię podziału między nimi, aby podzielić wysokość. Użyj {{label:Board.Database.HideGames}} lub {{label:Board.Database.ShowGames}}, aby ukryć albo pokazać listę partii, oraz ikony koła zębatego, aby rozwinąć lub zwinąć kontrolki źródeł — obie ikony znajdują się w nagłówku panelu, gdy jest on osobnym kafelkiem, oraz na końcu wiersza źródeł, gdy jest w kartach. Kolumna {{label:Board.Area.Notation}} pokazuje ruchy od pozycji na szachownicy, z następnym ruchem pogrubionym.
- Kliknij {{label:Board.Database.CompareWith}}, aby wyświetlić dwa źródła obok siebie, albo otwórz {{label:Board.Database.Local.Position}}, aby przełączać między wyszukiwaniem pozycji {{label:Board.Database.Local.Exact}} i {{label:Board.Database.Local.Partial}} (w tym {{label:Board.Database.Local.SimilarStructure}} do wyszukiwania struktury pionowej oraz {{label:Fen.Empty}} dla własnych układów).
- Możesz też wyświetlić {{label:Board.Tabs.Database}} jako osobny obszar na szachownicy analizy i użyć {{label:Board.Area.ReturnToTabs}}, aby przywrócić ją do kart.
- Gdy {{label:Databases.OpeningTree.Prepare}} otwiera tablicę dla gracza z bazy danych, eksplorator zaczyna od twojej bazy odniesienia jako kolejnej kolumny obok partii przeciwnika; kliknij {{label:Board.Database.RemoveReference}}, aby ukryć kolumnę, lub {{label:Board.Database.AddColumn}}, aby dodać następną.
