---
id: play-against-engine
title: Giocare contro un motore
summary: Configura una partita contro un motore locale o un altro giocatore umano, imposta cadenze e libri delle aperture e gioca da qualsiasi posizione.
source: 99ededc7612811bf
---

Per iniziare una partita, apri [[page:new-tab]] e fai clic su {{label:Home.Card.PlayChess.Button}}. Puoi anche giocare da qualsiasi posizione su una scacchiera di analisi facendo clic su {{label:Board.Action.PlayFromHere}} nella barra superiore della scacchiera o facendo clic con il tasto destro su una mossa nella notazione.

Prima di iniziare la partita:
- Per ciascun lato, scegli {{label:Board.Opponent.Human}} (con un nome) oppure {{label:Common.Engine}} (scegli un motore installato da [[page:engines]] e regolane le opzioni UCI per la partita).
- Fai clic su {{label:Board.Action.ChangeColors}} per scambiare Bianco e Nero.
- In {{label:Board.Opponent.TimeSettings}}, un lato umano sceglie {{label:GoMode.Time}} (con {{label:GoMode.Time}} e {{label:Board.Opponent.Increment}}) oppure {{label:Board.Opponent.Unlimited}}. Un lato motore sceglie {{label:Board.Opponent.PerMove}}, in cui pensa un tempo fisso per ogni mossa (3 secondi se non lo cambi, oppure una profondità o un numero di nodi), oppure {{label:Board.Opponent.Clock}}, in cui gioca con l'orologio come una persona. Quando entrambi i lati giocano con l'orologio, {{label:Board.Opponent.SameTimeControl}} mantiene uguali i loro tempi: se cambi il tempo di un lato, cambia anche quello dell'altro. L'opzione non compare mentre un motore gioca con {{label:Board.Opponent.PerMove}}, perché quel motore mantiene il proprio tempo.
- Per un lato motore, {{label:Board.Opponent.Strength}} offre {{label:Board.Opponent.FullStrength}} o {{label:Board.Opponent.LimitedStrength}}. Con {{label:Board.Opponent.LimitedStrength}}, un cursore imposta il punteggio a cui gioca il motore, per esempio circa 1500 Elo. Compare solo per i motori che supportano un limite di forza, come Stockfish. I thread della CPU e la dimensione dell'hash del motore si trovano in {{label:Board.Opponent.AdvancedSettings}}. Maia non ha una forza massima: il suo cursore imposta il punteggio Lichess della persona che imita.
- Facoltativamente seleziona {{label:Board.Opponent.EnableOpeningBook}}, scegli un {{label:Board.Opponent.OpeningBookFile}} e imposta {{label:Board.Opponent.OpeningBookMaxPlies}}. Un libro PGN o EPD dà alla partita un inizio casuale; non viene utilizzato se parti da una tua posizione o da tue mosse.
- Usa {{label:Board.Action.EditPosition}} nel menu {{label:Board.Action.More}} della barra superiore della scacchiera (o premi `E`) prima di avviare se vuoi giocare da una posizione personalizzata.
- Fai clic su {{label:Board.Opponent.StartGame}} per iniziare.

Durante una partita:
- Le premoves sono attive quando giochi come umano contro un motore.
- Usa {{label:Board.Action.TakeBack}} nella barra superiore della scacchiera per annullare la tua ultima mossa.
- Fai clic su {{label:Board.Opponent.Resign}} (o {{label:Board.Opponent.Abort}} in una partita motore contro motore) per terminare la partita.
- Fai clic su {{label:Board.Analysis.Analyze}} in qualsiasi momento per passare la scheda alla modalità di analisi, oppure su {{label:Board.Analysis.Logs}} per consultare i log del motore.
- Quando la partita termina, fai clic su {{label:Home.NewGame}} per impostare una nuova partita.

Per copiare la partita come PGN, scegli {{label:Board.Action.CopyPgn}} nel menu {{label:Board.Action.More}} (`Ctrl/Cmd+K`). Prima o dopo una partita, {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V` mentre la scacchiera ha il focus) apre il PGN o il FEN dagli appunti in una nuova scheda di analisi. Non è disponibile mentre una partita è in corso.
