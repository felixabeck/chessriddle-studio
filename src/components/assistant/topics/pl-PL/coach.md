---
id: coach
title: Trener: Twoje partie i wnioski
summary: Automatycznie analizuj własne partie w tle za pomocą lokalnego silnika, śledź przekrojowe wnioski i otwieraj zapisane analizy bez ponownego liczenia.
source: 3f71943342a1c917
---

Otwórz [[page:coach]] ({{label:SideBar.Coach}}) z przypiętego łącza w nagłówku, aby przeglądać własne partie i śledzić powtarzające się wzorce. Przegląd działa lokalnie z Twoim własnym silnikiem szachowym, a Twoje partie i przeglądy zostają na tym komputerze. Coś trafia do dostawcy AI tylko wtedy, gdy używasz połączenia AI. Temat „Coach i połączenia AI” podaje, co jest wysyłane.

W mniejszym oknie {{label:Coach.Section.MyGames}} ma trzy karty: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} i {{label:Coach.Games.SetupTab}}. Szerokie okno pokazuje wszystko obok siebie.

W sekcji {{label:Coach.YourGames.Title}} Studio łączy Twoje połączone konta Lichess, Chess.com lub aliasy ze strony [[page:accounts]] z nazwami gracza dodanymi przyciskiem {{label:Coach.YourGames.AddName}}. Kolekcje i bazy danych konta są uwzględniane automatycznie; każdą inną kolekcję lub bazę z biblioteki można włączyć lub wyłączyć jako źródło partii. Partia liczy się jako Twoja, gdy dokładnie jeden z graczy pasuje do jednej z Twoich nazw, a partie bez dopasowania wyświetlają podpowiedź zachęcającą do dodania nazwy.

W sekcji {{label:Coach.Status.Title}} analiza w tle jest domyślnie włączona i sprawdza po jednej partii naraz, gdy Studio jest otwarte:
- Wybierz lokalny silnik szachowy w [[page:engines]] ({{label:SideBar.Engines}}), jeśli żaden nie jest jeszcze zainstalowany.
- Analiza w tle zatrzymuje się automatycznie na czas tworzenia ręcznego raportu partii. Możesz też w każdej chwili użyć przycisków {{label:Coach.Status.Pause}} i {{label:Coach.Status.Resume}}.
- Automatyczne sprawdzanie możesz wyłączyć przełącznikiem [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}) tutaj lub w [[settings-category:analysis]].
- Domyślnie Studio analizuje partie z ostatnich 12 miesięcy, zaczynając od najnowszych. Włącz [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}), aby uwzględnić także starsze partie.
- [[setting:background-review-strength]] określa, jak długo silnik liczy każdą pozycję: {{label:Settings.BackgroundReview.Strength.Quick}} lub {{label:Settings.BackgroundReview.Strength.Own}}, czyli z limitem wybranym ostatnio dla raportu. Dotyczy partii analizowanych od tej chwili; silniejsza analiza trwa dłużej.

Trener może sprawdzić Twój repertuar z ChessDB, publiczną bazą ocenionych pozycji. Poproś go o to i powiedz, który repertuar ma sprawdzić i od jakiej straty posunięcie ma dla Ciebie znaczenie. Studio pyta wtedy ChessDB w tle o każdą pozycję, w której jesteś na posunięciu, mniej więcej jedną na sekundę. Za pierwszym razem pokazuje, co jest wysyłane, i nic nie jest wysyłane przed Twoją zgodą. Wiersz w panelu Trenera i na tej stronie pokazuje postęp sprawdzania, z przyciskami {{label:Coach.Status.Pause}} i {{label:Common.Stop}}. Potem zapytaj Trenera, co znalazł: podaje posunięcia z odnośnikami do pozycji i może zlecić Twojemu silnikowi obejrzenie poważnych przypadków. Powiedz mu, które posunięcia grasz celowo: wracają tylko wtedy, gdy ich ocena wyraźnie się pogorszy.

Trener może na każdej stronie zlecić Twojemu silnikowi obejrzenie dowolnej pozycji. Może też samodzielnie wykonać duże zadanie, na przykład przetłumaczyć komentarze całego repertuaru, dodać objaśnienia albo dodać warianty do wielu partii. Poproś o to na czacie i powiedz, o które rozdziały lub partie chodzi. Trener rozpoczyna wtedy zlecenie: dopóki Studio jest otwarte, opracowuje w tle jeden rozdział lub jedną partię po drugiej i nie musisz prosić go o kontynuację. Zlecenie zmienia tylko te rozdziały i partie, tylko w taki sposób, o jaki prosisz, i nigdy rozegranych posunięć. Wiersz w panelu Trenera i na tej stronie pokazuje postęp, z przyciskami {{label:Coach.Status.Pause}}, {{label:Coach.Status.Resume}} i {{label:Common.Stop}}. Po ponownym uruchomieniu zlecenie trwa dalej. Rozdział lub partia z niezapisanymi zmianami czeka, aż je zapiszesz, a Twoje własne użycie silnika ma pierwszeństwo. Gdy limit Twojego planu AI zostanie osiągnięty, zlecenie wstrzymuje się i zapamiętuje swoje miejsce. Na końcu wiersz pokazuje, co pominięto. Gdy zlecenie jest wstrzymane lub zakończone, {{label:Coach.Notebook.Changes.Action.UndoAll}} cofa jego zmiany, z wyjątkiem rozdziałów i partii zmienionych od tego czasu ponownie.

W sekcji {{label:Coach.Insights.Title}} możesz filtrować według zakresu (ostatnie 30 partii, ostatnie 100 partii lub ostatnie 12 miesięcy), tempa gry i koloru, aby zobaczyć:
- Ogólną dokładność oraz dokładność według fazy partii (debiut, gra środkowa, końcówka).
- Średnią liczbę błędów na partię według rodzaju i fazy.
- Udział partii z czasami zegara, partii z niedoczasem oraz błędów popełnionych w niedoczasie.
- Jak często to Ty jako pierwszy odchodziłeś od swojego repertuaru oraz najczęstsze miejsca odejścia. Kliknij miejsce odejścia, aby pokazać tę pozycję w repertuarze albo otworzyć jedną z partii, które w tym miejscu od niego odeszły. Szachownica pokazuje pozycję przed ruchem odejścia.

Liczby pojawiają się po przeanalizowaniu co najmniej 5 pasujących partii, a zmiany względem poprzedniego okresu są widoczne, gdy oba okresy mają wystarczającą liczbę partii. Rankingi, odsetki zwycięstw ani wyniki partii nie są tu wyświetlane.

W sekcji {{label:Coach.Games.Title}} Studio pokazuje do 50 najnowszych przeanalizowanych partii. Kliknij dowolny wiersz, aby otworzyć partię na szachownicy analizy z kartą {{label:Board.Analysis.Report}} na wierzchu.

Gdy otwierasz partię, której posunięcia pasują do zapisanej analizy, analiza otwiera się sama, bez ponownego uruchamiania silnika: {{label:Board.Analysis.Report}} ją pokazuje, a jej oceny i znaki posunięć są widoczne w notacji zgodnie z twoim wyborem w [[setting:review-marks]]. Jest tylko wyświetlana, nigdy nie zapisywana w partii, a twoje własne znaki pozostają.
