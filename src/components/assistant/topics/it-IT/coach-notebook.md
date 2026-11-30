---
id: coach-notebook
title: Coach: il tuo taccuino
summary: Conserva i tuoi principi scacchistici, le lezioni con posizione, gli appunti di studio e le note di partita con il conteggio degli errori in Studio, con backup giornalieri ed esportazione in Markdown.
source: cb73c4e8e23dc32b
---

Apri [[page:coach]] ({{label:SideBar.Coach}}) e passa a [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) per tenere in un solo posto i tuoi principi scacchistici, le lezioni su posizione, gli appunti di studio e le note di partita. Il taccuino parte vuoto, resta su questo computer e funziona senza alcuna connessione AI.

Il taccuino ha quattro schede con contatori:
- {{label:Coach.Notebook.Tab.Principles}}: regole e abitudini con cui vuoi giocare. Metti in evidenza fino a cinque principi con il pulsante del bersaglio: un principio in evidenza mostra sulla sua scheda un bersaglio pieno e {{label:Coach.Notebook.Badge.InFocus}}, e la scheda resta al suo posto. Al caricamento dell'elenco i principi in evidenza vengono per primi. Studio ne consiglia circa tre; archiviare un principio lo toglie dall'evidenza. Un principio mostra «rispettato in N di M partite valutate» sulle dieci note di partita più recenti che lo valutano.
- {{label:Coach.Notebook.Tab.Lessons}}: posizioni chiave con una sequenza di mosse facoltativa e note. Fai clic su {{label:Coach.Notebook.Action.OpenInAnalysis}} su una scheda lezione per aprire quella posizione e la sua linea in una nuova scheda di analisi.
- {{label:Coach.Notebook.Tab.Notes}}: appunti liberi di studio, riflessioni e promemoria.
- {{label:Coach.Notebook.Tab.GameNotes}}: conclusioni, spunti sulle singole mosse, valutazioni dei principi e conteggio degli errori delle tue partite.

Fai clic su {{label:Coach.Notebook.Action.New}} per creare un principio, una lezione o un appunto, oppure su {{label:Coach.Notebook.Action.Edit}} su una scheda per modificarla:
- Aggiungi un'etichetta di gruppo facoltativa per organizzare le schede sotto intestazioni di gruppo, con le voci senza gruppo per prime. I gruppi esistenti vengono proposti come suggerimenti.
- Scrivi le note in testo semplice con formattazione leggera: paragrafi, elenchi `-` e `1.`, `**grassetto**`, `*corsivo*` e codice in linea tra apici inversi.
- Usa il campo di ricerca per filtrare per titolo, note, gruppo o fonte.
- Usa {{label:Coach.Notebook.Action.Archive}} per nascondere le voci non più attive, attiva {{label:Coach.Notebook.ShowArchived}} per rivederle e fai clic su {{label:Coach.Notebook.Action.Restore}} per ripristinarle. {{label:Coach.Notebook.Action.Delete}} chiede conferma una sola volta ed elimina definitivamente.

Per salvare una posizione direttamente da una scacchiera di analisi, apri {{label:Board.Action.More}} nella barra superiore e scegli {{label:Board.Action.SavePositionToNotebook}}. Studio precompila la posizione selezionata, l'orientamento della scacchiera, fino a dieci mosse successive e una fonte tratta dalle intestazioni della partita senza modificare la partita.

Con una connessione IA, una lezione può prendere la sua posizione da un’immagine, per esempio uno screenshot di un libro o di un corso online:
- Nella finestra della lezione, fai clic su {{label:Coach.Notebook.Picture.Paste}} (o premi Ctrl/Cmd+V fuori da un campo di testo) oppure su {{label:Coach.Notebook.Picture.Choose}} per scegliere un file JPEG, PNG o WebP. L’immagine appare nella finestra e, appena una posizione viene letta, la scacchiera piccola compare accanto.
- Fai clic sul pulsante con il nome della tua connessione per leggere la posizione. Prima che la prima immagine vada a una connessione, Studio chiede una volta ({{label:Coach.Notebook.Picture.Notice.Title}}).
- La posizione compare in {{label:Coach.Notebook.Dialog.PositionLabel}}, e {{label:Common.Undo}} riporta ciò che il campo conteneva prima. Correggi in quel campo un pezzo letto male; {{label:Coach.Notebook.Dialog.SideToMove}}, presente in ogni lezione, stabilisce a chi tocca muovere.
- Studio non salva mai l’immagine: sparisce quando la rimuovi, scegli un altro tipo o chiudi la finestra.

Scrivi una nota di partita da una scacchiera di analisi senza modificare la partita:
- Apri {{label:Board.Action.More}} e scegli {{label:Board.Action.GameNote}} per scrivere o modificare la nota della partita aperta.
- Fai clic su {{label:Board.Analysis.Report.Note}} su un momento chiave nel pannello {{label:Board.Analysis.Report}} per aggiungere uno spunto precompilato per quella mossa.
- Fai clic con il tasto destro su una mossa della linea principale e scegli {{label:Coach.Notebook.GameNote.AddTakeaway}} per aggiungere uno spunto su quella mossa. Le mosse nelle varianti secondarie non hanno questa voce.
- Scrivi una {{label:Coach.Notebook.GameNote.ConclusionLabel}}, aggiungi {{label:Coach.Notebook.GameNote.TakeawaysLabel}} per mosse della linea principale o per l'intera partita con un tipo di errore, e valuta a mano i tuoi principi in evidenza come {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}} o {{label:Coach.Notebook.GameNote.NotRated}}.
- Studio inizia con quattro tipi di errore predefiniti nella lingua dell'interfaccia: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} e {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Scegli {{label:Coach.Notebook.GameNote.ManageCategories}} nella finestra della nota o accanto al conteggio per aggiungere, rinominare, riordinare o rimuovere categorie; rinominare conserva tutti i conteggi, mentre rimuovere conserva il testo dello spunto e ne cancella la categoria.
- Una nota di partita appartiene alle mosse della partita, non a un file o a una voce del database. Due partite con le stesse mosse condividono la stessa nota. Se in seguito modifichi le mosse di una partita, la partita modificata inizia senza nota e la nota precedente resta in {{label:Coach.Notebook.Tab.GameNotes}}.

Usa la scheda {{label:Coach.Notebook.Tab.GameNotes}} per rivedere le note e individuare schemi ricorrenti:
- Cerca per nomi dei giocatori, conclusione e testo degli spunti, modifica o elimina note, oppure mostra la posizione di uno spunto su una piccola scacchiera.
- Fai clic su {{label:Common.OpenGame}} per aprire una copia delle mosse salvate in una nuova scheda di analisi (non la tua partita annotata). Fai clic su {{label:Coach.Notebook.Action.OpenInAnalysis}} su uno spunto per aprire quella copia alla sua mossa.
- {{label:Coach.Notebook.Tally.Title}} conta gli spunti per categoria sulle note di {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}} o {{label:Coach.Notebook.Tally.WindowAll}} partite e mostra barre accanto ai numeri.

Apri il menu {{label:Coach.Notebook.Menu.Label}} per esportare o controllare i backup:
- Scegli {{label:Coach.Notebook.Menu.Export}} per salvare un documento Markdown con tutte le voci attive, un'appendice delle voci archiviate e le tue note di partita.
- Studio salva automaticamente un backup giornaliero prima della prima modifica di ogni giorno e conserva i sette backup più recenti. Prima di aggiornare il formato del taccuino per le note di partita, Studio salva anche un backup separato (`notebook-before-v2.db3`) nella cartella dei backup. Il menu mostra la data del backup più recente.
- Se il file del taccuino è danneggiato, Studio lo lascia intatto e offre due azioni di ripristino: ripristinare il backup valido più recente oppure scegliere {{label:Coach.Notebook.Recovery.StartEmpty}}. Entrambe le azioni conservano il file danneggiato come copia separata.
