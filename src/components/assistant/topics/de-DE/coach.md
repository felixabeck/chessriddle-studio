---
id: coach
title: Coach: Eigene Partien und Auswertungen
summary: Eigene Partien automatisch im Hintergrund mit der lokalen Engine analysieren lassen, übergreifende Erkenntnisse ansehen und gespeicherte Auswertungen ohne erneute Analyse öffnen.
source: 3f71943342a1c917
---

Öffne [[page:coach]] ({{label:SideBar.Coach}}) über den angehefteten Link in der Kopfzeile, um deine eigenen Partien auszuwerten und Muster über viele Partien hinweg zu erkennen. Die Auswertung läuft lokal mit deiner eigenen Schach-Engine, und deine Partien und Auswertungen bleiben auf diesem Computer. An einen KI-Anbieter geht nur dann etwas, wenn du eine KI-Verbindung nutzt. Das Thema „Coach und KI-Verbindungen“ listet auf, was gesendet wird.

In einem kleineren Fenster hat {{label:Coach.Section.MyGames}} drei Tabs: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} und {{label:Coach.Games.SetupTab}}. Ein breites Fenster zeigt alles nebeneinander.

Unter {{label:Coach.YourGames.Title}} verbindet Studio deine verknüpften Lichess-, Chess.com- oder Alias-Konten aus [[page:accounts]] mit Spielernamen, die du über {{label:Coach.YourGames.AddName}} selbst einträgst. Konto-Sammlungen und Konto-Datenbanken werden automatisch berücksichtigt; jede andere Sammlung oder Datenbank in deiner Bibliothek lässt sich als Quelle ein- oder ausschalten. Eine Partie zählt als deine, wenn genau ein Spielername zu deinen Namen passt; bei nicht zugeordneten Partien erscheint ein Hinweis zum Ergänzen eines Namens.

Unter {{label:Coach.Status.Title}} ist die Hintergrundanalyse standardmäßig aktiv und analysiert jeweils eine Partie, solange Studio geöffnet ist:
- Wähle unter [[page:engines]] ({{label:SideBar.Engines}}) eine lokale Schach-Engine aus, falls noch keine installiert ist.
- Die Hintergrundanalyse pausiert automatisch, sobald du manuell einen Partiebericht startest. Du kannst sie jederzeit auch selbst mit {{label:Coach.Status.Pause}} und {{label:Coach.Status.Resume}} anhalten oder fortsetzen.
- Über [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}) kannst du die automatische Analyse hier oder unter [[settings-category:analysis]] ausschalten.
- Standardmäßig prüft Studio Partien der letzten 12 Monate, von den neuesten zuerst. Aktiviere [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}), um auch ältere Partien einzubeziehen.
- [[setting:background-review-strength]] legt fest, wie lange die Engine an jeder Stellung rechnet: {{label:Settings.BackgroundReview.Strength.Quick}} oder {{label:Settings.BackgroundReview.Strength.Own}}, also mit der Grenze, die du zuletzt für einen Bericht gewählt hast. Das gilt für Partien, die ab dann analysiert werden; eine stärkere Analyse dauert länger.

Der Coach kann dein Repertoire mit ChessDB prüfen, einer öffentlichen Datenbank mit bewerteten Stellungen. Bitte ihn darum und sag, welches Repertoire er prüfen soll und ab welchem Verlust ein Zug für dich zählt. Studio fragt ChessDB dann im Hintergrund nach jeder Stellung, in der du am Zug bist, etwa eine pro Sekunde. Beim ersten Mal zeigt es dir, was gesendet wird, und vor deiner Zustimmung wird nichts gesendet. Eine Zeile im Coach-Bereich und auf dieser Seite zeigt, wie weit die Prüfung ist, mit {{label:Coach.Status.Pause}} und {{label:Common.Stop}}. Frag den Coach danach, was er gefunden hat: Er nennt die Züge mit Links zu den Stellungen und kann die ernsten Fälle von deiner Engine ansehen lassen. Sag ihm, welche Züge du absichtlich spielst: Sie kommen nur wieder, wenn ihre Bewertung deutlich schlechter wird.

Der Coach kann deine Engine auf jeder Seite jede Stellung ansehen lassen. Er kann auch eine große Aufgabe selbständig erledigen, zum Beispiel die Kommentare eines ganzen Repertoires übersetzen, Erklärungen ergänzen oder Varianten in viele Partien einfügen. Bitte ihn im Chat darum und sag, welche Kapitel oder Partien du meinst. Der Coach startet dann einen Auftrag: Solange Studio geöffnet ist, bearbeitet er im Hintergrund ein Kapitel oder eine Partie nach der anderen, und du musst ihn nicht zum Weitermachen auffordern. Der Auftrag ändert nur diese Kapitel und Partien, nur auf die Art, um die du gebeten hast, und nie die gespielten Züge. Eine Zeile im Coach-Bereich und auf dieser Seite zeigt, wie weit er ist, mit {{label:Coach.Status.Pause}}, {{label:Coach.Status.Resume}} und {{label:Common.Stop}}. Nach einem Neustart läuft der Auftrag weiter. Ein Kapitel oder eine Partie mit ungespeicherten Änderungen wartet, bis du speicherst, und wenn du die Engine selbst benutzt, hast du Vorrang. Ist das Limit deines KI-Abos erreicht, pausiert der Auftrag und merkt sich seine Stelle. Am Ende listet die Zeile auf, was ausgelassen wurde. Sobald der Auftrag pausiert oder beendet ist, nimmt {{label:Coach.Notebook.Changes.Action.UndoAll}} seine Änderungen zurück, außer in Kapiteln und Partien, die seitdem noch einmal geändert wurden.

Unter {{label:Coach.Insights.Title}} kannst du nach Zeitraum (letzte 30 Partien, letzte 100 Partien oder letzte 12 Monate), Bedenkzeitklasse und Farbe filtern:
- Gesamtgenauigkeit und Genauigkeit nach Partiephase (Eröffnung, Mittelspiel, Endspiel).
- Fehler pro Partie nach Art und nach Phase.
- Anteil der Partien mit Uhrzeiten, Anteil mit Zeitnot sowie Anteil der Fehler in Zeitnot.
- Wie oft du dein Repertoire zuerst verlassen hast und die häufigsten Abweichungsstellen. Klicke auf eine Abweichungsstelle, um die Stellung in deinem Repertoire zu zeigen oder eine der Partien zu öffnen, die dort abgewichen sind. Das Brett zeigt die Stellung vor dem abweichenden Zug.

Zahlen erscheinen ab mindestens 5 passenden ausgewerteten Partien; Veränderungen gegenüber dem vorherigen Zeitraum werden angezeigt, sobald beide Zeiträume genügend Partien enthalten. Wertungszahlen, Gewinnraten und Partieergebnisse werden in den Auswertungen nicht angezeigt.

Unter {{label:Coach.Games.Title}} zeigt Studio bis zu 50 deiner neuesten ausgewerteten Partien. Ein Klick auf eine Zeile öffnet die Partie auf dem Analysebrett mit dem Tab {{label:Board.Analysis.Report}} im Vordergrund.

Wenn du eine Partie öffnest, deren Zugfolge zu einer gespeicherten Analyse passt, öffnet sich die Analyse von selbst, ohne erneuten Engine-Lauf: {{label:Board.Analysis.Report}} zeigt sie an, und ihre Bewertungen und Zugzeichen stehen in der Notation, so wie du es in [[setting:review-marks]] gewählt hast. Sie wird nur angezeigt und nie in der Partie gespeichert, und deine eigenen Zeichen bleiben.
