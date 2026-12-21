---
id: endgames
title: Endspieltraining
summary: Spiele theoretische Endspiele gegen Studio, das jeden Zug mit Endspieltabellen prüft.
source: 5dccc0c9b8c936f4
---

Um Endspiele zu trainieren, öffne [[page:new-tab]] und klicke auf {{label:Home.Card.Endgames.Title}}. Studio bringt die Endspieltabellen für alle Endspiele bis auf eines mit, deshalb funktioniert der Tab offline; die Tabellen für {{label:Endgames.Family.RookPawnRook}} lädst du einmal herunter.

Wähle im Panel rechts, was du üben willst:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} oder {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: Als {{label:Endgames.Attacker}} bekommst du eine gewonnene Stellung und musst sie gewinnen; als {{label:Endgames.Defender}} bekommst du eine Remisstellung mit einem Bauern oder einer Figur weniger und musst das Remis halten. {{label:Endgames.Family.BishopKnightMate}} und {{label:Endgames.Family.QueenRook}} haben keine Verteidigerrolle.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} oder {{label:Endgames.Level.Any}}. Schwerere Stellungen haben mehr Momente, in denen nur ein Zug das Ergebnis hält, und mehr Züge, die es aus der Hand geben. Ein Bauer, der einfach zur Umwandlung läuft, kommt nur auf der leichtesten Stufe vor.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} oder {{label:Endgames.Random}}. Das bestimmt nur, welche Seite du spielst.
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} oder {{label:Training.Reply.Slow}}. Damit legst du fest, wie lange Studio nach deinem Zug wartet, bevor es antwortet.

Änderst du eine Auswahl vor deinem ersten Zug oder nach dem Ende einer Stellung, startet sofort eine passende Stellung. Hast du in der Stellung schon gezogen, fragt Studio zuerst: {{label:Endgames.NewPosition}} startet eine passende Stellung, {{label:Endgames.KeepPlaying}} behält die Stellung auf dem Brett. Deine neue Auswahl gilt dann für die nächste Stellung.

Wenn du zum ersten Mal {{label:Endgames.Family.RookPawnRook}} wählst, steht an der Stelle von {{label:Endgames.NewPosition}} eine Karte für die Endspieltabellen (33 MB). Klicke auf {{label:Common.Install}}: Nach dem Download startet die erste Stellung, und spätere Sitzungen funktionieren offline. Als {{label:Endgames.TechniqueLabel}} wählst du als Angreifer {{label:Endgames.Technique.Lucena}} und als Verteidiger {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}} oder {{label:Endgames.Technique.ShortSide}}.

Klicke auf {{label:Endgames.NewPosition}} und spiele deinen Zug auf dem Brett. Studio antwortet mit der zähesten Verteidigung oder dem schwierigsten Angriff. Als Angreifer versucht Studio weiter zu gewinnen: Es vermeidet Abtausch und Wiederholungen, solange es kann.

Wenn ein Zug das Ergebnis aus der Hand gibt, hält das Spiel sofort an und Studio sagt dir den Grund. Dann wählst du:
- {{label:Endgames.TakeBack}}: Der Zug verschwindet und du versuchst einen anderen.
- {{label:Endgames.ShowMove}}: Der Zug verschwindet und ein Pfeil zeigt einen richtigen Zug. Die Stellung zählt dann als nicht gelöst.
- {{label:Endgames.NewPosition}}: Du verlässt diese Stellung.

Eine Stellung ist gelöst, wenn das Ergebnis sicher ist: für den Angreifer beim Matt oder wenn sich das Material ändert und der Gewinn bleibt; für den Verteidiger bei einem Remis nach den Regeln, wenn sich das Material ändert und das Remis bleibt, wenn Studio dich nicht mehr prüfen kann, oder wenn du es 40 Züge lang gehalten hast. Klicke auf {{label:Endgames.NextPosition}} für die nächste Stellung oder auf {{label:Endgames.Analyse}}, um die Züge auf einem Analysebrett zu öffnen.

Die Zahlen oben zeigen die Ergebnisse dieser Sitzung: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} und {{label:Endgames.Results.NotSolved}}.

Mit einer KI-Verbindung kann dein persönlicher Coach lesen, wie jede Stellung gelaufen ist: deine gespielten Züge, Rücknahmen und einen gezeigten Zug.
