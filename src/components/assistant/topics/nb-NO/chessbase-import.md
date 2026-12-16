---
id: chessbase-import
title: Importere databaser fra ChessBase
summary: Importer en ChessBase-database eller et ChessBase-arkiv direkte til en Studio-database.
source: 82575b7dc213ad38
---

ChessRiddle Studio importerer ChessBase-databaser (`.cbh`, `.2cbh`) og ChessBase-arkiver (`.cbv`, `.cbz`) direkte. Varianter, kommentarer på alle språk, symboler, fargede piler og felt, motorvurderinger og tidsangivelser blir med.

Slik importerer du fra ChessBase:
1. Åpne [[page:library]], klikk på {{label:Library.AddDatabase}} og bytt til fanen {{label:Common.Local}}.
2. Velg databasens `.cbh`- eller `.2cbh`-fil, eller et `.cbv`- eller `.cbz`-arkiv. Du kan også slippe filen på vinduet.
3. Gi databasen et {{label:Common.Name}}. For et `.cbz`-arkiv skriver du også inn {{label:Databases.Add.ArchivePassword}}.
4. Klikk på {{label:Databases.Add.Convert}}.

Studio leser en midlertidig kopi av databasen og endrer aldri ChessBase-filene dine. En stor database som Mega Database tar tid og trenger ledig diskplass til kopien.

Studio kan ikke importere `.cbone`- eller `.cbf`-databaser. Lagre dem som en `.cbh`-database i ChessBase, eller eksporter dem som PGN, og importer den filen. Hvis du velger en av dem, åpner Studio dialogen {{label:ChessBaseGuide.Title}}.

Den importerte databasen vises i [[page:library]], der du kan utforske partier, spillere og turneringer eller angi den som {{label:Databases.Settings.ReferenceDatabase}}. For å bruke partiene andre steder eksporterer du databasen som PGN.

Åpningsbøker (`.ctg`) importeres ikke; Studio leser dem der de ligger og endrer dem aldri. Legg til en bok i åpningsutforskeren ved brettet med {{label:Board.Database.AddBook}}, eller velg den som {{label:Board.Opponent.OpeningBookFile}} når du spiller mot en motor. Ha bokens filer `.ctg`, `.cto` og `.ctb` i samme mappe.
