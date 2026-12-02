---
id: repertoires
title: Eröffnungsrepertoires
summary: Repertoire anlegen, als Dateien oder als einen Baum führen, Varianten importieren und hinzufügen, Stellungen benennen und an einem Teil arbeiten, Abdeckung anhand einer Referenzdatenbank aufbauen, mit verteilter Wiederholung üben und offene Varianten, doppelte Antworten, Zugumstellungen sowie Prüfmarkierungen verfolgen.
source: d38ecd7d3adbeeaa
---

Repertoires sind PGN-Dateien vom Typ Repertoire, die auf dem Analysebrett den Tab {{label:Board.Tabs.Practice}} hinzufügen.

Um ein Repertoire anzulegen, öffne [[page:new-tab]] und klicke auf {{label:Home.Card.NewRepertoire.Title}} (oder erstelle eine Repertoire-Datei in [[page:library]]). Gib einen {{label:Common.Name}} ein, wähle {{label:Common.WHITE}} oder {{label:Common.BLACK}}, wähle oder füge optional ein PGN unter {{label:Home.Card.NewRepertoire.FromPgn}} ein und klicke auf {{label:Common.Create}}. Du kannst ein PGN auch über {{label:Home.Card.ImportGame.Title}} mit aktiviertem {{label:Import.SaveToCollection}} und dem Dateityp {{label:Files.FileType.Repertoire}} importieren.

Baue dein Repertoire unter {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} auf:
- Klicke auf {{label:Board.Practice.Build.ImportPgn}}, um eine PGN-Datei oder eingefügte Partien in das geöffnete Repertoire zusammenzuführen (funktioniert mit oder ohne Referenzdatenbank).
- Wähle in [[page:library]] eine {{label:Databases.Settings.ReferenceDatabase}}, damit der Builder Zughäufigkeiten und Abdeckung anzeigen kann.
- Bei einem leeren Repertoire kannst du mit einer der integrierten Vorlagen unter {{label:Board.Practice.Build.Presets}} beginnen oder Züge auf dem Brett eingeben.
- Lege die Ausgangsstellung deines Repertoires über {{label:Board.Practice.Build.SetAsStart}} fest (oder rechtsklicke einen Zug in der Notation und wähle {{label:Menu.MarkAsStart}}).
- Klicke auf Züge unter {{label:Board.Practice.Build.OpponentMoves}} oder {{label:Board.Practice.Build.YourResponse}}, um Varianten hinzuzufügen oder zu verfolgen. Nutze {{label:Board.Practice.Build.NextGap}} und {{label:Board.Practice.Build.BiggestGap}}, um zu ungedeckten gegnerischen Antworten oberhalb der in [[setting:repertoire-depth]] eingestellten Mindestpartienzahl zu springen.

Übe dein Repertoire unter {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}}:
- Klicke auf {{label:Board.Practice.StartPractice}}, um fällige und neue Stellungen per verteilter Wiederholung zu trainieren, oder auf {{label:Board.Practice.PracticeFullRepertoire}}, um jede Stellung im Repertoire durchzugehen.
- Spiele deinen vorbereiteten Zug auf dem Brett. Wenn du nach einem falschen Zug nicht weiterkommst, klicke auf {{label:Board.Practice.ShowMove}}.
- Prüfe alle Lernkarten mit {{label:Board.Practice.ShowAll}}, sieh dir den Verlauf mit {{label:Board.Practice.ShowLogs}} an oder setze den Fortschritt mit {{label:Common.Reset}} zurück.
- Repertoires mit fälligen Karten erscheinen auch unter {{label:Home.Library.Due}} auf [[page:new-tab]].
- Stelle die Bewertung der verteilten Wiederholung und das Limit neuer Karten unter [[settings-category:repertoire]] ein ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

In der Notation auf dem Analysebrett:
- Eine Nebenvariante, die nur einen Zug lang ist, wird mit gestricheltem Rahmen als {{label:Notation.OpenVariation}} markiert, damit du unfertige Zweige erkennst. Drücke das Tastenkürzel {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}}, um zur nächsten zu springen.
- Taucht eine Stellung in einem anderen Zweig desselben Repertoires auf, erscheint neben dem Zug ein {{label:Notation.Transposition}}-Symbol; klicke darauf, um zum anderen Zweig zu wechseln.
- Enthält ein importiertes PGN für deine Seite eine abweichende Antwort, wird der importierte Zug als Variante angehängt und als {{label:Notation.ReviewMove}} markiert. Rechtsklicke auf den Zug und wähle {{label:Menu.MarkAsReviewed}}, um die Markierung zu entfernen.
- Hält dieselbe Stellung zwei verschiedene eigene Antworten und ist die zweite nicht behalten, zählt die Baumstatistik sie unter {{label:TreeStats.DoubleReplies}}; klicke auf die Zahl, um zur nächsten zu springen. Rechtsklicke auf die zweite Antwort und wähle {{label:Notation.KeepBoth}}, um beide Züge zu behalten: Die Stellung fällt aus der Zählung, und wo beide Antworten auf denselben Zug folgen, nimmt das Üben jede von beiden als richtig an. {{label:Notation.StopKeepingBoth}} nimmt das zurück.

Ein Repertoire als ein Baum:
- Ein Repertoire lässt sich auf zwei Arten führen: als Dateien mit Kapiteln (eine Partie pro Kapitel) oder als ein Baum in einer einzigen Datei, die jede Variante, jeden Kommentar und jede Markierung enthält. Auf dem Brett funktionieren beide gleich: Üben, Abdeckung, Gegnervorbereitung und der Coach lesen sie gleich.
- Um aus deinen Dateien einen Baum zu machen, öffne [[page:library]], wähle den Ordner mit den Dateien und klicke auf {{label:Repertoire.Combine.Action}}. Hake die Dateien an, gib dem neuen Repertoire einen Namen und eine Farbe und klicke auf {{label:Repertoire.Combine.Submit}}.
- Das Zusammenführen legt eine neue Datei an. Deine ursprünglichen Dateien werden nicht verändert, verschoben oder gelöscht, und beide Arten bestehen nebeneinander.
- Nichts hält sie im Gleichschritt: Eine Änderung im zusammengeführten Repertoire erreicht die Dateien nicht, und eine Änderung in einer Datei erreicht das zusammengeführte Repertoire nicht. Ein zusammengeführtes Repertoire lässt sich nicht wieder in Dateien aufteilen.
- Der Baum beginnt in der Grundstellung. Kapitel der anderen Farbe werden übersprungen; ein Kapitel, das in einer anderen Stellung beginnt, wird dort angehängt, wo diese Stellung vorkommt, oder als nicht eingeordnet gemeldet.
- Kapiteltitel und Dateinamen werden zu Stellungsnamen (siehe unten). Sie sind ein erster Vorschlag: Benenne sie um oder entferne sie.
- Der Übungsfortschritt wird übernommen: Jede Stellung behält den Zeitplan der Kopie, die du zuletzt wiederholt hast. Der Wiederholungsverlauf wird nicht kopiert. Solange auch die alten Dateien bestehen, zählen Üben und Gegnervorbereitung diese Stellungen doppelt, bis du die alten Dateien selbst entfernst.
- Spielen zwei Dateien in derselben Stellung verschiedene eigene Antworten, wird die später hinzugekommene zur Prüfung markiert. Löse das mit {{label:Notation.KeepBoth}} oder indem du eine der Varianten löschst; {{label:Menu.MarkAsReviewed}} entfernt nur die Markierung.
- Ein Bericht am Ende nennt die zusammengeführten Kapitel, die Varianten, die zur Prüfung markierten Antworten, die angelegten Namen, die übersprungenen oder nicht eingeordneten Kapitel und den übernommenen Fortschritt.
- Ein Repertoire als ein Baum nimmt keine zweite Partie auf: Sein Brett bietet {{label:Board.Action.AddGame}} nicht an, und {{label:Databases.NewGame}} oder {{label:Board.Database.Save}} in seine Datei wird abgelehnt. In [[page:library]] listet seine Karte die benannten Stellungen; klicke auf eine, um den Baum dort zu öffnen.

Um Varianten von einem beliebigen Analysebrett in ein Repertoire zu bringen, wähle {{label:Repertoire.AddLines.Action}} im Menü {{label:Board.Action.More}} des Bretts. Wähle das Repertoire und bei einem Repertoire mit Kapiteln das Kapitel. Die Züge, Kommentare und Markierungen des Bretts werden übernommen, und eine eigene Antwort, die von der des Repertoires abweicht, wird zur Prüfung markiert. Es wird nichts geschrieben, solange ein offener Tab dieser Repertoire-Partie ungespeicherte Änderungen oder einen Konflikt hat, wenn die Ausgangsstellung des Bretts im Repertoire nicht vorkommt oder wenn nichts neu ist; ändert sich das Repertoire während des Hinzufügens, wird nichts geschrieben, und du kannst es noch einmal versuchen. Ein offener Tab des Repertoires ohne ungespeicherte Änderungen zeigt die neuen Varianten von selbst.

Benannte Stellungen und ein Teil des Baums:
- Rechtsklicke auf einen Zug in der Notation und wähle {{label:Notation.Name.NamePosition}}, um die Stellung nach dem Zug zu benennen, zum Beispiel „Najdorf“. {{label:Notation.Name.Rename}} und {{label:Notation.Name.Remove}} ändern oder entfernen einen Namen.
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} listet die {{label:Board.Practice.Build.NamedPositions}} in Baumreihenfolge mit ihren Varianten und fälligen Karten, und die Zugliste zeigt eine Spalte {{label:Board.Practice.Build.Lines}}. Klicke auf eine benannte Stellung, um dorthin zu gehen und nur diesen Teil zu zeigen; {{label:Board.Practice.Build.TrainPart}} in ihrem Menü übt nur diesen Teil.
- Rechtsklicke auf einen Zug und wähle {{label:Notation.Focus.ShowLinesFromHere}}, um nur den Teil darunter zu zeigen: Die Züge bis dorthin stehen als eine schlichte Reihe mit ihren Kommentaren, danach folgt alles darunter. {{label:Notation.Focus.ShowWhole}} im Kopf der Notation zeigt wieder den ganzen Baum.
- Sind mehr als 400 Züge zu sehen, öffnet sich eine benannte Stellung zugeklappt, als eine Zeile mit ihrem Namen und der Zahl ihrer Varianten; klicke auf die Zeile, um sie aufzuklappen.
- Solange ein Teil gezeigt wird, zählt und übt {{label:Board.Practice.Train}} nur die Karten dieses Teils.

Grenzen eines großen Baums:
- Die Bibliothekssynchronisierung lädt ein zusammengeführtes Repertoire wie jede andere Datei hoch. Die Website nimmt höchstens 20.000 Züge pro Partie, 40 verschachtelte Varianten und 5 MB pro Datei an und zeigt keine Stellungsnamen und kein Zuklappen.
- Der Coach liest höchstens etwa 8 KB des Repertoires unterhalb der Stellung, nach der du fragst. Nahe am Anfang eines großen Baums ist das nur ein Teil, und der Coach erfährt das.
- Ein offener Baum liegt zusätzlich im Sitzungsspeicher der App. Ein Baum mit fast 100.000 Zügen kann diesen Speicher überschreiten; die App warnt dann, und die Datei selbst bleibt gespeichert.
