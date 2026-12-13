---
id: repertoires
title: Repertuary debiutowe
summary: Utwórz repertuar, prowadź go jako pliki lub jako jedno drzewo, importuj i dodawaj warianty, nazywaj pozycje i pracuj nad jedną częścią, buduj pokrycie względem bazy odniesienia, ćwicz z powtórkami interwałowymi, zachowuj kilka własnych odpowiedzi w jednej pozycji oraz śledź otwarte warianty i transpozycje. Listy pokazują warianty pod pozycją i pozycje, w których masz kilka własnych ruchów.
source: c95a59ad3a561ef1
---

Repertuary to pliki PGN typu Repertuar, które dodają do szachownicy analizy karty {{label:Board.Tabs.Repertoire}} i {{label:Board.Tabs.Practice}}. Szachownica repertuaru otwiera się na karcie {{label:Board.Tabs.Repertoire}}.

Aby utworzyć repertuar, otwórz [[page:new-tab]] i kliknij {{label:Home.Card.NewRepertoire.Title}} (albo utwórz plik repertuaru w [[page:library]]). Wpisz {{label:Common.Name}}, wybierz {{label:Common.WHITE}} lub {{label:Common.BLACK}}, opcjonalnie wskaż lub wklej PGN w sekcji {{label:Home.Card.NewRepertoire.FromPgn}} i kliknij {{label:Common.Create}}. Możesz też zaimportować PGN w oknie {{label:Home.Card.ImportGame.Title}} z zaznaczoną opcją {{label:Import.SaveToCollection}} i typem pliku {{label:Files.FileType.Repertoire}}.

Buduj swój repertuar na karcie {{label:Board.Tabs.Repertoire}}:
- Kliknij {{label:Board.Practice.Build.ImportPgn}}, aby scalić plik PGN lub wklejone partie z otwartym repertuarem (działa z bazą odniesienia lub bez niej).
- Ustaw {{label:Databases.Settings.ReferenceDatabase}} w [[page:library]], aby kreator mógł pokazywać częstość ruchów i pokrycie.
- W pustym repertuarze możesz zacząć od jednego z wbudowanych szablonów {{label:Board.Practice.Build.Presets}} lub wprowadzić ruchy na szachownicy.
- Oznacz pozycję startową swojego repertuaru za pomocą {{label:Board.Practice.Build.SetAsStart}} (lub kliknij prawym przyciskiem ruch w notacji i wybierz {{label:Menu.MarkAsStart}}). Trening obejmuje wtedy tylko warianty poniżej tej pozycji. Repertuar prowadzony jako jedno drzewo nie pyta o pozycję startową: mieści cały twój repertuar, a {{label:Board.Practice.Build.TrainPart}} trenuje zamiast tego jedną jego część.
- Tabela wymienia każdy ruch, który twój repertuar zawiera w bieżącej pozycji, twoje i przeciwnika, także przed startem i poza nim: jego nazwę, jeśli prowadzi do nazwanej pozycji, udział, partie i wyniki z bazy referencyjnej, warianty pod nim i {{label:Board.Practice.Build.YourCoverage}}. Pozostałe ruchy z bazy są o jedno kliknięcie pod tabelą. Kliknij ruch swojego repertuaru, aby za nim pójść, albo inny ruch, aby go dodać. Użyj {{label:Board.Practice.Build.NextGap}} i {{label:Board.Practice.Build.BiggestGap}}, aby przejść do niepokrytych odpowiedzi przeciwnika zagranych w co najmniej tylu partiach, ile ustawiono w {{label:Board.Repertoire.Threshold}} w nagłówku tabeli (także w [[setting:repertoire-depth]]).

Ćwicz swój repertuar na karcie {{label:Board.Tabs.Practice}}:
- Kliknij {{label:Board.Practice.StartPractice}}, aby powtarzać zaległe i nowe pozycje metodą powtórek interwałowych, lub {{label:Board.Practice.PracticeFullRepertoire}}, aby przećwiczyć każdą pozycję z repertuaru.
- Zagraj przygotowany ruch na szachownicy. Jeśli utkniesz po błędnym ruchu, kliknij {{label:Board.Practice.ShowMove}}.
- Przeglądaj wszystkie karty przez {{label:Board.Practice.ShowAll}}, historię przez {{label:Board.Practice.ShowLogs}} albo wyzeruj postępy przyciskiem {{label:Common.Reset}}.
- Repertuary z kartami do powtórki pojawiają się także w {{label:Home.Library.Due}} na stronie [[page:new-tab]].
- Skonfiguruj ocenianie powtórek interwałowych i limity nowych kart w [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

W notacji na tablicy analizy:
- Odgałęzienie o długości zaledwie jednego ruchu ma przerywaną ramkę jako {{label:Notation.OpenVariation}}, co pomaga wychwycić niedokończone warianty. Naciśnij skrót {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}}, aby przejść do kolejnego.
- Gdy pozycja występuje w innej gałęzi tego samego repertuaru, obok ruchu pojawia się ikona {{label:Notation.Transposition}}; kliknij ją, aby przeskoczyć do tamtej gałęzi.
- Na końcu wariantu, którego pozycja ma ciąg dalszy w innej gałęzi, klawisz strzałki w prawo prowadzi dalej tam. Dopóki zostajesz w tej gałęzi, klawisz strzałki w lewo wraca na koniec wariantu, z którego przyszedłeś; po kliknięciu w innym miejscu cofa się przez tamtą gałąź.

Kilka własnych odpowiedzi:
Repertuar często zawiera więcej niż jedną własną odpowiedź w pozycji, na przykład dwie przygotowane odpowiedzi, żeby przeciwnik nie mógł przygotować się na jedną. To normalne: w treningu każda własna odpowiedź, którą repertuar zawiera w pozycji, liczy się jako poprawna, a trening idzie dalej od zagranego ruchu. Pozycja, którą widzisz pierwszy raz, uczy pierwszej odpowiedzi. Aby zachować ruch w repertuarze jako wariant, którego nie grasz, oznacz go jako błąd (?, ?? lub ?!): trening liczy go wtedy jako zły i nigdy o niego nie pyta.

Listy w drzewie:
- {{label:Board.Repertoire.Lines.Open}} pod tabelą na karcie {{label:Board.Tabs.Repertoire}} wyświetla każdy wariant pod bieżącą pozycją, jeden w wierszu: jego ruchy numerowane od tego miejsca, najgłębszą nazwę w wariancie i liczbę ruchów. Znak transpozycji oznacza wariant zapisany w innej kolejności ruchów albo kontynuowany w innym miejscu drzewa. Kliknij dwukrotnie wariant lub naciśnij Enter, aby otworzyć go na nowej szachownicy analizy; zmiany tam nie zmieniają repertuaru.
- Klikaj warianty, aby je zaznaczyć (Shift+klik dla zakresu albo {{label:Board.Repertoire.Lines.SelectAll}}), i usuń je razem. Potwierdzenie podaje, ile wariantów i ruchów zostanie usuniętych; {{label:Settings.Keybinds.Actions.UNDO}} (`Ctrl/Cmd+Z`) je przywraca. W ten sposób usuniesz też partie wzorcowe lub inne warianty, których nie chcesz w drzewie.
- {{label:Board.Repertoire.Replies.Open}} wyświetla pozycje, w których twój repertuar ma więcej niż jeden twój ruch; ruchy oznaczone ?, ?? lub ?! się nie liczą. Kliknij pozycję lub jeden z jej ruchów, aby tam przejść; lista pozostaje otwarta, więc możesz zmienić lub usunąć ruch w notacji i kontynuować. {{label:Board.Repertoire.Replies.Confirm}} tylko ukrywa wpis na tej liście: twój plik i trening pozostają bez zmian, a wpis pojawi się ponownie, gdy zmienią się jego ruchy. Lista pojawia się tylko wtedy, gdy ją otworzysz, i niczego nie liczy gdzie indziej.

Repertuar jako jedno drzewo:
- Repertuar można prowadzić na dwa sposoby: jako pliki z rozdziałami (jedna partia na rozdział) lub jako jedno drzewo w pojedynczym pliku zawierającym każdy wariant, komentarz i oznaczenie. Na szachownicy oba działają tak samo: ćwiczenia, pokrycie, przygotowanie pod przeciwnika i Coach czytają je jednakowo.
- Aby utworzyć jedno drzewo ze swoich plików, otwórz [[page:library]], zaznacz folder z plikami (albo nie zaznaczaj nic, aby użyć plików bezpośrednio w Bibliotece) i kliknij {{label:Repertoire.Combine.Action}}. Zaznacz pliki, nadaj nowemu repertuarowi nazwę i kolor, a następnie kliknij {{label:Repertoire.Combine.Submit}}.
- Łączenie tworzy nowy plik. Twoje oryginalne pliki nie są zmieniane, przenoszone ani usuwane, a oba formaty istnieją obok siebie.
- Nic nie utrzymuje ich w zgodności: zmiana w połączonym repertuarze nie trafia do plików, a zmiana w pliku nie trafia do połączonego repertuaru. Połączonego repertuaru nie można podzielić z powrotem na pliki.
- Drzewo zaczyna się od pozycji wyjściowej. Rozdziały drugiego koloru są pomijane; rozdział zaczynający się od innej pozycji jest podpinany tam, gdzie ta pozycja występuje, albo zgłaszany jako nieumieszczony.
- Tytuły rozdziałów i nazwy plików stają się nazwami pozycji (zobacz niżej). Tytuł rozdziału trafia na ruch, którym ten rozdział odłącza się od pozostałych rozdziałów, raz dla wszystkich rozdziałów o tym samym tytule. Nazwa pliku trafia na pozycję wspólną dla jego rozdziałów, ale nigdy na pozycję, przez którą przechodzą też rozdziały innego pliku, np. 1. e4; tekst, od którego zaczynają się wszystkie nazwy plików („Białe_”), jest pomijany. Nazwy to pierwsza propozycja: możesz je dowolnie zmienić lub usunąć.
- Komentarz rozdziału sprzed jego pierwszego ruchu trafia na pozycję nazwaną od tego rozdziału, a nie na początek całego drzewa.
- Postęp ćwiczeń jest przenoszony: każda pozycja zachowuje harmonogram kopii powtarzanej najpóźniej. Historia powtórek nie jest kopiowana. Dopóki istnieją też stare pliki, trening i przygotowanie liczą te pozycje podwójnie, aż sam usuniesz stare pliki.
- Gdy dwa pliki grają w tej samej pozycji różne własne odpowiedzi, zostają obie, a trening przyjmuje każdą z nich.
- Raport na końcu podaje liczbę rozdziałów, wariantów i nazwanych pozycji, przeniesiony postęp treningu oraz pominięte lub nieumieszczone rozdziały, jeśli są.
- Repertuar prowadzony jako jedno drzewo nie przyjmuje drugiej partii: jego szachownica nie oferuje {{label:Board.Action.AddGame}}, a {{label:Databases.NewGame}} lub {{label:Board.Database.Save}} do jego pliku są odrzucane. W [[page:library]] jego karta wymienia nazwane pozycje; kliknij jedną z nich, aby otworzyć drzewo w tym miejscu.

Odczyt i edycja w repertuarze prowadzonym jako jedno drzewo:
- Drzewo otwiera się w trybie odczytu, abyś mógł je przeglądać bez wprowadzania zmian. Ruch wykonany na szachownicy lub kliknięty w tabeli podąża za ruchami samego repertuaru. Ruch, którego repertuar nie zawiera, nie zostaje wykonany: powiadomienie nad ruchami podaje jego nazwę i oferuje {{label:Repertoire.Mode.AddThisMove}}, co przełącza w tryb edycji i go dodaje.
- W trybie odczytu notacja pokazuje tylko ruchy od początku do bieżącego ruchu wraz z ich komentarzami. Strzałka w prawo podąża za ruchem granym najczęściej w bazie referencyjnej, gdy tylko karta {{label:Board.Tabs.Repertoire}} wyświetli jej liczby, a w przeciwnym razie za pierwszym ruchem; podczas treningu podąża za kartą.
- Usuwanie ruchu lub wariantów, importowanie PGN, dodawanie wariantów z innej szachownicy, nazywanie pozycji oraz cofanie i ponawianie tych czynności działają także w trybie odczytu. Są one zapisywane od razu, niezależnie od ustawienia automatycznego zapisu; jeśli ten zapis się nie powiedzie, zmiana zostaje cofnięta i pojawia się przyczyna.
- Rysowanie na szachownicy, dodawanie adnotacji, promowanie wariantu i każda inna edycja wymagają trybu edycji: kliknij {{label:Repertoire.Mode.Edit}} w nagłówku notacji albo kliknij ruch prawym przyciskiem i wybierz {{label:Repertoire.Mode.EditLinesFromHere}}, aby edytować część poniżej niego. Tryb edycji pokazuje całe drzewo i działa jak dotąd, włącznie z automatycznym zapisem. {{label:Repertoire.Mode.Done}} zapisuje i wraca do trybu odczytu. Karta otwarta ponownie z niezapisanymi zmianami otwiera się w trybie edycji.

Aby przenieść warianty do repertuaru z dowolnej szachownicy analizy, wybierz {{label:Repertoire.AddLines.Action}} z menu {{label:Board.Action.More}} szachownicy. Wybierz repertuar oraz — w przypadku repertuaru z rozdziałami — rozdział. Ruchy, komentarze i oznaczenia z szachownicy zostają scalone; własna odpowiedź, która różni się od tej z repertuaru, trafia obok niej, nigdy na jej miejsce, a trening przyjmuje obie. Nic nie zostaje zapisane, dopóki otwarta karta tej partii repertuaru ma niezapisane zmiany lub konflikt, gdy pozycja wyjściowa szachownicy nie występuje w repertuarze albo gdy nie ma nic nowego; jeśli repertuar zmieni się w trakcie dodawania wariantów, nic nie zostanie zapisane i możesz spróbować ponownie. Otwarta karta repertuaru bez niezapisanych zmian sama pokaże nowe warianty.

Nazwane pozycje i jedna część drzewa:
- Kliknij prawym przyciskiem ruch w notacji i wybierz {{label:Notation.Name.NamePosition}}, aby nazwać pozycję, do której prowadzi, na przykład „Najdorf”. {{label:Notation.Name.Rename}} i {{label:Notation.Name.Remove}} zmieniają lub usuwają nazwę.
- Karta {{label:Board.Tabs.Repertoire}} wymienia {{label:Board.Practice.Build.NamedPositions}} w kolejności drzewa z ich wariantami i zaległymi kartami, a tabela pokazuje kolumnę {{label:Board.Practice.Build.Lines}}. Kliknij nazwaną pozycję, aby do niej przejść i pokazać tylko tę część; {{label:Board.Practice.Build.TrainPart}} w jej menu otwiera {{label:Board.Tabs.Practice}} i ćwiczy tylko tę część.
- Nazwana pozycja, nad którą w jej własnych ruchach nie ma nazwanej pozycji, jest wymieniona pod nazwaną częścią, której wariant przechodzi w nią. Nazwa dodana po przejściu przez transpozycję zostaje więc przy debiucie, z którego przyszedłeś.
- W trybie edycji kliknij ruch prawym przyciskiem i wybierz {{label:Notation.Focus.ShowLinesFromHere}}, aby pokazać wyłącznie część poniżej niego: ruchy prowadzące do tego miejsca pojawiają się jako jedna prosta linia z komentarzami, a po niej wszystko poniżej. {{label:Notation.Focus.ShowWhole}} w nagłówku notacji przywraca całe drzewo.
- Gdy w widoku jest ponad 400 ruchów, nazwana pozycja otwiera się zwinięta w jeden wiersz z nazwą i liczbą wariantów; kliknij ten wiersz, aby go rozwinąć.
- {{label:Notation.CollapseAll}} w nagłówku notacji ponownie zwija wszystkie nazwane pozycje i przewija listę na początek, więc widzisz krótką listę swoich debiutów. Szachownica zostaje tam, gdzie jest, dopóki nie przejdziesz do innego ruchu; warianty boczne zostają bez zmian.
- Nad ruchami, w jednej linii, stoją nazwy twoich nazwanych pozycji na drodze do bieżącego ruchu, najpierw najbardziej zewnętrzna, na przykład „Caro-Kann › Wariant zaawansowany”, a po nich książkowa nazwa debiutu. Kliknij nazwę, aby wrócić do tej pozycji; jej nagłówek się rozwinie. Jeśli na drodze nie ma nazwanej pozycji, linia pokazuje tylko nazwę książkową.
- Drzewo debiutowe bieżącej pozycji to tabela na karcie {{label:Board.Tabs.Repertoire}}. Ruch oznaczony znakiem przestawienia ruchów znajduje się tam, gdzie pozycja powstaje w innej kolejności ruchów; kliknięcie prowadzi tam. Aby mieć tabelę obok notacji, wyciągnij kartę z paska jako osobny obszar.
- Gdy pokazana jest jedna część, {{label:Board.Tabs.Practice}} liczy i ćwiczy tylko karty tej części.

Ograniczenia dużego drzewa:
- Synchronizacja Biblioteki wysyła połączony repertuar jak każdy inny plik. Strona internetowa akceptuje najwyżej 20 000 ruchów na partię, 40 zagnieżdżonych wariantów i 5 MB na plik oraz nie pokazuje nazw pozycji ani zwijania.
- Coach czyta najwyżej około 8 KB repertuaru poniżej pozycji, o którą pytasz. Blisko początku dużego drzewa to tylko wycinek, o czym Coach jest informowany.
- Otwarte drzewo jest też przechowywane w pamięci sesji aplikacji. Drzewo zbliżające się do 100 000 ruchów może przekroczyć tę pamięć; aplikacja wyświetli wtedy ostrzeżenie, a sam plik pozostanie zapisany.
