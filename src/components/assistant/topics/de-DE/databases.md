---
id: databases
title: Datenbanken, Explorer, Stellungssuche, Spieler und Turniere
summary: Partiedatenbanken hinzufügen oder herunterladen, Referenzdatenbank wählen, Stellungen im Explorer suchen sowie Partien, Spieler und Turniere durchsuchen.
source: 9170b4b79c5e4af2
---

Datenbanken befinden sich neben deinen PGN-Dateien in [[page:library]] ({{label:SideBar.Library}}) und werden unter [[setting:databases-directory]] gespeichert.

Um eine Datenbank hinzuzufügen, öffne [[page:library]] und klicke auf {{label:Library.AddDatabase}}:
- {{label:Databases.Add.Web}}: Kuratierte Partiedatenbanken aus dem Katalog herunterladen.
- {{label:Common.Local}}: Eine lokale PGN-Datei auswählen (einschließlich `.pgn.zst` oder `.pgn.bz2`), {{label:Common.Name}} und optional eine {{label:Common.Description}} eingeben und auf {{label:Databases.Add.Convert}} klicken.

Wähle eine Datenbank in [[page:library]] aus, um sie zu verwalten:
- Aktiviere {{label:Databases.Settings.ReferenceDatabase}}, um sie zur Standard-Referenzdatenbank für den Explorer, den Repertoire-Aufbau, Neuerungen im Partiebericht und den Coach zu machen.
- Aktiviere {{label:Databases.Settings.Indexed}}, um Suchindizes für schnellere Abfragen anzulegen oder zu entfernen.
- Klicke auf {{label:Databases.Settings.Explore}}, um die Tabellenansicht der Datenbank zu öffnen.
- Nutze unter {{label:Databases.Settings.Actions}} die Optionen {{label:Databases.Settings.AddGames}} zum Anhängen von PGN-Dateien, {{label:Databases.Settings.ExportPGN}} für den PGN-Export oder {{label:Common.Delete}}, um die Datenbank zu entfernen.
- Nutze unter {{label:Databases.Settings.AdvancedTools}} die Funktionen {{label:Databases.Settings.MergePlayers}} zum Zusammenführen doppelter Spielereinträge sowie {{label:Databases.Settings.RemoveDup}} und {{label:Databases.Settings.RemoveEmpty}} zum Bereinigen von Partien.

Wechsle in der Tabellenansicht der Datenbank zwischen {{label:Common.Games}}, {{label:Databases.Card.Players}} und {{label:Databases.Settings.Events}}:
- Durchsuche und sortiere Partien, sieh dir eine Vorschau an (die Vorschau kann ihre Züge mit dem Auge-Button ausblenden, [[setting:hide-preview-moves]]) oder öffne sie auf dem Analysebrett. Über {{label:Common.MoreOptions}} erreichst du weitere Filter, darunter {{label:Databases.Game.Event}} (jede Ausgabe eines wiederkehrenden Turniers steht mit ihrem Jahr in der Liste); sind sie eingeklappt, zeigt ein Punkt am Knopf, dass einer davon gesetzt ist. {{label:Databases.Game.SearchByPosition}} öffnet ein Brett, dessen Bereich {{label:Board.Tabs.Database}} die Partien dieser Datenbank zu der Stellung zeigt, die du dort aufbaust oder spielst.
- Wähle unter {{label:Databases.Card.Players}} einen Spieler aus, um {{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} und {{label:Home.Personal.Openings}} (einen interaktiven Eröffnungsbaum) sowie FIDE-Daten über {{label:Databases.FIDE.Info}} einzusehen. Verwende {{label:Databases.OpeningTree.Prepare}} unter {{label:Home.Personal.Openings}}, um die gewählte Variante, Farbe und den Zeitraum {{label:Databases.OpeningTree.Since}} zu übernehmen.
- Für die offiziellen FIDE-Wertungen eines Spielers öffnest du {{label:Databases.FIDE.Info}} und wählst den passenden Spieler mit {{label:Databases.FIDE.ThisIsThePlayer}}. Studio merkt sich die Wahl, zeigt die aktuellen FIDE-Wertungen unter dem Namen des Spielers und den Wertungsverlauf in {{label:Databases.FIDE.Info}}. Mit {{label:Databases.FIDE.Change}} und {{label:Databases.FIDE.Unlink}} korrigierst du die Wahl.
- Suche unter {{label:Databases.Settings.Events}} nach Namen und sortiere nach Datum, Spielern, Partien oder Durchschnitts-Elo. Wähle ein Turnier, um seine Partien zu sehen: Doppelklicke eine Partie oder drücke Enter, um sie zu öffnen, und klicke auf den Stift ({{label:Databases.Game.EditData}}) oder drücke F2, um ihre Partiedaten zu bearbeiten. {{label:Databases.Tournament.ShowInGameList}} bei einem Turnier öffnet {{label:Common.Games}}, gefiltert auf dieses Turnier.

Öffne auf der Spielerkarte den Tab {{label:Home.Personal.Preparation}}, um seine Partien mit deinen Repertoire-Dateien abzugleichen:
- Wähle die Farbe des Gegners, den Zeitraum {{label:Databases.OpeningTree.Since}} und (bei verknüpften Online-Konten) {{label:Databases.OpeningTree.OverTheBoard}}, {{label:Databases.OpeningTree.Online}} oder {{label:Databases.Preparation.Both}}. Klicke auf {{label:Databases.Preparation.Refresh}}, um den Abgleich erneut auszuführen, oder klicke auf {{label:Databases.OpeningTree.Prepare}}, um die Grundstellung auf einem Analysebrett mit der Farbe und dem Zeitraum {{label:Databases.OpeningTree.Since}} dieses Tabs zu öffnen.
- Erhöhe {{label:Databases.Preparation.MinGames}}, um Varianten und Lücken auszublenden, die der Gegner nur selten gespielt hat; deine Datei klappt diese Varianten ein und das Training lässt sie aus.
- Sieh dir die Varianten an, die der Gegner spielt, sowie {{label:Databases.Preparation.GapsTitle}}. Klicke auf eine Zeile, um deine Repertoire-Datei an dieser Stellung mit ausgeblendeten Nebenvarianten zu öffnen; im Notationskopf wechselst du zwischen {{label:Notation.PreparationOpponentLines}} und {{label:Notation.PreparationAllLines}}.
- Klicke auf {{label:Databases.Preparation.TrainLines}}, um eine zeitbegrenzte Übungseinheit über genau diese Varianten zu starten; deine Antworten zählen für den normalen Lernplan.
- Um dich auf einen Gegner vorzubereiten, der nur ein Lichess- oder Chess.com-Konto hat, klicke in [[page:library]] auf {{label:Library.OnlineOpponent}}, suche sein Konto, lade seine Partien herunter und öffne seine Karte direkt im Tab {{label:Home.Personal.Preparation}} (bei erneuter Eingabe desselben Kontos öffnet sich die Karte ohne erneuten Download).

Öffne auf dem Analysebrett {{label:Board.Tabs.Database}}, um den Eröffnungs-Explorer zu nutzen:
- Wähle {{label:Board.Database.LichessAll}} oder {{label:Board.Database.LichessMaster}} im Quellenmenü und unter {{label:Board.Database.Compare}} (die Online-Explorer von Lichess erfordern ein angemeldetes Lichess-Konto unter [[page:accounts]]).
- {{label:Board.Database.Stats}} (Zugstatistiken) stehen oben und {{label:Board.Database.Games}} (passende Partien) darunter; solange beide Bereiche sichtbar sind, ziehe die Trennlinie dazwischen, um die Höhe aufzuteilen. Nutze {{label:Board.Database.HideGames}} oder {{label:Board.Database.ShowGames}}, um die Partienliste aus- oder einzublenden, und das Zahnrad für die Einstellungen, um die Quellensteuerung ein- oder auszuklappen — beides liegt in der Kopfzeile des Bereichs, wenn das Panel eine eigene Kachel ist, und in der oberen Steuerungszeile, wenn es in den Tabs liegt. Die Spalte {{label:Board.Area.Notation}} zeigt die Züge ab der Brettstellung, mit dem nächsten Zug in Fettschrift.
- Klicke auf {{label:Board.Database.Compare}}, um zwei Quellen nebeneinander anzuzeigen, oder öffne {{label:Board.Database.Local.Position}}, um zwischen {{label:Board.Database.Local.Exact}} und {{label:Board.Database.Local.Partial}} umzuschalten (einschließlich {{label:Board.Database.Local.SimilarStructure}} für die Bauernstruktursuche und {{label:Fen.Empty}} für eigene Muster).
- Du kannst {{label:Board.Tabs.Database}} auf dem Analysebrett auch als eigenen Bereich anzeigen und mit {{label:Board.Area.ReturnToTabs}} wieder in die Tabs zurücklegen.
- Wenn {{label:Databases.OpeningTree.Prepare}} ein Brett für einen Datenbankspieler öffnet, zeigt der Explorer zuerst deine Referenzdatenbank als weitere Spalte neben den Partien des Gegners; klicke auf {{label:Board.Database.RemoveReference}}, um eine Spalte auszublenden, oder auf {{label:Board.Database.AddColumn}}, um eine weitere hinzuzufügen.
