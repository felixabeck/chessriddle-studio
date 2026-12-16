---
id: chessbase-import
title: Importare database da ChessBase
summary: Importa un database o un archivio ChessBase direttamente in un database di Studio.
source: 82575b7dc213ad38
---

ChessRiddle Studio importa direttamente i database ChessBase (`.cbh`, `.2cbh`) e gli archivi ChessBase (`.cbv`, `.cbz`). Vengono importati varianti, commenti in ogni lingua, simboli, frecce e case colorate, valutazioni del motore e annotazioni sul tempo.

Segui questi passaggi per importare da ChessBase:
1. Apri [[page:library]], fai clic su {{label:Library.AddDatabase}} e passa alla scheda {{label:Common.Local}}.
2. Scegli il file `.cbh` o `.2cbh` del database, oppure un archivio `.cbv` o `.cbz`. Puoi anche trascinare il file sulla finestra.
3. Dai un {{label:Common.Name}} al database. Per un archivio `.cbz`, inserisci anche la {{label:Databases.Add.ArchivePassword}}.
4. Fai clic su {{label:Databases.Add.Convert}}.

Studio legge una copia temporanea del database e non modifica mai i tuoi file ChessBase. Un database grande come il Mega Database richiede tempo e spazio libero su disco per quella copia.

Studio non può importare database `.cbone` o `.cbf`. Salvali in ChessBase come database `.cbh`, oppure esportali in PGN, e importa quel file. Se ne scegli uno, Studio apre la finestra {{label:ChessBaseGuide.Title}}.

Il database importato compare in [[page:library]], dove puoi esplorarne partite, giocatori e tornei o impostarlo come tuo {{label:Databases.Settings.ReferenceDatabase}}. Per usare le tue partite altrove, esporta il database in PGN.

I libri delle aperture (`.ctg`) non vengono importati; Studio li legge dove si trovano e non li modifica mai. Aggiungine uno all’esploratore delle aperture della scacchiera con {{label:Board.Database.AddBook}}, oppure sceglilo come {{label:Board.Opponent.OpeningBookFile}} quando giochi contro un motore. Tieni i file `.ctg`, `.cto` e `.ctb` del libro in una sola cartella.
