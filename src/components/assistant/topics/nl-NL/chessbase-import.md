---
id: chessbase-import
title: Databases uit ChessBase importeren
summary: Importeer een ChessBase-database of -archief rechtstreeks in een Studio-database.
source: 82575b7dc213ad38
---

ChessRiddle Studio importeert ChessBase-databases (`.cbh`, `.2cbh`) en ChessBase-archieven (`.cbv`, `.cbz`) rechtstreeks. Varianten, commentaar in alle talen, tekens, gekleurde pijlen en velden, engine-evaluaties en tijdannotaties gaan mee.

Zo importeer je uit ChessBase:
1. Open [[page:library]], klik op {{label:Library.AddDatabase}} en ga naar de tab {{label:Common.Local}}.
2. Kies het `.cbh`- of `.2cbh`-bestand van de database, of een `.cbv`- of `.cbz`-archief. Je kunt het bestand ook naar het venster slepen.
3. Geef de database een {{label:Common.Name}}. Voer bij een `.cbz`-archief ook het {{label:Databases.Add.ArchivePassword}} in.
4. Klik op {{label:Databases.Add.Convert}}.

Studio leest een tijdelijke kopie van de database en wijzigt je ChessBase-bestanden nooit. Een grote database zoals de Mega Database duurt even en vraagt vrije schijfruimte voor die kopie.

Studio kan geen `.cbone`- of `.cbf`-databases importeren. Sla ze in ChessBase op als `.cbh`-database, of exporteer ze als PGN, en importeer dat bestand. Kies je er toch een, dan opent Studio “{{label:ChessBaseGuide.Title}}” met uitleg.

De geïmporteerde database verschijnt in [[page:library]], waar je de partijen, spelers en toernooien kunt bekijken of haar als {{label:Databases.Settings.ReferenceDatabase}} kunt instellen. Wil je je partijen ergens anders gebruiken, exporteer de database dan als PGN.

Openingsboeken (`.ctg`) worden niet geïmporteerd; Studio leest ze waar ze staan en wijzigt ze nooit. Voeg een boek aan de openingsverkenner van het bord toe met {{label:Board.Database.AddBook}}, of kies het als {{label:Board.Opponent.OpeningBookFile}} als je tegen een engine speelt. Bewaar de `.ctg`-, `.cto`- en `.ctb`-bestanden van het boek in één map.
