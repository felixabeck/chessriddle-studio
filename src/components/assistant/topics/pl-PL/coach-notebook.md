---
id: coach-notebook
title: Trener: Twój notatnik
summary: Zbieraj własne zasady szachowe, lekcje powiązane z pozycją, notatki z nauki i notatki z partii ze zliczaniem błędów w Studio, z codziennymi kopiami zapasowymi i eksportem do Markdown.
source: b9e9cc8b65565b74
---

Otwórz [[page:coach]] ({{label:SideBar.Coach}}) i przejdź do [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}), aby trzymać w jednym miejscu własne zasady gry, lekcje pozycyjne, notatki z nauki i notatki z partii. Notatnik zaczyna pusty, pozostaje na tym komputerze i działa bez połączenia AI.

Notatnik ma cztery karty z licznikami:
- {{label:Coach.Notebook.Tab.Principles}}: reguły i nawyki, którymi chcesz się kierować. Wyróżnij do pięciu zasad w priorytecie przyciskiem z tarczą: zasada w priorytecie pokazuje na karcie wypełnioną tarczę i {{label:Coach.Notebook.Badge.InFocus}}, a karta zostaje na swoim miejscu. Przy wczytaniu listy zasady w priorytecie są pierwsze. Studio zaleca około trzech; zarchiwizowanie zasady usuwa ją z priorytetu. Zasada pokazuje „zachowano w N z M ocenionych partii” w dziesięciu najnowszych notatkach z partii, które ją oceniają.
- {{label:Coach.Notebook.Tab.Lessons}}: kluczowe pozycje z opcjonalnym wariantem posunięć i notatkami. Kliknij {{label:Coach.Notebook.Action.OpenInAnalysis}} na karcie lekcji, aby otworzyć tę pozycję wraz z linią w nowej karcie analizy.
- {{label:Coach.Notebook.Tab.Notes}}: swobodne notatki z nauki, przemyślenia i przypomnienia.
- {{label:Coach.Notebook.Tab.GameNotes}}: podsumowania partii, wnioski do posunięć, oceny zasad oraz zliczanie błędów z Twoich partii.

Kliknij {{label:Coach.Notebook.Action.New}}, aby dodać zasadę, lekcję lub notatkę, albo {{label:Coach.Notebook.Action.Edit}} na karcie, aby ją zmienić:
- Dodaj opcjonalną nazwę grupy, aby uporządkować karty pod nagłówkami grup (wpisy bez grupy są wyświetlane najpierw). Istniejące nazwy grup pojawiają się jako podpowiedzi.
- W lekcji zagraj posunięcia pola {{label:Coach.Notebook.Dialog.LineLabel}} na szachownicy obok pozycji albo wpisz je w polu. {{label:Coach.Notebook.Dialog.TakeBack}} cofa ostatnie posunięcie.
- Pisz notatki zwykłym tekstem z lekkim formatowaniem: akapity, listy `-` i `1.`, `**pogrubienie**`, `*kursywa*` oraz kod w linii w grawisach.
- Użyj pola wyszukiwania, aby filtrować po tytule, notatkach, grupie lub źródle.
- Użyj {{label:Coach.Notebook.Action.Archive}}, aby ukryć nieaktywne wpisy, włącz {{label:Coach.Notebook.ShowArchived}}, aby znów je zobaczyć, i kliknij {{label:Coach.Notebook.Action.Restore}}, aby je przywrócić. {{label:Coach.Notebook.Action.Delete}} pyta raz i usuwa na stałe.

Aby zapisać pozycję bezpośrednio z szachownicy analizy, otwórz {{label:Board.Action.More}} na górnym pasku i wybierz {{label:Board.Action.SavePositionToNotebook}}. Studio wstępnie wypełni wybraną pozycję, orientację szachownicy, do dziesięciu kolejnych posunięć oraz źródło z nagłówków partii bez jej modyfikowania.

Lekcja może zachować obraz swojej pozycji, na przykład zrzut ekranu z książki lub kursu online:
- W oknie lekcji kliknij {{label:Coach.Notebook.Picture.Paste}} (albo naciśnij Ctrl/Cmd+V poza polem tekstowym) lub {{label:Coach.Notebook.Picture.Choose}}, aby wybrać plik JPEG, PNG lub WebP. Studio zapisuje obraz razem z lekcją na tym komputerze, także bez połączenia z AI, a karta lekcji pokazuje go, dopóki lekcja nie ma pozycji. {{label:Coach.Notebook.Picture.Remove}} usuwa go z lekcji.
- Aby samodzielnie ustawić pozycję na szachownicy, kliknij {{label:Coach.Notebook.Dialog.SetUpPosition}}: przeciągaj bierki z boku na szachownicę, przeciągnij bierkę poza szachownicę, aby ją usunąć, wybierz {{label:Coach.Notebook.Dialog.SideToMove}} i kliknij {{label:Coach.Notebook.SetUp.Apply}}. Obraz stoi obok szachownicy, gdy go przepisujesz.
- Z połączeniem z AI kliknij przycisk z nazwą swojego połączenia, aby odczytać pozycję. Jeśli obraz nie pokazuje, kto ma ruch, najpierw wybierz {{label:Coach.Notebook.Dialog.SideToMove}}; odczyt użyje Twojego wyboru. Zanim pierwszy obraz trafi do połączenia, Studio zapyta raz ({{label:Coach.Notebook.Picture.Notice.Title}}).
- Pozycja pojawia się w {{label:Coach.Notebook.Dialog.PositionLabel}}, a {{label:Common.Undo}} przywraca to, co było wcześniej w polu. Popraw źle odczytaną bierkę w tym polu lub za pomocą {{label:Coach.Notebook.Dialog.SetUpPosition}}.

Dzięki połączeniu z AI możesz przenieść do notatnika notatki prowadzone gdzie indziej, na przykład dokument treningowy:
- Otwórz menu {{label:Coach.Notebook.Menu.Label}} i wybierz {{label:Coach.Notebook.Menu.Import}}. Wybierz dokument Word (.docx), plik tekstowy (.txt) lub plik Markdown (.md) albo wklej tekst. Plików PDF nie można importować. Obraz w dokumencie Word staje się w tekście znacznikiem `[picture 1]`, `[picture 2]` itd. i nie jest wysyłany razem z tekstem; podczas importu Studio przechowuje do 200 obrazów z dokumentu jako małe kopie.
- Okno pokazuje rozmiar tekstu i to, w ilu częściach zostanie przeczytany. Nic nie jest wysyłane, zanim nie klikniesz przycisku z nazwą swojego połączenia; wtedy tekst trafia do tego dostawcy część po części. Osobisty Coach musi być włączony dla tego połączenia.
- Model porządkuje twoje notatki na zasady, lekcje i notatki twoimi własnymi słowami i proponuje plan treningowy, gdy notatki opisują, jak trenujesz. Nie dodaje własnych rad. Propozycja, która mówi o szachownicy z obrazu, pokazuje ten obraz; kliknij go, aby go powiększyć.
- Następnie Studio oznacza propozycje, które już są w twoim notatniku, oraz późniejsze kopie propozycji, która w tekście występuje dwa razy; są one na początku wyłączone, a pierwsza kopia pozostaje włączona, chyba że już jest w notatniku. Model oznacza też propozycje, które mówią to samo lub sobie przeczą, podając powód. Kliknij {{label:Coach.Import.SkipCompare}}, aby otworzyć przegląd bez oznaczeń modelu.
- W przeglądzie włącz lub wyłącz każdą propozycję i kliknij {{label:Coach.Import.Review.Edit}}, aby zmienić jej tytuł, notatki, grupę lub rodzaj. Przejrzyj proponowany plan przyciskiem {{label:PersonalCoach.Proposal.Review}}, a w sekcji {{label:Coach.Import.Review.NotImported}} zobacz, co pominięto.
- Aby nadać takiej propozycji pozycję, kliknij na niej przycisk z nazwą swojego połączenia albo odczytaj pozycje wszystkich obrazów naraz przyciskiem nad propozycjami. Dopiero wtedy obraz trafia do tego dostawcy, po jednym; {{label:Common.Stop}} kończy odczytywanie. Odczytana pozycja pojawia się na małej szachownicy obok obrazu. Popraw ją w {{label:Coach.Notebook.Dialog.PositionLabel}}, za pomocą {{label:Coach.Notebook.Dialog.SideToMove}} lub {{label:Coach.Notebook.Dialog.FlipBoard}}, a potem kliknij {{label:Coach.Import.Picture.Use}}: propozycja staje się lekcją, która otwiera się na tej pozycji. {{label:Coach.Import.Picture.NoPosition}} zostawia propozycję bez zmian, a {{label:Coach.Import.Picture.UseAll}} bierze każdą odczytaną pozycję w obecnej postaci. Studio nigdy nie zapisuje obrazu: lekcja zachowuje tylko pozycję.
- {{label:Coach.Import.Save.Button}} zapisuje naraz wszystkie włączone propozycje jako twoje własne wpisy, ze źródłem podającym import, plik (lub wklejony tekst) i datę. Wcześniej nic nie jest zapisywane, a zamknięcie przeglądu wymaga jednego potwierdzenia.

Zapisuj notatkę z partii na szachownicy analizy bez zmieniania samej partii:
- Otwórz {{label:Board.Action.More}} i wybierz {{label:Board.Action.GameNote}}, aby napisać lub zmienić notatkę do otwartej partii.
- Kliknij {{label:Board.Analysis.Report.Note}} przy kluczowym momencie w panelu {{label:Board.Analysis.Report}}, aby dodać wstępnie wypełniony wniosek do tego posunięcia.
- Kliknij prawym przyciskiem posunięcie w linii głównej i wybierz {{label:Coach.Notebook.GameNote.AddTakeaway}}, aby dodać wniosek do tego posunięcia. Posunięcia w wariantach pobocznych nie mają tej pozycji.
- Napisz {{label:Coach.Notebook.GameNote.ConclusionLabel}}, dodaj {{label:Coach.Notebook.GameNote.TakeawaysLabel}} dla posunięć linii głównej lub całej partii wraz z rodzajem błędu i ręcznie oznacz zasady w priorytecie jako {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}} lub {{label:Coach.Notebook.GameNote.NotRated}}.
- Studio zaczyna z czterema domyślnymi rodzajami błędów w języku interfejsu: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} oraz {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Wybierz {{label:Coach.Notebook.GameNote.ManageCategories}} w oknie notatki lub obok zestawienia, aby dodawać, zmieniać nazwy, zmieniać kolejność lub usuwać kategorie; zmiana nazwy zachowuje wszystkie liczby, a usunięcie zachowuje treść wniosku i czyści jego kategorię.
- Notatka z partii jest przypisana do posunięć partii, a nie do pliku czy miejsca w bazie danych. Dwie partie o tych samych posunięciach dzielą jedną notatkę. Jeśli później zmienisz posunięcia partii, zmieniona partia zaczyna bez notatki, a stara notatka zostaje na karcie {{label:Coach.Notebook.Tab.GameNotes}}.

Z połączeniem AI partie, które sam skomentowałeś, mogą stać się notatkami do partii bez ponownego pisania:
- Na karcie {{label:Coach.Notebook.Tab.GameNotes}} kliknij {{label:Coach.GameImport.Entry}} i wybierz źródło swoich partii z {{label:Coach.Section.MyGames}}. Osobisty Coach musi być włączony dla tego połączenia.
- Studio przegląda 2000 najnowszych partii z tego źródła na tym komputerze. Czyta partię tylko wtedy, gdy jest twoja i zawiera co najmniej 40 znaków twoich własnych komentarzy. Partia, która ma już notatkę, jest pomijana; z dwóch partii z tymi samymi ruchami czytana jest tylko nowsza. Gdy cała partia jest zbyt długa do wysłania, idzie jej linia główna z każdym komentarzem w niej, ale bez wariantów; partia, której linia główna jest zbyt długa z komentarzami, jest pomijana, zamiast zostać wysłana bez nich. Okno pokazuje, ile partii przejrzano i dlaczego pominięto partie.
- Nic nie jest wysyłane, zanim klikniesz przycisk z nazwą swojego połączenia. Potem każda partia trafia do tego dostawcy z ruchami, nagłówkami i twoimi komentarzami, jedna partia naraz, najwyżej 200 partii w jednym przebiegu. Kliknij {{label:Coach.GameImport.Stop}}, aby zatrzymać; partie przeczytane do tej pory zostają w przeglądzie.
- Model używa tylko tego, co napisałeś w komentarzach. Pisze wniosek i lekcje twoimi słowami i nie dodaje własnej oceny ani rady. Lekcja dostaje jeden z twoich rodzajów błędów tylko wtedy, gdy twój komentarz jasno go wskazuje. Stare partie nie dostają ocen zasad.
- W {{label:Coach.GameImport.Review.Title}} włącz lub wyłącz każdą proponowaną notatkę i edytuj jej wniosek oraz lekcje. Listy poniżej pokazują, które partie nie zawierały nic do zanotowania, a których nie udało się przeczytać.
- Przycisk zapisu zapisuje naraz wszystkie włączone notatki. Wcześniej nic nie jest zapisywane, istniejąca notatka do partii nigdy nie jest nadpisywana, a zamknięcie przeglądu pyta raz o potwierdzenie. Następny przebieg kontynuuje z partiami, które nie mają jeszcze notatki.

Z połączeniem AI również osobne zestawienie twoich partii, na przykład tabela z jednym wierszem na partię, może stać się notatkami do partii:
- W karcie {{label:Coach.Notebook.Tab.GameNotes}} kliknij {{label:Coach.SheetImport.Entry}}, wybierz źródło swoich partii, a potem plik Word, tekstowy lub Markdown albo wklej tekst.
- Nic nie jest wysyłane, zanim klikniesz przycisk z nazwą połączenia. Potem zestawienie trafia do tego dostawcy część po części. Model tylko przepisuje to, co napisałeś o każdej partii: datę, przeciwnika, kolor i wynik, cały twój tekst o partii jako wniosek oraz wniosek przy każdym ruchu, który wymienia twój tekst.
- Studio odnajduje każdą partię wśród twoich partii na tym komputerze po dacie, przeciwniku, kolorze i wyniku; twoje partie nie są wysyłane. Gdy pasuje kilka partii, wybierasz jedną; wpis bez twojej partii nie jest zapisywany.
- W {{label:Coach.SheetImport.Review.Title}} włączasz lub wyłączasz każdą notatkę i ją edytujesz. Gdy partia ma już notatkę, tekst jest dopisywany pod nią, a przegląd pokazuje wynik. Tekst, który już jest w notatce, nie jest dodawany ponownie, a reszta notatki pozostaje bez zmian.

Korzystaj z karty {{label:Coach.Notebook.Tab.GameNotes}}, aby przeglądać notatki i wyłapywać powtarzające się błędy:
- Szukaj po nazwiskach graczy, podsumowaniu i treści wniosków, edytuj lub usuwaj notatki albo pokaż pozycję wniosku na małej szachownicy.
- Kliknij {{label:Common.OpenGame}}, aby otworzyć kopię zapisanych posunięć w nowej karcie analizy (nie własną partię z komentarzami). Kliknij {{label:Coach.Notebook.Action.OpenInAnalysis}} przy wniosku, aby otworzyć tę kopię dokładnie przy jego posunięciu.
- {{label:Coach.Notebook.Tally.Title}} zlicza wnioski według kategorii dla {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}} lub {{label:Coach.Notebook.Tally.WindowAll}} notatek z partii i rysuje paski obok liczb.

Otwórz menu {{label:Coach.Notebook.Menu.Label}}, aby eksportować lub sprawdzić kopie zapasowe:
- Wybierz {{label:Coach.Notebook.Menu.Export}}, aby zapisać jeden plik Markdown ze wszystkimi aktywnymi wpisami, dodatkiem ze wpisami zarchiwizowanymi oraz notatkami z partii.
- Studio automatycznie tworzy codzienną kopię zapasową przed pierwszą zmianą danego dnia i zachowuje siedem najnowszych kopii. Przed uaktualnieniem formatu notatnika pod notatki z partii Studio zapisuje też osobną kopię (`notebook-before-v2.db3`) w folderze kopii zapasowych. Menu pokazuje datę najnowszej kopii.
- Jeśli plik notatnika zostanie uszkodzony, Studio pozostawia go nietkniętym i oferuje dwie akcje odzyskiwania: przywrócenie najnowszej poprawnej kopii zapasowej albo {{label:Coach.Notebook.Recovery.StartEmpty}}. Obie akcje zachowują uszkodzony plik jako osobną kopię.
