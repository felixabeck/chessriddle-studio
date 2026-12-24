---
id: play-against-engine
title: Gegen eine Engine spielen
summary: Eine Partie gegen eine lokale Engine oder einen anderen Menschen einrichten, Bedenkzeit und Eröffnungsbuch wählen und ab jeder Stellung spielen.
source: 99ededc7612811bf
---

Um eine Partie zu starten, öffne [[page:new-tab]] und klicke auf {{label:Home.Card.PlayChess.Button}}. Du kannst auch ab jeder beliebigen Stellung auf dem Analysebrett spielen, indem du in der oberen Leiste des Bretts auf {{label:Board.Action.PlayFromHere}} klickst oder einen Zug in der Notation rechtsklickst.

Vor dem Partiestart:
- Wähle für jede Seite {{label:Board.Opponent.Human}} (mit Namen) oder {{label:Common.Engine}} (wähle eine installierte Engine aus [[page:engines]] und passe ihre UCI-Optionen für diese Partie an).
- Klicke auf {{label:Board.Action.ChangeColors}}, um Weiß und Schwarz zu tauschen.
- Unter {{label:Board.Opponent.TimeSettings}} wählt eine menschliche Seite {{label:GoMode.Time}} (mit {{label:GoMode.Time}} und {{label:Board.Opponent.Increment}}) oder {{label:Board.Opponent.Unlimited}}. Eine Engine-Seite wählt {{label:Board.Opponent.PerMove}}: Sie denkt bei jedem Zug eine feste Zeit (3 Sekunden, wenn du nichts änderst, oder stattdessen eine Tiefe oder eine Anzahl Knoten). Oder sie wählt {{label:Board.Opponent.Clock}}: Dann spielt sie wie ein Mensch mit einer Uhr. Spielen beide Seiten mit Uhr, hält {{label:Board.Opponent.SameTimeControl}} ihre Zeiten gleich: Änderst du die Zeit einer Seite, ändert sich die der anderen mit. Spielt eine Engine mit {{label:Board.Opponent.PerMove}}, fehlt die Option, weil diese Engine ihre eigene Zeit behält.
- Für eine Engine-Seite bietet {{label:Board.Opponent.Strength}} die Wahl zwischen {{label:Board.Opponent.FullStrength}} und {{label:Board.Opponent.LimitedStrength}}. Mit {{label:Board.Opponent.LimitedStrength}} stellt ein Schieberegler die Wertungszahl ein, auf der die Engine spielt, zum Beispiel etwa 1500 Elo. Das erscheint nur bei Engines, die eine Stärkebegrenzung unterstützen, etwa Stockfish. CPU-Threads und Hash-Größe der Engine findest du unter {{label:Board.Opponent.AdvancedSettings}}. Maia hat keine volle Stärke: Ihr Schieberegler stellt die Lichess-Wertungszahl des Menschen ein, wie der sie spielt.
- Aktiviere optional {{label:Board.Opponent.EnableOpeningBook}}, wähle eine {{label:Board.Opponent.OpeningBookFile}} und lege {{label:Board.Opponent.OpeningBookMaxPlies}} fest. Ein PGN- oder EPD-Buch gibt der Partie einen zufälligen Anfang. Es wird nicht verwendet, wenn du mit einer eigenen Stellung oder eigenen Zügen beginnst.
- Nutze {{label:Board.Action.EditPosition}} im Menü {{label:Board.Action.More}} der oberen Leiste des Bretts (oder drücke `E`) vor dem Start, wenn du ab einer eigenen Stellung spielen möchtest.
- Klicke zum Loslegen auf {{label:Board.Opponent.StartGame}}.

Während einer Partie:
- Premoves sind aktiv, wenn du als Mensch gegen eine Engine spielst.
- Nutze {{label:Board.Action.TakeBack}} in der oberen Leiste des Bretts, um deinen letzten Zug zurückzunehmen.
- Klicke auf {{label:Board.Opponent.Resign}} (oder {{label:Board.Opponent.Abort}} bei einer Engine-gegen-Engine-Partie), um das Spiel zu beenden.
- Klicke jederzeit auf {{label:Board.Analysis.Analyze}}, um den Tab in den Analysemodus umzuschalten, oder auf {{label:Board.Analysis.Logs}}, um die Engine-Protokolle zu prüfen.
- Wenn eine Partie beendet ist, klicke auf {{label:Home.NewGame}}, um eine neue Partie einzurichten.

Um die Partie als PGN zu kopieren, wähle {{label:Board.Action.CopyPgn}} im Menü {{label:Board.Action.More}} (`Ctrl/Cmd+K`). Vor oder nach einer Partie öffnet {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V`, während das Brett den Fokus hat) die PGN oder FEN aus der Zwischenablage in einem neuen Analyse-Tab. Während einer laufenden Partie ist das nicht möglich.
