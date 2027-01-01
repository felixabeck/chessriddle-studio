---
id: engines
title: Silniki szachowe i panel analizy
summary: Instaluj lub dodawaj silniki lokalne i w chmurze, konfiguruj opcje UCI oraz korzystaj z analizy na żywo na szachownicy.
source: 7edcdf42ce9e6e78
---

Zarządzaj swoimi silnikami szachowymi w [[page:engines]] ({{label:SideBar.Engines}}).

Aby dodać silnik, kliknij {{label:Common.AddNew}} w [[page:engines]], aby otworzyć {{label:Engines.Add.Title}}:
- {{label:Common.Download}}: zainstaluj wstępnie skonfigurowany silnik (np. Stockfish) z katalogu za pomocą {{label:Common.Install}}. Maia gra jak człowiek o wybranym przez ciebie rankingu. Leela Chess Zero, dostępna dla Windows, wymaga karty graficznej NVIDIA.
- {{label:Engines.Add.Cloud}}: dodaj internetowe silniki analizy (ChessDB lub Lichess Cloud) za pomocą {{label:Common.Add}}.
- {{label:Engines.Add.FromFile}}: zarejestruj plik wykonywalny silnika UCI znajdujący się już na Twoim komputerze.

Wybierz dowolny silnik w [[page:engines]], aby go skonfigurować. W przypadku silników lokalnych możesz edytować ogólne dane, ustawiać domyślne opcje UCI (takie jak Threads, Hash i MultiPV), dołączać pliki zasobów takie jak bazy końcówek Syzygy, kliknąć {{label:Engines.Settings.Reset}}, aby przywrócić wartości domyślne, {{label:Common.Duplicate}}, aby skopiować konfigurację, lub {{label:Common.Remove}}, aby usunąć silnik. W przypadku silników w chmurze możesz edytować nazwę i {{label:Engines.Settings.NumOfLines}}. Dla każdego silnika możesz w polu {{label:Settings.Drawing.Color}} wybrać kolor jego karty i strzałek na szachownicy, a klikając jego obraz, wybrać inny.

Aby użyć nowszej wersji silnika albo gdy jego plik programu został przeniesiony lub zastąpiony, kliknij {{label:Engines.Upgrade.Title}}: wybierz wersję z katalogu lub kliknij {{label:Engines.Program.ChooseFile}}. Silnik zachowuje wszystkie ustawienia obsługiwane przez nowy program oraz kolor i obraz.

Na tablicy analizy otwórz kartę {{label:Board.Tabs.Analysis}}:
- Kliknij {{label:Board.Analysis.SelectEngines}}, aby wybrać zainstalowane silniki wczytane do panelu, lub {{label:Board.Analysis.ManageEngines}}, aby przejść do [[page:engines]].
- Kliknij {{label:Board.Analysis.EnableEngine}} lub {{label:Board.Analysis.DisableEngine}} na karcie silnika, aby uruchomić lub wstrzymać analizę, albo użyj {{label:Board.Analysis.EnableAllEngines}} w dolnym wierszu.
- Przy pierwszym otwarciu szachownica sama uruchamia silniki zgodnie z [[setting:engine-start]]: domyślnie te, które ostatnio uruchomiłeś ręcznie.
- Kliknij {{label:Board.Analysis.CheckThreat}} (lub naciśnij skrót {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}}), aby przeanalizować groźbę przeciwnika.
- Użyj przełącznika liczby linii na karcie, aby wybrać od 1 do 5 linii, lub kliknij {{label:Board.Analysis.EngineSettings}}, aby dostosować ustawienia karty, takie jak limit przeszukiwania i opcje UCI.
- Przeciągnij kartę silnika za sześciopunktowy uchwyt ({{label:Board.Analysis.ReorderEngine}}), aby zmienić jej kolejność lub wyciągnąć ją na szachownicę jako osobne okno, albo kliknij uchwyt, aby przenieść ją klawiaturą. Kliknij {{label:Board.Area.ReturnToEngines}} lub przeciągnij okno z powrotem nad pasek kart (albo nagłówek {{label:Board.Tabs.Analysis}}), aby je przywrócić. Kliknij nazwę silnika w jego oknie, aby umieścić w tym samym miejscu inny ze swoich silników. Aby wyświetlić silnik na innym ekranie, wybierz {{label:Board.SecondWindow.Move}} w menu jego uchwytu lub w nagłówku jego okna (poszerz wąskie okno, aby zobaczyć przycisk); temat „Tablica analizy, warianty, komentarze i strzałki” opisuje drugie okno.
- Gdy silnik ulegnie awarii, kliknij {{label:Board.Analysis.Logs}} obok {{label:Board.Analysis.RetryEngine}}, aby sprawdzić jego komunikację UCI. W przypadku działającego silnika ten sam przycisk znajduje się w {{label:Board.Analysis.EngineSettings}} na jego karcie.

Steruj strzałkami silnika na szachownicy za pomocą [[setting:arrows]] ({{label:Settings.Arrows}}). Lokalne silniki są przechowywane w katalogu ustawionym w [[setting:engines-directory]].
