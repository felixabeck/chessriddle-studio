---
id: repertoires
title: Repertuary debiutowe
summary: Utwórz repertuar, prowadź go jako pliki lub jako jedno drzewo, importuj i dodawaj warianty, nazywaj pozycje i pracuj nad jedną częścią, buduj pokrycie względem bazy odniesienia, ćwicz z powtórkami interwałowymi oraz śledź otwarte warianty, podwójne odpowiedzi, transpozycje i oznaczenia do sprawdzenia.
source: d38ecd7d3adbeeaa
---

Repertuary to pliki PGN typu Repertuar, które dodają do tablicy analizy kartę {{label:Board.Tabs.Practice}}.

Aby utworzyć repertuar, otwórz [[page:new-tab]] i kliknij {{label:Home.Card.NewRepertoire.Title}} (albo utwórz plik repertuaru w [[page:library]]). Wpisz {{label:Common.Name}}, wybierz {{label:Common.WHITE}} lub {{label:Common.BLACK}}, opcjonalnie wskaż lub wklej PGN w sekcji {{label:Home.Card.NewRepertoire.FromPgn}} i kliknij {{label:Common.Create}}. Możesz też zaimportować PGN w oknie {{label:Home.Card.ImportGame.Title}} z zaznaczoną opcją {{label:Import.SaveToCollection}} i typem pliku {{label:Files.FileType.Repertoire}}.

Buduj swój repertuar w {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}}:
- Kliknij {{label:Board.Practice.Build.ImportPgn}}, aby scalić plik PGN lub wklejone partie z otwartym repertuarem (działa z bazą odniesienia lub bez niej).
- Ustaw {{label:Databases.Settings.ReferenceDatabase}} w [[page:library]], aby kreator mógł pokazywać częstość ruchów i pokrycie.
- W pustym repertuarze możesz zacząć od jednego z wbudowanych szablonów {{label:Board.Practice.Build.Presets}} lub wprowadzić ruchy na szachownicy.
- Oznacz pozycję startową swojego repertuaru za pomocą {{label:Board.Practice.Build.SetAsStart}} (lub kliknij prawym przyciskiem ruch w notacji i wybierz {{label:Menu.MarkAsStart}}).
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
- Gdy zaimportowany plik PGN zawiera inną odpowiedź po twojej stronie, zaimportowany ruch jest dopisywany jako wariant i oznaczany jako {{label:Notation.ReviewMove}}. Kliknij ruch prawym przyciskiem i wybierz {{label:Menu.MarkAsReviewed}}, aby usunąć oznaczenie.
- Gdy ta sama pozycja ma dwie różne twoje odpowiedzi i druga nie jest zachowana, wiersz statystyk drzewa zlicza ją w {{label:TreeStats.DoubleReplies}}; kliknij liczbę, aby przejść do kolejnej. Kliknij prawym przyciskiem drugą odpowiedź i wybierz {{label:Notation.KeepBoth}}, aby zachować oba ruchy: pozycja znika z licznika, a tam, gdzie obie odpowiedzi następują po tym samym ruchu, ćwiczenia uznają każdą z nich za poprawną. {{label:Notation.StopKeepingBoth}} cofa tę decyzję.

Repertuar jako jedno drzewo:
- Repertuar można prowadzić na dwa sposoby: jako pliki z rozdziałami (jedna partia na rozdział) lub jako jedno drzewo w pojedynczym pliku zawierającym każdy wariant, komentarz i oznaczenie. Na szachownicy oba działają tak samo: ćwiczenia, pokrycie, przygotowanie pod przeciwnika i Coach czytają je jednakowo.
- Aby utworzyć jedno drzewo ze swoich plików, otwórz [[page:library]], zaznacz folder z plikami i kliknij {{label:Repertoire.Combine.Action}}. Zaznacz pliki, nadaj nowemu repertuarowi nazwę i kolor, a następnie kliknij {{label:Repertoire.Combine.Submit}}.
- Łączenie tworzy nowy plik. Twoje oryginalne pliki nie są zmieniane, przenoszone ani usuwane, a oba formaty istnieją obok siebie.
- Nic nie utrzymuje ich w zgodności: zmiana w połączonym repertuarze nie trafia do plików, a zmiana w pliku nie trafia do połączonego repertuaru. Połączonego repertuaru nie można podzielić z powrotem na pliki.
- Drzewo zaczyna się od pozycji wyjściowej. Rozdziały drugiego koloru są pomijane; rozdział zaczynający się od innej pozycji jest podpinany tam, gdzie ta pozycja występuje, albo zgłaszany jako nieumieszczony.
- Tytuły rozdziałów i nazwy plików stają się nazwami pozycji (zobacz niżej). To pierwsza propozycja: możesz je dowolnie zmienić lub usunąć.
- Postęp ćwiczeń jest przenoszony: każda pozycja zachowuje harmonogram kopii powtarzanej najpóźniej. Historia powtórek nie jest kopiowana. Dopóki istnieją też stare pliki, trening i przygotowanie liczą te pozycje podwójnie, aż sam usuniesz stare pliki.
- Gdy dwa pliki zawierają różne twoje odpowiedzi w tej samej pozycji, odpowiedź dodana jako druga jest oznaczana do przejrzenia. Rozwiąż to za pomocą {{label:Notation.KeepBoth}} albo usuwając jeden z wariantów; {{label:Menu.MarkAsReviewed}} usuwa tylko samo oznaczenie.
- Raport końcowy wymienia połączone rozdziały, warianty, odpowiedzi oznaczone do przejrzenia, utworzone nazwy, rozdziały pominięte lub nieumieszczone oraz przeniesiony postęp.
- Repertuar prowadzony jako jedno drzewo nie przyjmuje drugiej partii: jego szachownica nie oferuje {{label:Board.Action.AddGame}}, a {{label:Databases.NewGame}} lub {{label:Board.Database.Save}} do jego pliku są odrzucane. W [[page:library]] jego karta wymienia nazwane pozycje; kliknij jedną z nich, aby otworzyć drzewo w tym miejscu.

Aby przenieść warianty do repertuaru z dowolnej szachownicy analizy, wybierz {{label:Repertoire.AddLines.Action}} z menu {{label:Board.Action.More}} szachownicy. Wybierz repertuar oraz — w przypadku repertuaru z rozdziałami — rozdział. Ruchy, komentarze i oznaczenia z szachownicy są scalane, a twoja odpowiedź różniąca się od repertuaru jest oznaczana do przejrzenia. Nic nie zostaje zapisane, dopóki otwarta karta tej partii repertuaru ma niezapisane zmiany lub konflikt, gdy pozycja wyjściowa szachownicy nie występuje w repertuarze albo gdy nie ma nic nowego; jeśli repertuar zmieni się w trakcie dodawania wariantów, nic nie zostanie zapisane i możesz spróbować ponownie. Otwarta karta repertuaru bez niezapisanych zmian sama pokaże nowe warianty.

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
