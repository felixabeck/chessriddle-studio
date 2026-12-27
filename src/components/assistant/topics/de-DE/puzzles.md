---
id: puzzles
title: Puzzles und Taktiktraining
summary: Löse Taktikaufgaben mit dem Online-Training von ChessRiddle oder mit lokalen Puzzledatenbanken.
source: 2d4ef8ea80d2d71b
---

Um Puzzles zu lösen, öffne [[page:new-tab]] und klicke auf {{label:Home.Card.Puzzle.Title}}.

Wenn das ChessRiddle-Training verfügbar ist, kannst du oben im Puzzle-Panel mit der Quellenauswahl zwischen {{label:Puzzle.Source.ChessRiddle}} und {{label:Puzzle.Source.Offline}} wechseln (oder auf {{label:Puzzle.Source.UseOffline}} klicken, um direkt zu den Offline-Aufgaben zu gehen). Die Auswahl bietet außerdem {{label:Puzzle.Source.Lessons}} und erscheint auch, wenn das ChessRiddle-Training nicht verfügbar ist.

**{{label:Puzzle.Source.ChessRiddle}}** erfordert ein verbundenes ChessRiddle-Konto (du kannst es direkt im Puzzle-Panel oder auf [[page:accounts]] verbinden):
- Wähle im Modusmenü {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} oder {{label:Training.Mistakes}}. Eine positionelle Aufgabe löst du mit genau einem Zug.
- In {{label:Training.Mixed}} entscheidest du zuerst, ob die Aufgabe taktisch oder positionell ist. Ein falscher Tipp macht den Versuch falsch. {{label:Training.Settings.PositionalPercentage}} in den Einstellungen legt fest, wie viele gemischte Aufgaben positionell sind.
- Drei Modi trainieren das Sehen des Bretts im Kopf. Was du dafür brauchst, steht im Bereich unter der Trainingsspalte; nach dem Absenden erscheint dort die Engine.
  - {{label:Training.PreMoves}}: Der Bereich nennt die zuletzt gespielten Züge, das Brett zeigt aber noch die Stellung davor. Löse die Stellung, zu der sie führen.
  - {{label:Training.Pieceless}}: Das Brett ist leer, der Bereich nennt die Figuren. {{label:Training.ShowPieces}} blendet sie ein.
  - {{label:Training.OpeningBlunder}}: Ein Zug in der Liste {{label:Training.OpeningMoves}} war ein Fehler deines Gegners. Wähle ihn aus und gib dann die Widerlegung ein. Mit {{label:Training.ShowOpeningMoves}} folgt das Brett der Liste. Mit {{label:Training.Opening.All}} über der Liste trainierst du stattdessen nur eine Eröffnung oder Variante.
  - Mit {{label:Training.Voice.TurnOn}} in der Kopfzeile des Bereichs liest eine Stimme die Züge oder Figuren vor. Die `Leertaste` startet und pausiert sie. Bis du einen Zug eingibst, gehen die Pfeiltasten durch die Liste.
  - Wer Figuren oder Züge einblendet oder einen Hinweis holt, spielt den Versuch ungewertet.
- In {{label:Training.Evaluation.Mode}} spielst du keine Züge. Schätze die Bewertung der Engine von -5 bis +5, mit dem Balken neben dem Brett oder der Zahl im Panel. Plus ist besser für Weiß. Deine Schätzung darf um 40 % des echten Werts abweichen, mindestens aber um 0,7 Bauern. {{label:Training.Settings.ShowMoves}} hat hier keinen Einfluss auf die Wertung.
- In {{label:Training.Conversion.Mode}} stehst du klar besser, in {{label:Training.Resistance.Mode}} schlechter. Finde den stärksten Zug. Beide verlangen genau einen Zug, der bis zu 1 Bauern schlechter als der beste sein darf, und beide zählen für deine positionelle Wertung.
- Nach einer positionellen Aufgabe und nach {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} oder {{label:Training.Resistance.Mode}} sagt dir {{label:Training.Explanation.Title}} in Worten, warum die Lösung stimmt, sofern chessriddle.com einen Text dazu hat. Klicke auf den Zug daneben, um ihn auf dem Brett zu sehen. Nach einer Taktik-Aufgabe erscheint die Erklärung nur, wenn dein erster Zug falsch war oder du {{label:Training.ShowSolution}} gewählt hast, ohne einen Zug einzugeben.
- Spiele die Züge für beide Seiten auf dem Brett und sende deine Variante ab.
- Mit einer KI-Verbindung schaut sich der Coach über {{label:Training.CoachFeedback}} die Aufgaben deines laufenden Durchgangs an. Er sieht jede Variante, die du eingereicht hast, und warum eine Aufgabe falsch war. Nach jeder Aufgabe kannst du eine kurze Notiz für ihn schreiben: {{label:Training.Note.Title}} nach einer falschen, {{label:Training.Note.Add}} nach einer gelösten, oder drücke `N`. Mit {{label:Training.Settings.AskNote}} in den Einstellungen öffnet sich die Notiz von selbst, wenn du nach einer falschen Aufgabe weitergehst; {{label:TrainingRun.Skip}} geht ohne Notiz weiter. Das Speichern startet den Coach nicht. Auf deine Bitte schreibt, ändert oder entfernt auch der Coach eine solche Notiz. Bitte ihn, wann immer du möchtest, dein Training einer Woche oder eines anderen Zeitraums durchzugehen: Er bekommt deine Ergebnisse neben dem Zeitraum davor, alle deine Notizen und die Aufgaben, die du nicht gelöst hast. Ist dein ChessRiddle-Konto verbunden, gehören auch die Aufgaben dazu, die du auf chessriddle.com, in der App oder in Studio auf einem anderen Computer gelöst hast. Gewertete Duelle zählen mit, beendete Arenen stehen für sich, und Riddle Streak und ungewertete Duelle bleiben außen vor. Nennt der Coach eine deiner Aufgaben, öffnet ein Klick auf ihre Nummer sie auf einem Analysebrett.
- Klicke auf {{label:Training.Settings.Title}}, um {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} und {{label:Training.Settings.TimerMode}} einzustellen.
- Klicke auf {{label:Training.Shortcuts.Title}} (oder drücke `?`), um die Tastenkürzel für das Training anzusehen.

**{{label:Puzzle.Source.Offline}}** nutzt lokale Puzzledatenbanken, die in [[setting:puzzles-directory]] liegen:
- Öffne das Datenbank-Auswahlmenü und wähle {{label:Common.AddNew}}, um eine Puzzledatenbank aus dem Katalog herunterzuladen, oder klicke auf {{label:Puzzle.ChooseLocalFolder}}, um einen lokalen Ordner auszuwählen.
- Klicke auf {{label:SideBar.Settings}} (das Zahnradsymbol), um {{label:Puzzle.RatingRange}} festzulegen, nach {{label:Puzzle.Theme}} zu filtern sowie {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} und {{label:Puzzle.TrackPuzzleTime}} umzuschalten.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} oder {{label:Training.Reply.Slow}}) legt fest, wie lange Studio nach deinem Zug wartet, bevor es die Antwort des Gegners spielt. Es ist dieselbe Einstellung wie im Endspiel-Tab.
- Entferne die ausgewählte Puzzledatenbank mit {{label:Puzzle.DeleteDatabase}}.
- Mit einer KI-Verbindung kann dein persönlicher Coach das erste Ergebnis jeder Aufgabe lesen: deine gespielten Züge, einen Hinweis oder die gezeigte Lösung und die Zeit.

**{{label:Puzzle.Source.Lessons}}** trainiert die Lektionen deines Notizbuchs, die eine Stellung haben, wie Karteikarten:
- Das Brett zeigt nur die Stellung und die Seite am Zug; der Titel der Lektion bleibt verborgen, bis du sie aufdeckst.
- Denk die Stellung durch und spiel dann einen Zug. Danach ist das Brett gesperrt, bis du auf {{label:LessonTraining.Reveal}} klickst. Eine Lektion ohne Zugfolge geht direkt zu {{label:LessonTraining.Reveal}}.
- Nach dem Aufdecken siehst du den Titel, deine Notiz und die gespeicherte Zugfolge mit deinem eigenen Zug als Variante, und ob dein Zug der Zug der Lektion war. Das Brett ist wieder frei, und die Engine startet.
- Bewerte dich mit {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} oder {{label:Board.Practice.Easy}} oder drück 1 bis 4. Lektionen, die du kannst, kommen seltener wieder; eine mit {{label:Board.Practice.Again}} bewertete Lektion kommt später in derselben Sitzung wieder.
- Wähl oben {{label:LessonTraining.AllGroups}} oder eine Gruppe deiner Lektionen.
