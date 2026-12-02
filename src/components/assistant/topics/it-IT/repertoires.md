---
id: repertoires
title: Repertori di apertura
summary: Crea un repertorio, gestiscilo come file o come un unico albero, importa e aggiungi linee, dai un nome alle posizioni e lavora su una parte, costruisci la copertura rispetto a un database di riferimento, allenati con la ripetizione dilazionata, tieni più risposte tue in una stessa posizione e monitora varianti aperte, trasposizioni e segni di revisione.
source: 9f6c355cc196d048
---

I repertori sono file PGN di tipo Repertorio che aggiungono la scheda {{label:Board.Tabs.Practice}} alla scacchiera di analisi.

Per creare un repertorio, apri [[page:new-tab]] e fai clic su {{label:Home.Card.NewRepertoire.Title}} (oppure crea un file di repertorio in [[page:library]]). Inserisci un {{label:Common.Name}}, scegli {{label:Common.WHITE}} o {{label:Common.BLACK}}, seleziona o incolla facoltativamente un PGN sotto {{label:Home.Card.NewRepertoire.FromPgn}} e fai clic su {{label:Common.Create}}. Puoi anche importare un PGN da {{label:Home.Card.ImportGame.Title}} attivando {{label:Import.SaveToCollection}} con tipo file {{label:Files.FileType.Repertoire}}.

Costruisci il tuo repertorio in {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}}:
- Fai clic su {{label:Board.Practice.Build.ImportPgn}} per unire un file PGN o partite incollate nel repertorio aperto (funziona con o senza database di riferimento).
- Imposta un {{label:Databases.Settings.ReferenceDatabase}} in [[page:library]] così il costruttore può mostrare frequenze di mossa e copertura.
- Su un repertorio vuoto puoi partire da uno dei modelli integrati di {{label:Board.Practice.Build.Presets}} oppure inserire mosse sulla scacchiera.
- Imposta la posizione iniziale del repertorio usando {{label:Board.Practice.Build.SetAsStart}} (oppure fai clic destro su una mossa nella notazione e scegli {{label:Menu.MarkAsStart}}). L’allenamento copre quindi solo le linee sotto quella posizione. Un repertorio gestito come un unico albero non chiede una posizione iniziale: contiene tutto il tuo repertorio, e {{label:Board.Practice.Build.TrainPart}} allena invece una sua parte.
- Fai clic sulle mosse in {{label:Board.Practice.Build.OpponentMoves}} o {{label:Board.Practice.Build.YourResponse}} per aggiungere o seguire linee. Usa {{label:Board.Practice.Build.NextGap}} e {{label:Board.Practice.Build.BiggestGap}} per passare alle risposte avversarie scoperte sopra il numero minimo di partite impostato in [[setting:repertoire-depth]].

Allenati con il repertorio in {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}}:
- Fai clic su {{label:Board.Practice.StartPractice}} per ripassare le posizioni in scadenza e nuove con la ripetizione dilazionata, oppure su {{label:Board.Practice.PracticeFullRepertoire}} per allenare ogni posizione del repertorio.
- Gioca la tua mossa preparata sulla scacchiera. Se resti bloccato dopo una mossa sbagliata, fai clic su {{label:Board.Practice.ShowMove}}.
- Esamina tutte le schede con {{label:Board.Practice.ShowAll}}, consulta la cronologia con {{label:Board.Practice.ShowLogs}} oppure azzera i progressi con {{label:Common.Reset}}.
- I repertori con posizioni da ripassare compaiono anche sotto {{label:Home.Library.Due}} su [[page:new-tab]].
- Configura la valutazione della ripetizione dilazionata e il limite di nuove posizioni in [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

Nella notazione sulla scacchiera di analisi:
- Una linea secondaria lunga una sola mossa viene incorniciata con bordo tratteggiato come {{label:Notation.OpenVariation}} per aiutarti a individuare rami incompleti. Premi la scorciatoia {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} per passare alla successiva.
- Quando una posizione compare in un altro ramo dello stesso repertorio, accanto alla mossa compare l’icona {{label:Notation.Transposition}}; facci clic sopra per passare all’altro ramo.
- Quando un PGN importato contiene una risposta diversa per il tuo colore, la mossa importata viene aggiunta come variante e contrassegnata come {{label:Notation.ReviewMove}}. Tienila (vedi sotto), oppure fai clic destro sulla mossa e scegli {{label:Menu.MarkAsReviewed}} per rimuovere il contrassegno.

Più risposte tue:
- Un repertorio contiene spesso più di una tua risposta in una posizione, ad esempio due risposte preparate affinché gli avversari non possano prepararsi contro una sola. È normale. L’allenamento chiede la mossa principale (la prima) e accetta anche ogni mossa che tieni accanto a essa.
- La riga delle statistiche dell’albero mostra quante posizioni contengono più tue risposte e quante di queste risposte l’allenamento non accetta ancora. Fai clic su quel numero per andare alla prossima mossa di questo tipo. Con il cursore su di essa, {{label:TreeStats.KeepThisMove}} la tiene; «Tieni tutte» tiene ogni mossa di questo tipo nella parte che stai guardando (la parte mostrata con {{label:Notation.Focus.ShowLinesFromHere}}, altrimenti l’intero repertorio), in un unico passaggio che puoi annullare.
- Puoi anche fare clic destro su una risposta e scegliere {{label:Notation.KeepBoth}}; {{label:Notation.StopKeepingBoth}} annulla la scelta.
- Una risposta che hai segnato come errore (?, ?? o ?!) è una linea «perché non questa mossa»: non viene mai contata qui e non viene mai tenuta per te.
- L’allenamento chiede una posizione dove compare per la prima volta nel repertorio. Una risposta che si trova solo dove la stessa posizione ritorna dopo altre mosse non viene contata, perché l’allenamento lì non chiede mai.

Un repertorio come un unico albero:
- Un repertorio può essere gestito in due modi: come file con capitoli (una partita per capitolo) oppure come un unico albero in un solo file che contiene ogni linea, commento e contrassegno. Sulla scacchiera funzionano allo stesso modo: allenamento, copertura, preparazione sugli avversari e Coach li leggono allo stesso modo.
- Per creare un albero unico dai tuoi file, apri [[page:library]], seleziona la cartella che li contiene (oppure non selezionare nulla, per i file nella Biblioteca stessa) e fai clic su {{label:Repertoire.Combine.Action}}. Spunta i file, dai un nome e un colore al nuovo repertorio e fai clic su {{label:Repertoire.Combine.Submit}}.
- L’unione crea un nuovo file. I tuoi file originali non vengono modificati, spostati né eliminati, ed entrambi i tipi coesistono fianco a fianco.
- Nulla li mantiene allineati: una modifica nel repertorio unito non raggiunge i file e una modifica in un file non raggiunge il repertorio unito. Un repertorio unito non può essere diviso di nuovo in file.
- L’albero parte dalla posizione iniziale. I capitoli dell’altro colore vengono saltati; un capitolo che inizia da un’altra posizione viene collegato dove quella posizione compare, oppure segnalato come non collocato.
- I titoli dei capitoli e i nomi dei file diventano nomi di posizione (vedi sotto). Un titolo di capitolo va sulla mossa in cui quel capitolo lascia gli altri capitoli, una sola volta per tutti i capitoli con lo stesso titolo. Un nome di file va sulla posizione condivisa dai suoi capitoli, ma mai su una posizione attraverso cui passano anche i capitoli di un altro file, come 1. e4; il testo con cui iniziano tutti i nomi dei file («Bianco_») viene omesso. I nomi sono una prima proposta: rinomina o rimuovi quelli che preferisci.
- Il commento di un capitolo prima della sua prima mossa va sulla posizione chiamata come quel capitolo, non all’inizio dell’intero albero.
- I progressi di pratica vengono riportati: ogni posizione mantiene la pianificazione della copia che hai ripassato più di recente. La cronologia dei ripassi non viene copiata. Finché esistono anche i vecchi file, allenamento e preparazione contano quelle posizioni due volte, finché non rimuovi tu i vecchi file.
- Quando due file giocano risposte tue diverse nella stessa posizione, entrambe restano, e la risposta che un file allenava viene tenuta, così l’allenamento accetta ciascuna di esse come prima. Una risposta che nel proprio file era solo una linea secondaria resta una linea secondaria, com’era. L’unione non segna nulla da rivedere.
- Un riepilogo finale elenca i capitoli uniti, le linee, le risposte tenute, le posizioni con più risposte, i nomi creati, i capitoli saltati o non collocati e i progressi riportati.
- Un repertorio tenuto come un unico albero non accetta una seconda partita: la sua scacchiera non offre {{label:Board.Action.AddGame}}, e {{label:Databases.NewGame}} o {{label:Board.Database.Save}} nel suo file viene rifiutato. In [[page:library]], la sua scheda elenca le posizioni con nome; fai clic su una per aprire l’albero in quel punto.

Per portare linee in un repertorio da qualsiasi scacchiera di analisi, scegli {{label:Repertoire.AddLines.Action}} dal menu {{label:Board.Action.More}} della scacchiera. Scegli il repertorio e, per un repertorio con capitoli, il capitolo. Le mosse, i commenti e i segni della scacchiera vengono uniti nel repertorio e una tua risposta diversa da quella del repertorio viene segnata da rivedere, perché non hai ancora indicato che fa parte di quel punto; tienila con {{label:TreeStats.KeepThisMove}} o {{label:Notation.KeepBoth}}. Non viene scritto nulla finché una scheda aperta di quella partita del repertorio ha modifiche non salvate o un conflitto, quando la posizione iniziale della scacchiera non compare nel repertorio oppure quando non c’è nulla di nuovo; se il repertorio cambia mentre le linee vengono aggiunte, non viene scritto nulla e puoi riprovare. Una scheda aperta del repertorio senza modifiche non salvate mostra da sola le nuove linee.

Posizioni con nome e una parte dell’albero:
- Fai clic destro su una mossa nella notazione e scegli {{label:Notation.Name.NamePosition}} per dare un nome alla posizione raggiunta, ad esempio «Najdorf». {{label:Notation.Name.Rename}} e {{label:Notation.Name.Remove}} modificano o rimuovono un nome.
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} elenca le {{label:Board.Practice.Build.NamedPositions}} nell’ordine dell’albero con le relative linee e schede in scadenza, e l’elenco delle mosse mostra una colonna {{label:Board.Practice.Build.Lines}}. Fai clic su una posizione con nome per andarci e mostrare solo quella parte; {{label:Board.Practice.Build.TrainPart}} nel suo menu allena solo quella parte.
- Fai clic destro su una mossa e scegli {{label:Notation.Focus.ShowLinesFromHere}} per mostrare solo la parte sottostante: le mosse che vi conducono compaiono come un’unica riga semplice con i loro commenti, seguite da tutto ciò che sta sotto. {{label:Notation.Focus.ShowWhole}} nell’intestazione della notazione mostra di nuovo l’intero albero.
- Quando sono visibili più di 400 mosse, una posizione con nome si apre chiusa, in un’unica riga con il proprio nome e il numero di linee; fai clic sulla riga per aprirla.
- Finché viene mostrata una sola parte, {{label:Board.Practice.Train}} conta e allena soltanto le schede di quella parte.

Limiti di un albero grande:
- La sincronizzazione della Biblioteca carica un repertorio unito come qualsiasi altro file. Il sito web accetta al massimo 20.000 mosse per partita, 40 varianti annidate e 5 MB per file, e non mostra nomi di posizione né chiusura dei nodi.
- Coach legge al massimo circa 8 KB del repertorio al di sotto della posizione su cui chiedi informazioni. Vicino all’inizio di un albero grande si tratta solo di una parte, e Coach ne viene informato.
- Un albero aperto viene conservato anche nell’archiviazione di sessione dell’app. Un albero vicino a 100.000 mosse può superare tale spazio; in quel caso l’app avvisa e il file stesso rimane salvato.
