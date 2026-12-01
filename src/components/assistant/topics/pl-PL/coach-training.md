---
id: coach-training
title: Coach: twój trening
summary: Prowadź własny plan treningowy, materiały do nauki, notatki z sesji w minutach oraz cotygodniowe i comiesięczne podsumowania w Studio — lokalnie i według własnych zasad.
source: 5ede6672bea14a80
---

Otwórz [[page:coach]] ({{label:SideBar.Coach}}) i przejdź do [[page:coach-training]] ({{label:Coach.Section.Training}}), aby trzymać w jednym miejscu plan treningowy, materiały, notatki z sesji i podsumowania. Wszystko działa tu bez połączenia AI, nic nie jest obowiązkowe i nic nie opuszcza tego komputera, chyba że planujesz z Trenerem.

Dopóki nie ma planu, {{label:Coach.Section.Training}} pyta, jak chcesz ułożyć swój plan:
- {{label:Coach.Training.Setup.PlanWithCoach}}: widoczne, gdy osobisty Trener jest włączony. Otwiera Trenera w panelu bocznym i w bieżącej rozmowie prosi go o pomoc w ułożeniu planu treningowego. Plan zaproponowany przez Trenera zostaje zapisany dopiero wtedy, gdy zapiszesz go w edytorze planu.
- {{label:Coach.Training.Setup.StartFromTemplate}}: wpisz, ile godzin tygodniowo (od 1 do 40) chcesz trenować, i wybierz {{label:Coach.Training.Setup.UseTemplate}}. Prosty szablon dzieli godziny w proporcji 3:3:2:2 na cztery obszary (gra i analiza własnych partii, taktyka i liczenie, debiuty oraz końcówki i strategia), z trzema pytaniami tygodniowymi i trzema miesięcznymi. Nic o Tobie nie wie; zmień, co chcesz, przed zapisem.
- {{label:Coach.Training.Setup.HavePlan}}: otwiera pusty edytor planu, aby wpisać własną strukturę od zera.
- {{label:Coach.Training.Setup.NotNow}}: na razie pomija konfigurację i zapamiętuje wybór; do tego samego pytania wrócisz w każdej chwili przez {{label:Coach.Training.Plan.StartPlan}} w {{label:Coach.Training.Tab.Plan}}.

Bez osobistego Trenera wiersz pod opcjami prowadzi do {{label:Coach.Training.Setup.OpenAiSettings}}, gdzie możesz połączyć Trenera.

Sekcja ma cztery widoki oraz przycisk {{label:Coach.Training.Action.LogSession}} w nagłówku:
- {{label:Coach.Training.Tab.Week}}: pokazuje bieżący tydzień (zaczynający się od dnia ustawionego w planie, domyślnie poniedziałku), strzałki do przechodzenia do wcześniejszych i późniejszych tygodni, paski zapisanych minut obok opcjonalnego celu tygodniowego każdego obszaru, minuty bez obszaru, sumę i liczbę sesji oraz notatki z sesji w tym tygodniu, od najnowszych. Nie ma tu rankingów, wyników ani serii.
- {{label:Coach.Training.Tab.Plan}}: pokazuje twój cel, dowolną notatkę (miejsce na własne zasady, np. dni odpoczynku — Studio nie prowadzi grafiku dni tygodnia), pierwszy dzień tygodnia, obszary z opcjonalnymi celami tygodniowymi oraz pytania do podsumowań tygodniowych i miesięcznych. Kliknij {{label:Coach.Notebook.Action.Edit}}, aby cokolwiek zmienić; zmiana nazwy obszaru zachowuje jego sesje, a usunięcie pozostawia je bez obszaru.
- {{label:Coach.Training.Tab.Materials}}: zawiera listę książek, kursów, zbiorów zadań lub innych materiałów z opcjonalnym rodzajem, obszarem, miejscem i notatką. Adresy internetowe otwierają się w przeglądarce po kliknięciu; opisy półek czy inne miejsca pozostają zwykłym tekstem. Użyj {{label:Coach.Training.Materials.Finish}}, aby oznaczyć materiał jako ukończony, włącz {{label:Coach.Training.Materials.ShowFinished}}, by zobaczyć ukończone, i kliknij {{label:Coach.Training.Materials.Reopen}}, aby go przywrócić.
- {{label:Coach.Training.Tab.Reviews}}: pokazuje proponowane podsumowania oraz zapisane podsumowania tygodniowe i miesięczne, od najnowszych.

Materiał może mieć jeden plik. Gdy osobisty Coach jest włączony, {{label:Coach.Training.Materials.File.Attach}} przy materiale pozwala wybrać dokument Word (.docx), plik tekstowy lub Markdown (.txt, .md), PDF albo plik PGN. Studio czyta plik raz i zachowuje jego tekst w częściach na tym komputerze; sam plik zostaje tam, gdzie jest, a Studio zachowuje tylko jego nazwę, nigdy jego lokalizację. PDF musi zawierać prawdziwy tekst: zeskanowanych stron i obrazów nie da się odczytać, a diagramy są pomijane. Przy załączaniu pliku nic nie jest wysyłane. Gdy pytanie tego wymaga, osobisty Coach przegląda części pliku, przeszukuje je i czyta te, których potrzebuje; tylko te części trafiają do twojego dostawcy AI, razem z nazwą pliku. {{label:Coach.Training.Materials.File.Replace}} wczytuje inny plik w jego miejsce, a {{label:Coach.Training.Materials.File.Remove}} usuwa zachowany tekst. Zachowany tekst nie jest częścią eksportu ani kopii zapasowych notatnika; eksport podaje nazwę pliku.

Kliknij {{label:Coach.Training.Action.LogSession}} z dowolnego miejsca w {{label:Coach.Section.Training}}, aby ręcznie zapisać sesję w minutach — niezależnie od tego, czy odbyła się w Studio, z książką czy przy szachownicy. Wybierz datę (domyślnie dzisiaj), minuty, opcjonalny obszar, opcjonalny nieukończony materiał oraz notatkę; później możesz je edytować i usuwać.

Podsumowania tygodniowe i miesięczne są proponowane, nigdy narzucane:
- Po otwarciu [[page:coach]] Studio sprawdza, czy ostatni zakończony tydzień lub ostatni zakończony miesiąc kalendarzowy nie został jeszcze podsumowany ani pominięty oraz czy istnieje plan albo zapisano sesję w tym okresie. Proponowany jest wyłącznie ostatni zakończony okres, nigdy zaległości, i nic nie pojawia się poza [[page:coach]].
- Wybierz {{label:Coach.Training.Review.Skip}}, aby odrzucić propozycję bez pisania podsumowania, lub otwórz podsumowanie, aby zobaczyć trzy bloki faktów obok swoich pytań: {{label:Coach.Training.Review.Facts.Training}} (zapisane minuty względem celów), {{label:Coach.Training.Review.Facts.OwnGames}} (liczba przejrzanych partii i błędy według rodzaju z lokalnej pamięci podręcznej) oraz {{label:Coach.Training.Review.Facts.GameNotes}} (liczba notatek, wnioski według kategorii oraz zasady przestrzegane i złamane).
- Podsumowania miesięczne obejmują także {{label:Coach.Training.Review.RatingsTitle}}, gdzie ręcznie wpisujesz dowolne linie rankingów (np. szybkie lub klasyczne), a obok pokazują się etykiety i do sześciu wcześniejszych wartości z poprzednich miesięcy. Pozostaw wartość pustą, aby pominąć linię przy zapisie.
- Podsumowania zachowują zapisane fakty w takiej postaci, w jakiej były pokazane; późniejsza edycja aktualizuje odpowiedzi i rankingi bez nadpisywania faktów, a {{label:Common.Delete}} pyta raz przed usunięciem podsumowania.

Trening korzysta z tej samej lokalnej bazy danych co [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}). Otwórz {{label:Coach.Notebook.Menu.Label}} w notatniku, aby uruchomić {{label:Coach.Notebook.Menu.Export}} — obejmujący również plan, materiały, notatki z sesji według miesięcy i podsumowania — oraz korzystać z tych samych codziennych kopii zapasowych i opcji odzyskiwania.
