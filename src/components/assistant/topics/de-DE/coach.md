---
id: coach
title: Coach: Eigene Partien und Auswertungen
summary: Eigene Partien automatisch im Hintergrund mit der lokalen Engine analysieren lassen, übergreifende Erkenntnisse ansehen und gespeicherte Auswertungen ohne erneute Analyse öffnen.
source: eb195d47a5dd6171
---

Öffne [[page:coach]] ({{label:SideBar.Coach}}) über den angehefteten Link in der Kopfzeile oder über das Anwendungsmenü, um deine eigenen Partien auszuwerten und Muster über viele Partien hinweg zu erkennen. Die Auswertung läuft lokal mit deiner eigenen Schach-Engine, und deine Partien und Auswertungen bleiben auf diesem Computer. Von der Coach-Seite geht nur dann etwas an einen KI-Anbieter, wenn du es mit einer KI-Verbindung nutzt: Fragen an deinen persönlichen Coach und ein Brettbild, aus dem du die Stellung einer Lektion im Notizbuch liest. Notizen, die du ins Notizbuch importierst, werden ebenfalls gesendet, Teil für Teil, sobald du das Lesen startest. Ebenso werden die Partien gesendet, die du in Partienotizen einliest, jede mit deinen Kommentaren, eine Partie nach der anderen. Ein Bild aus einem importierten Dokument wird gesendet, wenn du seine Stellung lesen lässt. Wenn eine Frage eine Datei braucht, die du einem Trainingsmaterial angehängt hast, liest der persönliche Coach Teile davon, und diese Teile gehen mit dem Dateinamen an den Anbieter. Wenn du Lektionen aus seinen Diagrammen möchtest, gehen auch die Bilder dorthin, die der Coach liest. Beim Importieren von Notizen gehen die Titel und Anfänge der Grundsätze, Lektionen und Notizen, die schon in deinem Notizbuch stehen, mit, damit Doppelte gefunden werden.

In einem kleineren Fenster hat {{label:Coach.Section.MyGames}} drei Tabs: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} und {{label:Coach.Games.SetupTab}}. Ein breites Fenster zeigt alles nebeneinander.

Unter {{label:Coach.YourGames.Title}} verbindet Studio deine verknüpften Lichess-, Chess.com- oder Alias-Konten aus [[page:accounts]] mit Spielernamen, die du über {{label:Coach.YourGames.AddName}} selbst einträgst. Konto-Sammlungen und Konto-Datenbanken werden automatisch berücksichtigt; jede andere Sammlung oder Datenbank in deiner Bibliothek lässt sich als Quelle ein- oder ausschalten. Eine Partie zählt als deine, wenn genau ein Spielername zu deinen Namen passt; bei nicht zugeordneten Partien erscheint ein Hinweis zum Ergänzen eines Namens.

Unter {{label:Coach.Status.Title}} ist die Hintergrundanalyse standardmäßig aktiv und analysiert jeweils eine Partie, solange Studio geöffnet ist:
- Wähle unter [[page:engines]] ({{label:SideBar.Engines}}) eine lokale Schach-Engine aus, falls noch keine installiert ist.
- Die Hintergrundanalyse pausiert automatisch, sobald du manuell einen Partiebericht startest. Du kannst sie jederzeit auch selbst mit {{label:Coach.Status.Pause}} und {{label:Coach.Status.Resume}} anhalten oder fortsetzen.
- Über [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}) kannst du die automatische Analyse hier oder unter [[settings-category:analysis]] ausschalten.
- Standardmäßig prüft Studio Partien der letzten 12 Monate, von den neuesten zuerst. Aktiviere [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}), um auch ältere Partien einzubeziehen.
- [[setting:background-review-strength]] legt fest, wie lange die Engine an jeder Stellung rechnet: {{label:Settings.BackgroundReview.Strength.Quick}} oder {{label:Settings.BackgroundReview.Strength.Own}}, also mit der Grenze, die du zuletzt für einen Bericht gewählt hast. Das gilt für Partien, die ab dann analysiert werden; eine stärkere Analyse dauert länger.

Unter {{label:Coach.Insights.Title}} kannst du nach Zeitraum (letzte 30 Partien, letzte 100 Partien oder letzte 12 Monate), Bedenkzeitklasse und Farbe filtern:
- Gesamtgenauigkeit und Genauigkeit nach Partiephase (Eröffnung, Mittelspiel, Endspiel).
- Fehler pro Partie nach Art und nach Phase.
- Anteil der Partien mit Uhrzeiten, Anteil mit Zeitnot sowie Anteil der Fehler in Zeitnot.
- Wie oft du dein Repertoire zuerst verlassen hast und die häufigsten Abweichungsstellen. Klicke auf eine Abweichungsstelle, um die Stellung in deinem Repertoire zu zeigen oder eine der Partien zu öffnen, die dort abgewichen sind. Das Brett zeigt die Stellung vor dem abweichenden Zug.

Zahlen erscheinen ab mindestens 5 passenden ausgewerteten Partien; Veränderungen gegenüber dem vorherigen Zeitraum werden angezeigt, sobald beide Zeiträume genügend Partien enthalten. Wertungszahlen, Gewinnraten und Partieergebnisse werden in den Auswertungen nicht angezeigt.

Unter {{label:Coach.Games.Title}} zeigt Studio bis zu 50 deiner neuesten ausgewerteten Partien. Ein Klick auf eine Zeile öffnet die Partie auf dem Analysebrett mit dem Tab {{label:Board.Analysis.Report}} im Vordergrund.

Wenn du eine Partie öffnest, deren Zugfolge zu einer gespeicherten Analyse passt, öffnet sich die Analyse von selbst, ohne erneuten Engine-Lauf: {{label:Board.Analysis.Report}} zeigt sie an, und ihre Bewertungen und Zugzeichen stehen in der Notation, so wie du es in [[setting:review-marks]] gewählt hast. Sie wird nur angezeigt und nie in der Partie gespeichert, und deine eigenen Zeichen bleiben.
