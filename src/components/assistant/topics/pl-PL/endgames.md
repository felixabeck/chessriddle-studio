---
id: endgames
title: Trening końcówek
summary: Graj teoretyczne końcówki przeciwko Studio, który sprawdza każdy ruch w tablicach końcówek.
source: 5dccc0c9b8c936f4
---

Aby trenować końcówki, otwórz [[page:new-tab]] i kliknij {{label:Home.Card.Endgames.Title}}. Studio zawiera tablice końcówek dla wszystkich końcówek poza jedną, więc karta działa bez internetu; tablice dla {{label:Endgames.Family.RookPawnRook}} pobierasz jednorazowo.

W panelu po prawej wybierz, co chcesz ćwiczyć:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} lub {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: jako {{label:Endgames.Attacker}} dostajesz wygraną pozycję i musisz ją wygrać; jako {{label:Endgames.Defender}} dostajesz remisową pozycję z pionem lub figurą mniej i musisz utrzymać remis. {{label:Endgames.Family.BishopKnightMate}} i {{label:Endgames.Family.QueenRook}} nie mają roli broniącego się.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} lub {{label:Endgames.Level.Any}}. Trudniejsze pozycje mają więcej momentów, w których tylko jeden ruch utrzymuje wynik, i więcej ruchów, które go zaprzepaszczają. Pionek, który po prostu biegnie do promocji, pojawia się tylko na najłatwiejszym poziomie.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} lub {{label:Endgames.Random}}. To decyduje tylko o tym, którą stroną grasz.
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} lub {{label:Training.Reply.Slow}}. Określa, jak długo Studio czeka po twoim ruchu, zanim odpowie.

Jeśli zmienisz wybór przed pierwszym ruchem albo po zakończeniu pozycji, od razu startuje pasująca pozycja. Jeśli wykonałeś już ruch w tej pozycji, Studio najpierw pyta: {{label:Endgames.NewPosition}} uruchamia pasującą pozycję, a {{label:Endgames.KeepPlaying}} zostawia pozycję na szachownicy. Nowe wybory obowiązują wtedy od następnej pozycji.

Gdy pierwszy raz wybierzesz {{label:Endgames.Family.RookPawnRook}}, w miejscu {{label:Endgames.NewPosition}} pojawi się karta z tablicami końcówek (33 MB). Kliknij {{label:Common.Install}}: po pobraniu zaczyna się pierwsza pozycja, a kolejne sesje działają bez internetu. W polu {{label:Endgames.TechniqueLabel}} wybierasz {{label:Endgames.Technique.Lucena}} jako atakujący oraz {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}} lub {{label:Endgames.Technique.ShortSide}} jako broniący się.

Kliknij {{label:Endgames.NewPosition}} i wykonaj ruch na szachownicy. Studio odpowiada najtwardszą obroną lub najgroźniejszym atakiem. Jako atakujący Studio dalej próbuje wygrać: unika wymian i powtórzeń, dopóki może.

Jeśli ruch zaprzepaszcza wynik, gra od razu się zatrzymuje, a Studio podaje powód. Następnie wybierz:
- {{label:Endgames.TakeBack}}: ruch znika i próbujesz innego.
- {{label:Endgames.ShowMove}}: ruch znika, a strzałka pokazuje poprawny ruch. Pozycja liczy się wtedy jako nierozwiązana.
- {{label:Endgames.NewPosition}}: opuszczasz tę pozycję.

Pozycja jest rozwiązana, gdy wynik jest pewny: dla atakującego przy macie albo gdy zmienia się materiał, a wygrana zostaje; dla broniącego się przy remisie na mocy przepisów, gdy zmienia się materiał, a remis zostaje, gdy Studio nie ma już jak cię sprawdzić, albo gdy utrzymasz remis przez 40 ruchów. Kliknij {{label:Endgames.NextPosition}}, aby przejść do następnej pozycji, lub {{label:Endgames.Analyse}}, aby otworzyć ruchy na tablicy analizy.

Liczniki u góry pokazują wyniki tej sesji: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} i {{label:Endgames.Results.NotSolved}}.

Z połączeniem AI twój osobisty trener może odczytać, jak poszła każda pozycja: zagrane ruchy, cofnięcia i pokazany ruch.
