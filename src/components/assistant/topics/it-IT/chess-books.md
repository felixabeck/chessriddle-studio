---
id: chess-books
title: Libri di scacchi (PDF)
summary: Apri un libro di scacchi in PDF accanto alla scacchiera, fai clic su un diagramma per portarne la posizione sulla scacchiera e analizzala.
source: 622f521b79d6a351
---

Per aprire un libro di scacchi, scegli {{label:Menu.File}} -> {{label:Menu.File.OpenBook}} oppure fai clic su {{label:Home.Card.OpenBook.Button}} in [[page:new-tab]] e scegli un file PDF. Il libro si apre in una scheda di analisi: la scacchiera a sinistra, le pagine nel pannello {{label:Board.Tabs.Book}} a destra. Studio ricorda la pagina in cui eri, anche dopo un riavvio.

- Studio trova da solo i diagrammi di ogni pagina. Passa il puntatore su un diagramma per vederne il contorno e fai clic.
- Se un diagramma non ha contorno, fai clic su {{label:Book.SelectDiagram}} e disegna un riquadro attorno.
- Una finestra mostra la posizione riconosciuta. Confrontala con il libro, correggi le case se serve, scegli chi ha la mossa e fai clic su {{label:Book.Dialog.Analyse}}. Se il libro mostra la scacchiera dal lato del Nero, fai prima clic su {{label:Book.Dialog.TurnBoard}}.
- La posizione sostituisce la partita sulla scacchiera di questa scheda. Se quella partita ha modifiche non salvate, Studio chiede prima.
- Il riconoscimento avviene su questo computer e non richiede una connessione IA. Con una connessione IA in [[settings-category:coach]], la finestra può anche leggere il diagramma con l'IA. Prima della prima lettura, Studio indica cosa invia.
- Con una connessione IA, {{label:Book.Dialog.AnalyseWithMoves}} legge anche le mosse che il libro dà dopo il diagramma, dalla sua pagina e, se il testo continua, dalla pagina seguente. Studio controlla ogni mossa: una mossa che non si può giocare chiude la sua linea e resta come commento «Poco chiaro nel libro». Prima della prima lettura, Studio indica cosa invia.
- Se il file del libro è stato spostato o rinominato, il pannello offre {{label:Book.OpenAgain}}.
