---
id: puzzles
title: Puzzle e allenamento tattico
summary: Risolvi esercizi tattici con l’allenamento online di ChessRiddle oppure con i database di puzzle offline.
source: 2d4ef8ea80d2d71b
---

Per iniziare a risolvere puzzle, apri [[page:new-tab]] e fai clic su {{label:Home.Card.Puzzle.Title}}.

Quando l’allenamento ChessRiddle è disponibile, puoi passare tra {{label:Puzzle.Source.ChessRiddle}} e {{label:Puzzle.Source.Offline}} usando il selettore della fonte in cima al pannello dei puzzle (oppure fai clic su {{label:Puzzle.Source.UseOffline}} per passare subito ai puzzle offline). Il selettore offre anche {{label:Puzzle.Source.Lessons}} e compare anche quando l'allenamento ChessRiddle non è disponibile.

**{{label:Puzzle.Source.ChessRiddle}}** richiede un account ChessRiddle collegato (puoi collegarlo direttamente dal pannello dei puzzle o su [[page:accounts]]):
- Scegli {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} o {{label:Training.Mistakes}} nel menu delle modalità. Un problema posizionale si risolve con esattamente una mossa.
- In {{label:Training.Mixed}}, decidi prima se il problema è tattico o posizionale. Una risposta sbagliata rende il tentativo errato. {{label:Training.Settings.PositionalPercentage}} nelle impostazioni stabilisce quanti problemi misti sono posizionali.
- Tre modalità allenano a vedere la scacchiera a mente. Ciò che serve è nel pannello sotto la colonna di allenamento, dove dopo l’invio compare il motore.
  - {{label:Training.PreMoves}}: il pannello elenca le ultime mosse giocate, ma la scacchiera mostra ancora la posizione precedente. Risolvi la posizione a cui portano.
  - {{label:Training.Pieceless}}: la scacchiera è vuota e il pannello elenca i pezzi. {{label:Training.ShowPieces}} li mostra.
  - {{label:Training.OpeningBlunder}}: una mossa nell’elenco {{label:Training.OpeningMoves}} è stata un errore del tuo avversario. Selezionala, poi inserisci la confutazione. Con {{label:Training.ShowOpeningMoves}} la scacchiera segue l’elenco. Con {{label:Training.Opening.All}}, sopra l’elenco, puoi allenare una sola apertura o variante.
  - Con {{label:Training.Voice.TurnOn}}, nell’intestazione del pannello, una voce legge le mosse o i pezzi. `Spazio` la avvia e la mette in pausa. Finché non inserisci una mossa, le frecce scorrono l’elenco.
  - Mostrare i pezzi o le mosse, o chiedere un suggerimento, rende il tentativo non classificato.
- In {{label:Training.Evaluation.Mode}} non giochi mosse. Stima la valutazione del motore da -5 a +5 con la barra accanto alla scacchiera o con il numero nel pannello. Più è meglio per il Bianco. La tua stima può scostarsi del 40% dal valore reale, e sempre di 0,7 pedoni. {{label:Training.Settings.ShowMoves}} qui non influisce sul punteggio.
- In {{label:Training.Conversion.Mode}} stai chiaramente meglio, in {{label:Training.Resistance.Mode}} stai peggio. Trova la mossa più forte. Entrambe richiedono esattamente una mossa, che può essere fino a 1 pedone peggiore della migliore, e contano per il tuo punteggio posizionale.
- Dopo un esercizio posizionale, o di {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} o {{label:Training.Resistance.Mode}}, {{label:Training.Explanation.Title}} ti dice a parole perché la soluzione funziona, se chessriddle.com ha un testo. Fai clic sulla mossa accanto per vederla sulla scacchiera. Dopo un problema tattico la spiegazione appare solo se la tua prima mossa era sbagliata o se hai scelto {{label:Training.ShowSolution}} senza inserire una mossa.
- Inserisci le mosse per entrambi i colori sulla scacchiera, poi invia la tua sequenza.
- Con una connessione IA, {{label:Training.CoachFeedback}} permette al Coach di esaminare i problemi della tua serie attuale. Vede ogni variante che hai inviato e perché un problema è andato storto. Dopo ogni problema puoi scrivergli una breve nota: {{label:Training.Note.Title}} dopo uno sbagliato, {{label:Training.Note.Add}} dopo uno risolto, oppure premi `N`. Con {{label:Training.Settings.AskNote}} nelle impostazioni, la nota si apre da sola quando vai avanti dopo un problema sbagliato; {{label:TrainingRun.Skip}} prosegue senza nota. Salvare una nota non avvia il Coach. Anche il Coach può scrivere, modificare o rimuovere una nota del genere quando glielo chiedi. Quando vuoi, chiedigli di rivedere il tuo allenamento di una settimana o di qualsiasi altro periodo: riceve i tuoi risultati accanto a quelli del periodo precedente, tutte le tue note e i problemi sbagliati. Con il tuo account ChessRiddle collegato, ne fanno parte anche i problemi risolti su chessriddle.com, nell'app o in Studio su un altro computer. Contano anche i duelli classificati, le arene concluse sono elencate a parte, mentre Riddle Streak e i duelli non classificati restano esclusi. Quando il Coach nomina uno dei tuoi problemi, fai clic sul suo numero per aprirlo su una scacchiera di analisi.
- Fai clic su {{label:Training.Settings.Title}} per scegliere {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} e {{label:Training.Settings.TimerMode}}.
- Fai clic su {{label:Training.Shortcuts.Title}} (o premi `?`) per vedere le scorciatoie da tastiera dell’allenamento.

**{{label:Puzzle.Source.Offline}}** utilizza database di puzzle locali archiviati in [[setting:puzzles-directory]]:
- Apri il menu a discesa dei database e scegli {{label:Common.AddNew}} per scaricare un database di puzzle dal catalogo oppure fai clic su {{label:Puzzle.ChooseLocalFolder}} per scegliere una cartella locale.
- Fai clic su {{label:SideBar.Settings}} (l’icona dell’ingranaggio) per impostare {{label:Puzzle.RatingRange}}, filtrare per {{label:Puzzle.Theme}} e attivare o disattivare {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} e {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} o {{label:Training.Reply.Slow}}) stabilisce quanto Studio aspetta dopo la tua mossa prima di giocare la risposta dell’avversario. È la stessa impostazione della scheda dei finali.
- Rimuovi il database di puzzle selezionato con {{label:Puzzle.DeleteDatabase}}.
- Con una connessione IA, il tuo Coach personale può leggere il primo risultato di ogni problema: le mosse giocate, un suggerimento o la soluzione mostrata, e il tempo.

**{{label:Puzzle.Source.Lessons}}** allena come flashcard le lezioni del tuo quaderno che hanno una posizione:
- La scacchiera mostra solo la posizione e il lato che muove; il titolo della lezione resta nascosto finché non la riveli.
- Rifletti sulla posizione, poi gioca una mossa. La scacchiera resta poi bloccata finché non fai clic su {{label:LessonTraining.Reveal}}. Una lezione senza linea di mosse passa direttamente a {{label:LessonTraining.Reveal}}.
- Dopo averla rivelata vedi il titolo, la tua nota e la linea salvata, con la tua mossa come variante, e se la tua mossa era quella della lezione. La scacchiera torna libera e il motore parte.
- Valutati con {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} o {{label:Board.Practice.Easy}}, oppure premi da 1 a 4. Le lezioni che sai tornano meno spesso; una lezione valutata {{label:Board.Practice.Again}} torna più avanti nella stessa sessione.
- Scegli in alto {{label:LessonTraining.AllGroups}} o un gruppo delle tue lezioni.
