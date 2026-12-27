---
id: puzzles
title: Puzzels en tactische training
summary: Los tactiek op met de onlinetraining van ChessRiddle of met offlinepuzzeldatabases.
source: 2d4ef8ea80d2d71b
---

Open [[page:new-tab]] en klik op {{label:Home.Card.Puzzle.Title}} om puzzels op te lossen.

Als ChessRiddle-training beschikbaar is, wissel je met de bronkeuze bovenaan het puzzelpaneel tussen {{label:Puzzle.Source.ChessRiddle}} en {{label:Puzzle.Source.Offline}} (of klik je op {{label:Puzzle.Source.UseOffline}} om meteen naar offlinepuzzels te gaan). De keuze biedt ook {{label:Puzzle.Source.Lessons}} en staat er ook als ChessRiddle-training niet beschikbaar is.

Voor **{{label:Puzzle.Source.ChessRiddle}}** is een verbonden ChessRiddle-account nodig (verbinden kan rechtstreeks in het puzzelpaneel of op [[page:accounts]]):
- Kies {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} of {{label:Training.Mistakes}} in het modusmenu. Een positionele puzzel vraagt precies één zet.
- Beslis bij {{label:Training.Mixed}} eerst of de puzzel tactisch of positioneel is. Een foute keuze maakt de poging fout. {{label:Training.Settings.PositionalPercentage}} in de instellingen bepaalt hoeveel gemengde puzzels positioneel zijn.
- Drie modi trainen het zien van het bord in je hoofd. Wat je nodig hebt, staat in het paneel onder de trainingskolom, waar na het indienen de engine verschijnt.
  - {{label:Training.PreMoves}}: het paneel toont de zetten die net zijn gespeeld, maar het bord toont nog de stelling ervoor. Los de stelling op waartoe ze leiden.
  - {{label:Training.Pieceless}}: het bord is leeg en het paneel noemt de stukken. {{label:Training.ShowPieces}} toont ze.
  - {{label:Training.OpeningBlunder}}: één zet in de lijst {{label:Training.OpeningMoves}} was een fout van je tegenstander. Selecteer hem en voer dan de weerlegging in. Met {{label:Training.ShowOpeningMoves}} volgt het bord de lijst. Met {{label:Training.Opening.All}} boven de lijst train je één opening of variant.
  - {{label:Training.Voice.TurnOn}} in de kop van het paneel laat een stem de zetten of stukken voorlezen. Met `Spatie` speel je af en pauzeer je. Totdat je een zet invoert, ga je met de pijltoetsen door de lijst.
  - Als je de stukken of zetten toont of om een hint vraagt, telt de poging niet voor je rating.
- Bij {{label:Training.Evaluation.Mode}} speel je geen zetten. Schat de evaluatie van de engine van -5 tot +5 met de balk naast het bord of het getal in het paneel. Plus is beter voor wit. Je schatting mag 40% van de werkelijke waarde afwijken, en altijd 0,7 pion. {{label:Training.Settings.ShowMoves}} heeft hier geen invloed op de rating.
- Bij {{label:Training.Conversion.Mode}} sta je duidelijk beter, bij {{label:Training.Resistance.Mode}} sta je slechter. Vind de sterkste zet. Beide vragen precies één zet, die tot 1 pion slechter mag zijn dan de beste, en beide tellen voor je positionele rating.
- Na een positionele puzzel, of een bij {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} of {{label:Training.Resistance.Mode}}, legt {{label:Training.Explanation.Title}} in woorden uit waarom de oplossing werkt, als chessriddle.com er een tekst voor heeft. Klik op de zet ernaast om hem op het bord te zien. Na een tactische puzzel verschijnt de uitleg alleen als je eerste zet fout was of als je {{label:Training.ShowSolution}} koos zonder een zet in te voeren.
- Voer de zetten voor beide kanten op het bord in en dien je variant in.
- Met een AI-verbinding laat {{label:Training.CoachFeedback}} de Coach naar de puzzels van je huidige reeks kijken. Hij ziet elke variant die je hebt ingediend en waarom een puzzel mislukte. Na elke puzzel kun je een korte notitie voor hem schrijven: {{label:Training.Note.Title}} na een foute, {{label:Training.Note.Add}} na een opgeloste, of druk op `N`. Met {{label:Training.Settings.AskNote}} in de instellingen opent de notitie vanzelf als je na een foute puzzel verdergaat; {{label:TrainingRun.Skip}} gaat verder zonder notitie. Als je een notitie opslaat, start de Coach niet. Ook de Coach kan zo'n notitie schrijven, wijzigen of verwijderen als je erom vraagt. Vraag hem wanneer je wilt om terug te kijken op je training van een week of een andere periode: hij krijgt je resultaten naast die van de periode ervoor, al je notities en de puzzels die je hebt gemist. Met een verbonden ChessRiddle-account horen de puzzels die je op chessriddle.com, in de app of in Studio op een andere computer hebt opgelost daarbij. Duels met rating tellen mee, afgelopen arena's staan apart, en Riddle Streak en duels zonder rating blijven erbuiten. Als de Coach een van je puzzels noemt, klik je op het nummer om haar op een analysebord te openen.
- Klik op {{label:Training.Settings.Title}} om {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} en {{label:Training.Settings.TimerMode}} te kiezen.
- Klik op {{label:Training.Shortcuts.Title}} (of druk op `?`) om de sneltoetsen voor de training te zien.

**{{label:Puzzle.Source.Offline}}** gebruikt lokale puzzeldatabases die in [[setting:puzzles-directory]] staan:
- Open de keuzelijst met databases en kies {{label:Common.AddNew}} om een puzzeldatabase uit de catalogus te downloaden, of klik op {{label:Puzzle.ChooseLocalFolder}} om een lokale map te kiezen.
- Klik op {{label:SideBar.Settings}} (het tandwiel) om {{label:Puzzle.RatingRange}} in te stellen, op {{label:Puzzle.Theme}} te filteren en {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} en {{label:Puzzle.TrackPuzzleTime}} in of uit te schakelen.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} of {{label:Training.Reply.Slow}}) bepaalt hoelang Studio na je zet wacht voordat het antwoord van de tegenstander wordt gespeeld. Het is dezelfde instelling als in het tabblad Eindspelen.
- Verwijder de geselecteerde puzzeldatabase met {{label:Puzzle.DeleteDatabase}}.
- Met een AI-verbinding kan je persoonlijke Coach het eerste resultaat van elke puzzel lezen: de zetten die je speelde, een hint of de getoonde oplossing, en de tijd.

**{{label:Puzzle.Source.Lessons}}** traint de lessen uit je notitieboek die een stelling hebben, net als flashcards:
- Het bord toont alleen de stelling en wie er aan zet is; de titel van de les blijft verborgen totdat je hem onthult.
- Denk goed over de stelling na en speel dan één zet. Daarna is het bord vergrendeld totdat je op {{label:LessonTraining.Reveal}} klikt. Een les zonder variant gaat meteen naar {{label:LessonTraining.Reveal}}.
- Na het onthullen zie je de titel, je notitie en de opgeslagen variant, met je eigen zet als zijvariant, en of jouw zet die van de les was. Het bord is weer vrij en de engine start.
- Beoordeel jezelf met {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} of {{label:Board.Practice.Easy}}, of druk op 1 tot en met 4. Lessen die je kent, komen minder vaak terug; een les met de beoordeling {{label:Board.Practice.Again}} komt later in dezelfde sessie terug.
- Kies bovenaan {{label:LessonTraining.AllGroups}} of één groep van je lessen.
