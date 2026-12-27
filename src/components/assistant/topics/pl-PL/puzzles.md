---
id: puzzles
title: Zagadki i trening taktyczny
summary: Rozwiązuj zadania taktyczne w internetowym treningu ChessRiddle lub z lokalnych baz zagadek offline.
source: 2d4ef8ea80d2d71b
---

Aby zacząć rozwiązywać zagadki, otwórz [[page:new-tab]] i kliknij {{label:Home.Card.Puzzle.Title}}.

Gdy dostępny jest trening ChessRiddle, możesz przełączać się między {{label:Puzzle.Source.ChessRiddle}} a {{label:Puzzle.Source.Offline}} za pomocą przełącznika źródła na górze panelu zagadek (lub kliknąć {{label:Puzzle.Source.UseOffline}}, aby od razu przejść do zagadek offline). Przełącznik oferuje też {{label:Puzzle.Source.Lessons}} i jest widoczny nawet wtedy, gdy trening ChessRiddle jest niedostępny.

**{{label:Puzzle.Source.ChessRiddle}}** wymaga połączonego konta ChessRiddle (możesz połączyć je bezpośrednio z panelu zagadek lub w [[page:accounts]]):
- Wybierz w menu trybu {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} lub {{label:Training.Mistakes}}. Zadanie pozycyjne rozwiązuje się dokładnie jednym ruchem.
- W trybie {{label:Training.Mixed}} najpierw zdecyduj, czy zadanie jest taktyczne, czy pozycyjne. Błędna odpowiedź sprawia, że próba jest nieudana. {{label:Training.Settings.PositionalPercentage}} w ustawieniach określa, ile zadań mieszanych jest pozycyjnych.
- Trzy tryby ćwiczą widzenie szachownicy w pamięci. Potrzebne informacje są w panelu pod kolumną treningu, gdzie po wysłaniu pojawia się silnik.
  - {{label:Training.PreMoves}}: panel podaje ostatnio zagrane ruchy, ale szachownica pokazuje jeszcze pozycję sprzed nich. Rozwiąż pozycję, do której prowadzą.
  - {{label:Training.Pieceless}}: szachownica jest pusta, a panel wymienia figury. {{label:Training.ShowPieces}} je wyświetla.
  - {{label:Training.OpeningBlunder}}: jeden ruch na liście {{label:Training.OpeningMoves}} był błędem przeciwnika. Wybierz go, a potem wprowadź obalenie. Z włączonym {{label:Training.ShowOpeningMoves}} szachownica podąża za listą. Przycisk {{label:Training.Opening.All}} nad listą pozwala trenować jeden debiut lub wariant.
  - {{label:Training.Voice.TurnOn}} w nagłówku panelu sprawia, że głos czyta ruchy lub figury. `Spacja` odtwarza go i wstrzymuje. Dopóki nie wprowadzisz ruchu, strzałki przechodzą przez listę.
  - Pokazanie figur lub ruchów albo podpowiedź sprawia, że próba nie wpływa na ranking.
- W trybie {{label:Training.Evaluation.Mode}} nie wykonujesz ruchów. Oszacuj ocenę silnika od -5 do +5 paskiem obok szachownicy albo liczbą w panelu. Plus jest lepszy dla białych. Twoja ocena może różnić się o 40% od prawdziwej wartości, a zawsze o 0,7 pionka. {{label:Training.Settings.ShowMoves}} nie wpływa tu na ranking.
- W trybie {{label:Training.Conversion.Mode}} stoisz wyraźnie lepiej, a w trybie {{label:Training.Resistance.Mode}} gorzej. Znajdź najsilniejszy ruch. Oba wymagają dokładnie jednego ruchu, który może być do 1 pionka gorszy od najlepszego, i oba liczą się do twojego rankingu pozycyjnego.
- Po zadaniu pozycyjnym oraz w trybach {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} i {{label:Training.Resistance.Mode}} {{label:Training.Explanation.Title}} mówi słowami, dlaczego rozwiązanie działa, jeśli chessriddle.com ma taki tekst. Kliknij ruch obok, aby zobaczyć go na szachownicy. Po zadaniu taktycznym wyjaśnienie pojawia się tylko wtedy, gdy twój pierwszy ruch był błędny albo gdy wybrano {{label:Training.ShowSolution}} bez wykonania ruchu.
- Wykonuj ruchy dla obu stron na szachownicy, a następnie wyślij swój wariant.
- Gdy masz połączenie z AI, {{label:Training.CoachFeedback}} pozwala trenerowi obejrzeć zagadki z bieżącej serii. Widzi on każdy przesłany wariant i powód, dla którego zagadka się nie udała. Po każdej zagadce możesz napisać dla niego krótką notatkę: {{label:Training.Note.Title}} po błędnej, {{label:Training.Note.Add}} po rozwiązanej, albo naciśnij `N`. Gdy w ustawieniach włączysz {{label:Training.Settings.AskNote}}, notatka otworzy się sama, kiedy po błędnej zagadce przejdziesz dalej; {{label:TrainingRun.Skip}} przechodzi dalej bez notatki. Zapisanie notatki nie uruchamia trenera. Trener też może napisać, zmienić lub usunąć taką notatkę, gdy go o to poprosisz. Kiedy zechcesz, poproś go o omówienie treningu z tygodnia lub innego okresu: dostaje twoje wyniki obok wyników z poprzedniego okresu, wszystkie twoje notatki i nierozwiązane zagadki. Przy połączonym koncie ChessRiddle obejmuje to także zagadki rozwiązywane na chessriddle.com, w aplikacji lub w Studio na innym komputerze. Pojedynki rankingowe też się liczą, zakończone areny są pokazane osobno, a Riddle Streak i pojedynki bez rankingu nie są uwzględniane. Gdy trener wymienia jedną z twoich zagadek, kliknij jej numer, aby otworzyć ją na szachownicy analizy.
- Kliknij {{label:Training.Settings.Title}}, aby wybrać {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} i {{label:Training.Settings.TimerMode}}.
- Kliknij {{label:Training.Shortcuts.Title}} (lub naciśnij `?`), aby zobaczyć skróty klawiszowe treningu.

**{{label:Puzzle.Source.Offline}}** korzysta z lokalnych baz zagadek przechowywanych w [[setting:puzzles-directory]]:
- Otwórz listę rozwijaną baz i wybierz {{label:Common.AddNew}}, aby pobrać bazę zagadek z katalogu, lub kliknij {{label:Puzzle.ChooseLocalFolder}}, aby wskazać lokalny folder.
- Kliknij {{label:SideBar.Settings}} (ikona koła zębatego), aby ustawić {{label:Puzzle.RatingRange}}, filtrować według {{label:Puzzle.Theme}} oraz przełączać {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} i {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} lub {{label:Training.Reply.Slow}}) określa, jak długo Studio czeka po Twoim ruchu, zanim zagra odpowiedź przeciwnika. To samo ustawienie co w karcie końcówek.
- Usuń wybraną bazę zagadek przyciskiem {{label:Puzzle.DeleteDatabase}}.
- Z połączeniem AI twój osobisty trener może odczytać pierwszy wynik każdej zagadki: zagrane ruchy, podpowiedź lub pokazane rozwiązanie oraz czas.

**{{label:Puzzle.Source.Lessons}}** trenuje jak fiszki lekcje z twojego notatnika, które mają pozycję:
- Szachownica pokazuje tylko pozycję i stronę na posunięciu; tytuł lekcji pozostaje ukryty, dopóki jej nie odkryjesz.
- Przemyśl pozycję, potem zagraj jeden ruch. Szachownica jest wtedy zablokowana, dopóki nie klikniesz {{label:LessonTraining.Reveal}}. Lekcja bez ciągu ruchów przechodzi od razu do {{label:LessonTraining.Reveal}}.
- Po odkryciu widzisz tytuł, swoją notatkę i zapisany ciąg ruchów z twoim ruchem jako wariantem oraz to, czy twój ruch był ruchem z lekcji. Szachownica znów jest wolna, a silnik rusza.
- Oceń się przyciskami {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} lub {{label:Board.Practice.Easy}} albo naciśnij 1–4. Lekcje, które znasz, wracają rzadziej; lekcja oceniona jako {{label:Board.Practice.Again}} wraca później w tej samej sesji.
- U góry wybierz {{label:LessonTraining.AllGroups}} albo jedną grupę lekcji.
