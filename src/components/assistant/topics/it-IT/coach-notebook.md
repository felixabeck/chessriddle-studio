---
id: coach-notebook
title: Coach: il tuo taccuino
summary: Conserva i tuoi principi scacchistici, le lezioni con posizione, gli appunti di studio e le note di partita con il conteggio degli errori in Studio, con backup giornalieri ed esportazione in Markdown.
source: 5194e2f19faa667c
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

Con una connessione IA puoi portare nel taccuino gli appunti che tieni altrove, come un documento di allenamento:
- Apri il menu {{label:Coach.Notebook.Menu.Label}} e scegli {{label:Coach.Notebook.Menu.Import}}. Scegli un documento Word (.docx), un file di testo (.txt) o un file Markdown (.md), oppure incolla del testo. I file PDF non si possono importare; un’immagine in un documento diventa la parola `[picture]` e l’immagine stessa non viene inviata.
- La finestra mostra la dimensione del testo e in quante parti viene letto. Non viene inviato nulla prima che tu faccia clic sul pulsante che nomina la tua connessione; poi il testo va a quel fornitore parte per parte. Il Coach personale deve essere attivo per quella connessione.
- Il modello ordina i tuoi appunti in principi, lezioni e appunti con le tue parole, e propone un piano di allenamento quando gli appunti descrivono come ti alleni. Non aggiunge consigli propri. Una lezione importata parte senza posizione.
- Poi Studio segna le proposte già presenti nel tuo taccuino e le copie successive di una proposta che compare due volte nel testo; queste partono disattivate e la prima copia resta attiva, a meno che non sia già nel taccuino. Il modello segna anche le proposte che dicono la stessa cosa o si contraddicono, con il suo motivo. Fai clic su {{label:Coach.Import.SkipCompare}} per aprire l’esame senza i segni del modello.
- Nell’esame, attiva o disattiva ogni proposta e fai clic su {{label:Coach.Import.Review.Edit}} per cambiarne titolo, note, gruppo o tipo. Esamina un piano proposto con {{label:PersonalCoach.Proposal.Review}} e guarda sotto {{label:Coach.Import.Review.NotImported}} cosa è stato escluso.
- {{label:Coach.Import.Save.Button}} salva in una volta tutte le proposte attive come voci tue, con una fonte che nomina l’importazione, il file (o il testo incollato) e la data. Prima non si salva nulla, e chiudere l’esame chiede una conferma.

Scrivi una nota di partita da una scacchiera di analisi senza modificare la partita:
- Apri {{label:Board.Action.More}} e scegli {{label:Board.Action.GameNote}} per scrivere o modificare la nota della partita aperta.
- Fai clic su {{label:Board.Analysis.Report.Note}} su un momento chiave nel pannello {{label:Board.Analysis.Report}} per aggiungere uno spunto precompilato per quella mossa.
- Fai clic con il tasto destro su una mossa della linea principale e scegli {{label:Coach.Notebook.GameNote.AddTakeaway}} per aggiungere uno spunto su quella mossa. Le mosse nelle varianti secondarie non hanno questa voce.
- Scrivi una {{label:Coach.Notebook.GameNote.ConclusionLabel}}, aggiungi {{label:Coach.Notebook.GameNote.TakeawaysLabel}} per mosse della linea principale o per l'intera partita con un tipo di errore, e valuta a mano i tuoi principi in evidenza come {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}} o {{label:Coach.Notebook.GameNote.NotRated}}.
- Studio inizia con quattro tipi di errore predefiniti nella lingua dell'interfaccia: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} e {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Scegli {{label:Coach.Notebook.GameNote.ManageCategories}} nella finestra della nota o accanto al conteggio per aggiungere, rinominare, riordinare o rimuovere categorie; rinominare conserva tutti i conteggi, mentre rimuovere conserva il testo dello spunto e ne cancella la categoria.
- Una nota di partita appartiene alle mosse della partita, non a un file o a una voce del database. Due partite con le stesse mosse condividono la stessa nota. Se in seguito modifichi le mosse di una partita, la partita modificata inizia senza nota e la nota precedente resta in {{label:Coach.Notebook.Tab.GameNotes}}.

Con una connessione IA, le partite che hai commentato tu stesso possono diventare note di partita senza riscriverle:
- Nella scheda {{label:Coach.Notebook.Tab.GameNotes}}, fai clic su {{label:Coach.GameImport.Entry}} e scegli una fonte delle tue partite da {{label:Coach.Section.MyGames}}. Il Coach personale deve essere attivo per la connessione.
- Studio esamina le 2.000 partite più recenti di quella fonte su questo computer. Legge una partita solo se è tua e contiene almeno 40 caratteri dei tuoi commenti. Una partita che ha già una nota di partita viene esclusa; di due partite con le stesse mosse si legge solo la più recente. Se la partita intera è troppo lunga da inviare, parte la sua linea principale con tutti i suoi commenti ma senza le varianti; una partita la cui linea principale è troppo lunga con i suoi commenti viene esclusa invece di essere inviata senza. La finestra mostra quante partite sono state esaminate e perché alcune sono state escluse.
- Non viene inviato nulla prima che tu faccia clic sul pulsante che nomina la tua connessione. Poi ogni partita va a quel fornitore con le sue mosse, le intestazioni e i tuoi commenti, una partita alla volta, al massimo 200 partite per ciclo. Fai clic su {{label:Coach.GameImport.Stop}} per fermarti; le partite lette fin lì restano nella revisione.
- Il modello usa solo ciò che hai scritto nei tuoi commenti. Scrive una conclusione e degli insegnamenti con le tue parole e non aggiunge valutazioni o consigli propri. Un insegnamento riceve uno dei tuoi tipi di errore solo quando il tuo commento lo rende chiaro. Le partite vecchie non ricevono valutazioni dei principi.
- In {{label:Coach.GameImport.Review.Title}}, attiva o disattiva ogni nota proposta e modificane la conclusione e gli insegnamenti. Gli elenchi sotto mostrano quali partite non contenevano nulla da annotare e quali non è stato possibile leggere.
- Il pulsante di salvataggio salva insieme tutte le note attive. Prima non viene salvato nulla, una nota di partita esistente non viene mai sovrascritta e chiudere la revisione chiede conferma una volta. Il ciclo successivo prosegue con le partite che non hanno ancora una nota di partita.

Usa la scheda {{label:Coach.Notebook.Tab.GameNotes}} per rivedere le note e individuare schemi ricorrenti:
- Cerca per nomi dei giocatori, conclusione e testo degli spunti, modifica o elimina note, oppure mostra la posizione di uno spunto su una piccola scacchiera.
- Fai clic su {{label:Common.OpenGame}} per aprire una copia delle mosse salvate in una nuova scheda di analisi (non la tua partita annotata). Fai clic su {{label:Coach.Notebook.Action.OpenInAnalysis}} su uno spunto per aprire quella copia alla sua mossa.
- {{label:Coach.Notebook.Tally.Title}} conta gli spunti per categoria sulle note di {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}} o {{label:Coach.Notebook.Tally.WindowAll}} partite e mostra barre accanto ai numeri.

Apri il menu {{label:Coach.Notebook.Menu.Label}} per esportare o controllare i backup:
- Scegli {{label:Coach.Notebook.Menu.Export}} per salvare un documento Markdown con tutte le voci attive, un'appendice delle voci archiviate e le tue note di partita.
- Studio salva automaticamente un backup giornaliero prima della prima modifica di ogni giorno e conserva i sette backup più recenti. Prima di aggiornare il formato del taccuino per le note di partita, Studio salva anche un backup separato (`notebook-before-v2.db3`) nella cartella dei backup. Il menu mostra la data del backup più recente.
- Se il file del taccuino è danneggiato, Studio lo lascia intatto e offre due azioni di ripristino: ripristinare il backup valido più recente oppure scegliere {{label:Coach.Notebook.Recovery.StartEmpty}}. Entrambe le azioni conservano il file danneggiato come copia separata.
