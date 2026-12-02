---
id: repertoires
title: Repertuary debiutowe
summary: Utwórz repertuar, prowadź go jako pliki lub jako jedno drzewo, importuj i dodawaj warianty, nazywaj pozycje i pracuj nad jedną częścią, buduj pokrycie względem bazy odniesienia, ćwicz z powtórkami interwałowymi, zachowuj kilka własnych odpowiedzi w jednej pozycji oraz śledź otwarte warianty, transpozycje i oznaczenia do sprawdzenia.
source: 9f6c355cc196d048
---

Repertuary to pliki PGN typu Repertuar, które dodają do tablicy analizy kartę {{label:Board.Tabs.Practice}}.

Aby utworzyć repertuar, otwórz [[page:new-tab]] i kliknij {{label:Home.Card.NewRepertoire.Title}} (albo utwórz plik repertuaru w [[page:library]]). Wpisz {{label:Common.Name}}, wybierz {{label:Common.WHITE}} lub {{label:Common.BLACK}}, opcjonalnie wskaż lub wklej PGN w sekcji {{label:Home.Card.NewRepertoire.FromPgn}} i kliknij {{label:Common.Create}}. Możesz też zaimportować PGN w oknie {{label:Home.Card.ImportGame.Title}} z zaznaczoną opcją {{label:Import.SaveToCollection}} i typem pliku {{label:Files.FileType.Repertoire}}.

Buduj swój repertuar w {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}}:
- Kliknij {{label:Board.Practice.Build.ImportPgn}}, aby scalić plik PGN lub wklejone partie z otwartym repertuarem (działa z bazą odniesienia lub bez niej).
- Ustaw {{label:Databases.Settings.ReferenceDatabase}} w [[page:library]], aby kreator mógł pokazywać częstość ruchów i pokrycie.
- W pustym repertuarze możesz zacząć od jednego z wbudowanych szablonów {{label:Board.Practice.Build.Presets}} lub wprowadzić ruchy na szachownicy.
- Oznacz pozycję startową swojego repertuaru za pomocą {{label:Board.Practice.Build.SetAsStart}} (lub kliknij prawym przyciskiem ruch w notacji i wybierz {{label:Menu.MarkAsStart}}). Trening obejmuje wtedy tylko warianty poniżej tej pozycji. Repertuar prowadzony jako jedno drzewo nie pyta o pozycję startową: mieści cały twój repertuar, a {{label:Board.Practice.Build.TrainPart}} trenuje zamiast tego jedną jego część.
- Klikaj ruchy w {{label:Board.Practice.Build.OpponentMoves}} lub {{label:Board.Practice.Build.YourResponse}}, aby dodawać lub śledzić warianty. Użyj {{label:Board.Practice.Build.NextGap}} i {{label:Board.Practice.Build.BiggestGap}}, aby przechodzić do niepokrytych odpowiedzi przeciwnika powyżej minimalnej liczby partii ustawionej w [[setting:repertoire-depth]].

Ćwicz swój repertuar w {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}}:
- Kliknij {{label:Board.Practice.StartPractice}}, aby powtarzać zaległe i nowe pozycje metodą powtórek interwałowych, lub {{label:Board.Practice.PracticeFullRepertoire}}, aby przećwiczyć każdą pozycję z repertuaru.
- Zagraj przygotowany ruch na szachownicy. Jeśli utkniesz po błędnym ruchu, kliknij {{label:Board.Practice.ShowMove}}.
- Przeglądaj wszystkie karty przez {{label:Board.Practice.ShowAll}}, historię przez {{label:Board.Practice.ShowLogs}} albo wyzeruj postępy przyciskiem {{label:Common.Reset}}.
- Repertuary z kartami do powtórki pojawiają się także w {{label:Home.Library.Due}} na stronie [[page:new-tab]].
- Skonfiguruj ocenianie powtórek interwałowych i limity nowych kart w [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

W notacji na tablicy analizy:
- Odgałęzienie o długości zaledwie jednego ruchu ma przerywaną ramkę jako {{label:Notation.OpenVariation}}, co pomaga wychwycić niedokończone warianty. Naciśnij skrót {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}}, aby przejść do kolejnego.
- Gdy pozycja występuje w innej gałęzi tego samego repertuaru, obok ruchu pojawia się ikona {{label:Notation.Transposition}}; kliknij ją, aby przeskoczyć do tamtej gałęzi.
- Gdy zaimportowany plik PGN zawiera inną odpowiedź po twojej stronie, zaimportowany ruch jest dopisywany jako wariant i oznaczany jako {{label:Notation.ReviewMove}}. Zachowaj go (zobacz niżej) albo kliknij ruch prawym przyciskiem i wybierz {{label:Menu.MarkAsReviewed}}, aby usunąć oznaczenie.

Kilka własnych odpowiedzi:
- Repertuar często zawiera więcej niż jedną twoją odpowiedź w danej pozycji, na przykład dwie przygotowane odpowiedzi, aby przeciwnicy nie mogli przygotować się pod jedną. To normalne. Trening pyta o ruch główny (pierwszy), a ponadto akceptuje każdy ruch, który zachowasz obok niego.
- Wiersz statystyk drzewa pokazuje, w ilu pozycjach masz kilka swoich odpowiedzi i ilu z tych odpowiedzi trening jeszcze nie akceptuje. Kliknij tę liczbę, aby przejść do kolejnego takiego ruchu. Gdy kursor jest na nim ustawiony, {{label:TreeStats.KeepThisMove}} go zachowuje; „Zachowaj wszystkie” zachowuje każdy taki ruch w części, na którą patrzysz (części pokazanej przez {{label:Notation.Focus.ShowLinesFromHere}}, w przeciwnym razie w całym repertuarze), w jednym kroku, który możesz cofnąć.
- Możesz także kliknąć odpowiedź prawym przyciskiem i wybrać {{label:Notation.KeepBoth}}; {{label:Notation.StopKeepingBoth}} cofa tę decyzję.
- Odpowiedź oznaczona przez ciebie jako błąd (?, ?? lub ?!) to wariant typu „dlaczego nie ten ruch”: nigdy nie jest tu zliczana i nigdy nie jest dla ciebie zachowywana.
- Trening pyta o pozycję tam, gdzie pojawia się ona w repertuarze po raz pierwszy. Odpowiedź znajdująca się wyłącznie tam, gdzie ta sama pozycja wraca po innych ruchach, nie jest zliczana, ponieważ trening nigdy tam nie pyta.

Repertuar jako jedno drzewo:
- Repertuar można prowadzić na dwa sposoby: jako pliki z rozdziałami (jedna partia na rozdział) lub jako jedno drzewo w pojedynczym pliku zawierającym każdy wariant, komentarz i oznaczenie. Na szachownicy oba działają tak samo: ćwiczenia, pokrycie, przygotowanie pod przeciwnika i Coach czytają je jednakowo.
- Aby utworzyć jedno drzewo ze swoich plików, otwórz [[page:library]], zaznacz folder z plikami (albo nie zaznaczaj nic, aby użyć plików bezpośrednio w Bibliotece) i kliknij {{label:Repertoire.Combine.Action}}. Zaznacz pliki, nadaj nowemu repertuarowi nazwę i kolor, a następnie kliknij {{label:Repertoire.Combine.Submit}}.
- Łączenie tworzy nowy plik. Twoje oryginalne pliki nie są zmieniane, przenoszone ani usuwane, a oba formaty istnieją obok siebie.
- Nic nie utrzymuje ich w zgodności: zmiana w połączonym repertuarze nie trafia do plików, a zmiana w pliku nie trafia do połączonego repertuaru. Połączonego repertuaru nie można podzielić z powrotem na pliki.
- Drzewo zaczyna się od pozycji wyjściowej. Rozdziały drugiego koloru są pomijane; rozdział zaczynający się od innej pozycji jest podpinany tam, gdzie ta pozycja występuje, albo zgłaszany jako nieumieszczony.
- Tytuły rozdziałów i nazwy plików stają się nazwami pozycji (zobacz niżej). Tytuł rozdziału trafia na ruch, którym ten rozdział odłącza się od pozostałych rozdziałów, raz dla wszystkich rozdziałów o tym samym tytule. Nazwa pliku trafia na pozycję wspólną dla jego rozdziałów, ale nigdy na pozycję, przez którą przechodzą też rozdziały innego pliku, np. 1. e4; tekst, od którego zaczynają się wszystkie nazwy plików („Białe_”), jest pomijany. Nazwy to pierwsza propozycja: możesz je dowolnie zmienić lub usunąć.
- Komentarz rozdziału sprzed jego pierwszego ruchu trafia na pozycję nazwaną od tego rozdziału, a nie na początek całego drzewa.
- Postęp ćwiczeń jest przenoszony: każda pozycja zachowuje harmonogram kopii powtarzanej najpóźniej. Historia powtórek nie jest kopiowana. Dopóki istnieją też stare pliki, trening i przygotowanie liczą te pozycje podwójnie, aż sam usuniesz stare pliki.
- Gdy dwa pliki zawierają różne twoje odpowiedzi w tej samej pozycji, obie zostają, a odpowiedź trenowana przez plik jest zachowywana, więc trening akceptuje każdą z nich jak dotąd. Odpowiedź, która w swoim pliku była tylko wariantem pobocznym, pozostaje wariantem pobocznym tak jak była. Łączenie niczego nie oznacza do przejrzenia.
- Raport końcowy wymienia połączone rozdziały, warianty, zachowane odpowiedzi, pozycje z kilkoma odpowiedziami, utworzone nazwy, rozdziały pominięte lub nieumieszczone oraz przeniesiony postęp.
- Repertuar prowadzony jako jedno drzewo nie przyjmuje drugiej partii: jego szachownica nie oferuje {{label:Board.Action.AddGame}}, a {{label:Databases.NewGame}} lub {{label:Board.Database.Save}} do jego pliku są odrzucane. W [[page:library]] jego karta wymienia nazwane pozycje; kliknij jedną z nich, aby otworzyć drzewo w tym miejscu.

Aby przenieść warianty do repertuaru z dowolnej szachownicy analizy, wybierz {{label:Repertoire.AddLines.Action}} z menu {{label:Board.Action.More}} szachownicy. Wybierz repertuar oraz — w przypadku repertuaru z rozdziałami — rozdział. Ruchy, komentarze i oznaczenia z szachownicy są scalane, a twoja odpowiedź różniąca się od repertuaru jest oznaczana do przejrzenia, ponieważ nie wskazałeś jeszcze, że tu należy; zachowaj ją za pomocą {{label:TreeStats.KeepThisMove}} lub {{label:Notation.KeepBoth}}. Nic nie zostaje zapisane, dopóki otwarta karta tej partii repertuaru ma niezapisane zmiany lub konflikt, gdy pozycja wyjściowa szachownicy nie występuje w repertuarze albo gdy nie ma nic nowego; jeśli repertuar zmieni się w trakcie dodawania wariantów, nic nie zostanie zapisane i możesz spróbować ponownie. Otwarta karta repertuaru bez niezapisanych zmian sama pokaże nowe warianty.

Nazwane pozycje i jedna część drzewa:
- Kliknij prawym przyciskiem ruch w notacji i wybierz {{label:Notation.Name.NamePosition}}, aby nazwać pozycję, do której prowadzi, na przykład „Najdorf”. {{label:Notation.Name.Rename}} i {{label:Notation.Name.Remove}} zmieniają lub usuwają nazwę.
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} wymienia {{label:Board.Practice.Build.NamedPositions}} w kolejności drzewa wraz z ich wariantami i kartami do powtórki, a lista ruchów pokazuje kolumnę {{label:Board.Practice.Build.Lines}}. Kliknij nazwaną pozycję, aby tam przejść i pokazać tylko tę część; {{label:Board.Practice.Build.TrainPart}} w jej menu trenuje tylko tę część.
- Kliknij ruch prawym przyciskiem i wybierz {{label:Notation.Focus.ShowLinesFromHere}}, aby pokazać wyłącznie część poniżej niego: ruchy prowadzące do tego miejsca pojawiają się jako jedna prosta linia z komentarzami, a po niej wszystko poniżej. {{label:Notation.Focus.ShowWhole}} w nagłówku notacji przywraca całe drzewo.
- Gdy w widoku jest ponad 400 ruchów, nazwana pozycja otwiera się zwinięta w jeden wiersz z nazwą i liczbą wariantów; kliknij ten wiersz, aby go rozwinąć.
- Gdy wyświetlana jest jedna część, {{label:Board.Practice.Train}} zlicza i trenuje wyłącznie karty z tej części.

Ograniczenia dużego drzewa:
- Synchronizacja Biblioteki wysyła połączony repertuar jak każdy inny plik. Strona internetowa akceptuje najwyżej 20 000 ruchów na partię, 40 zagnieżdżonych wariantów i 5 MB na plik oraz nie pokazuje nazw pozycji ani zwijania.
- Coach czyta najwyżej około 8 KB repertuaru poniżej pozycji, o którą pytasz. Blisko początku dużego drzewa to tylko wycinek, o czym Coach jest informowany.
- Otwarte drzewo jest też przechowywane w pamięci sesji aplikacji. Drzewo zbliżające się do 100 000 ruchów może przekroczyć tę pamięć; aplikacja wyświetli wtedy ostrzeżenie, a sam plik pozostanie zapisany.
