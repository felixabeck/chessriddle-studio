---
id: chessbase-import
title: Datenbanken aus ChessBase importieren
summary: Importiere eine ChessBase-Datenbank oder ein ChessBase-Archiv direkt in eine Studio-Datenbank.
source: 82575b7dc213ad38
---

ChessRiddle Studio importiert ChessBase-Datenbanken (`.cbh`, `.2cbh`) und ChessBase-Archive (`.cbv`, `.cbz`) direkt. Varianten, Kommentare in jeder Sprache, Symbole, farbige Pfeile und Felder, Engine-Bewertungen und Zeitangaben kommen mit.

Gehe für den Import aus ChessBase so vor:
1. Öffne [[page:library]], klicke auf {{label:Library.AddDatabase}} und wechsle zum Tab {{label:Common.Local}}.
2. Wähle die `.cbh`- oder `.2cbh`-Datei der Datenbank oder ein `.cbv`- oder `.cbz`-Archiv. Du kannst die Datei auch auf das Fenster ziehen.
3. Vergib einen {{label:Common.Name}}. Gib bei einem `.cbz`-Archiv auch das {{label:Databases.Add.ArchivePassword}} ein.
4. Klicke auf {{label:Databases.Add.Convert}}.

Studio liest eine vorübergehende Kopie der Datenbank und verändert deine ChessBase-Dateien nie. Eine große Datenbank wie die Mega Database braucht eine Weile und freien Speicherplatz für diese Kopie.

Studio kann `.cbone`- und `.cbf`-Datenbanken nicht importieren. Speichere sie in ChessBase als `.cbh`-Datenbank oder exportiere sie als PGN und importiere diese Datei. Wenn du eine davon auswählst, öffnet Studio den Dialog {{label:ChessBaseGuide.Title}}.

Die importierte Datenbank erscheint in [[page:library]], wo du Partien, Spieler und Turniere durchsuchen oder sie als deine {{label:Databases.Settings.ReferenceDatabase}} festlegen kannst. Um deine Partien woanders zu nutzen, exportiere die Datenbank als PGN.

Eröffnungsbücher (`.ctg`) werden nicht importiert; Studio liest sie dort, wo sie liegen, und ändert sie nie. Füge ein Buch mit {{label:Board.Database.AddBook}} zum Eröffnungs-Explorer am Brett hinzu oder wähle es als {{label:Board.Opponent.OpeningBookFile}}, wenn du gegen eine Engine spielst. Lass die Dateien `.ctg`, `.cto` und `.ctb` des Buchs in einem Ordner.
