---
id: repertoires
title: Repertori di apertura
summary: Crea un repertorio, gestiscilo come file o come un unico albero, importa e aggiungi linee, dai un nome alle posizioni e lavora su una parte, costruisci la copertura rispetto a un database di riferimento, allenati con la ripetizione dilazionata, tieni più risposte tue in una stessa posizione e monitora varianti aperte e trasposizioni.
source: 57e895e180ff53d4
---

I repertori sono file PGN di tipo Repertorio che aggiungono le schede {{label:Board.Tabs.Repertoire}} e {{label:Board.Tabs.Practice}} alla scacchiera di analisi. La scacchiera di un repertorio si apre su {{label:Board.Tabs.Repertoire}}.

Per creare un repertorio, apri [[page:new-tab]] e fai clic su {{label:Home.Card.NewRepertoire.Title}} (oppure crea un file di repertorio in [[page:library]]). Inserisci un {{label:Common.Name}}, scegli {{label:Common.WHITE}} o {{label:Common.BLACK}}, seleziona o incolla facoltativamente un PGN sotto {{label:Home.Card.NewRepertoire.FromPgn}} e fai clic su {{label:Common.Create}}. Puoi anche importare un PGN da {{label:Home.Card.ImportGame.Title}} attivando {{label:Import.SaveToCollection}} con tipo file {{label:Files.FileType.Repertoire}}.

Costruisci il tuo repertorio nella scheda {{label:Board.Tabs.Repertoire}}:
- Fai clic su {{label:Board.Practice.Build.ImportPgn}} per unire un file PGN o partite incollate nel repertorio aperto (funziona con o senza database di riferimento).
- Imposta un {{label:Databases.Settings.ReferenceDatabase}} in [[page:library]] così il costruttore può mostrare frequenze di mossa e copertura.
- Su un repertorio vuoto puoi partire da uno dei modelli integrati di {{label:Board.Practice.Build.Presets}} oppure inserire mosse sulla scacchiera.
- Imposta la posizione iniziale del repertorio usando {{label:Board.Practice.Build.SetAsStart}} (oppure fai clic destro su una mossa nella notazione e scegli {{label:Menu.MarkAsStart}}). L’allenamento copre quindi solo le linee sotto quella posizione. Un repertorio gestito come un unico albero non chiede una posizione iniziale: contiene tutto il tuo repertorio, e {{label:Board.Practice.Build.TrainPart}} allena invece una sua parte.
- La tabella elenca ogni mossa che il tuo repertorio contiene nella posizione attuale, tue e dell’avversario, anche prima e fuori dall’inizio: il suo nome se porta a una posizione con nome, la quota, le partite e i risultati del database di riferimento, le linee che seguono e {{label:Board.Practice.Build.YourCoverage}}. Le altre mosse del database sono a un clic sotto la tabella. Fai clic su una mossa del tuo repertorio per seguirla, o su un’altra mossa per aggiungerla. Usa {{label:Board.Practice.Build.NextGap}} e {{label:Board.Practice.Build.BiggestGap}} per passare alle risposte dell’avversario non coperte giocate in almeno il numero di partite impostato in {{label:Board.Repertoire.Threshold}} nell’intestazione della tabella (anche in [[setting:repertoire-depth]]).

Esercita il tuo repertorio nella scheda {{label:Board.Tabs.Practice}}:
- Fai clic su {{label:Board.Practice.StartPractice}} per ripassare le posizioni in scadenza e nuove con la ripetizione dilazionata, oppure su {{label:Board.Practice.PracticeFullRepertoire}} per allenare ogni posizione del repertorio.
- Gioca la tua mossa preparata sulla scacchiera. Se resti bloccato dopo una mossa sbagliata, fai clic su {{label:Board.Practice.ShowMove}}.
- Esamina tutte le schede con {{label:Board.Practice.ShowAll}}, consulta la cronologia con {{label:Board.Practice.ShowLogs}} oppure azzera i progressi con {{label:Common.Reset}}.
- I repertori con posizioni da ripassare compaiono anche sotto {{label:Home.Library.Due}} su [[page:new-tab]].
- Configura la valutazione della ripetizione dilazionata e il limite di nuove posizioni in [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

Nella notazione sulla scacchiera di analisi:
- Una linea secondaria lunga una sola mossa viene incorniciata con bordo tratteggiato come {{label:Notation.OpenVariation}} per aiutarti a individuare rami incompleti. Premi la scorciatoia {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} per passare alla successiva.
- Quando una posizione compare in un altro ramo dello stesso repertorio, accanto alla mossa compare l’icona {{label:Notation.Transposition}}; facci clic sopra per passare all’altro ramo.

Più risposte tue:
Un repertorio contiene spesso più di una tua risposta in una posizione, per esempio due risposte preparate perché l’avversario non possa prepararsi contro una sola. È normale: in allenamento ogni tua risposta che il repertorio contiene in una posizione conta come giusta, e l’allenamento prosegue dalla mossa giocata. Una posizione che vedi per la prima volta insegna la prima risposta. Per tenere una mossa nel repertorio come linea che non giochi, segnala come errore (?, ?? o ?!): l’allenamento la conta allora come sbagliata e non la chiede mai.

Un repertorio come un unico albero:
- Un repertorio può essere gestito in due modi: come file con capitoli (una partita per capitolo) oppure come un unico albero in un solo file che contiene ogni linea, commento e contrassegno. Sulla scacchiera funzionano allo stesso modo: allenamento, copertura, preparazione sugli avversari e Coach li leggono allo stesso modo.
- Per creare un albero unico dai tuoi file, apri [[page:library]], seleziona la cartella che li contiene (oppure non selezionare nulla, per i file nella Biblioteca stessa) e fai clic su {{label:Repertoire.Combine.Action}}. Spunta i file, dai un nome e un colore al nuovo repertorio e fai clic su {{label:Repertoire.Combine.Submit}}.
- L’unione crea un nuovo file. I tuoi file originali non vengono modificati, spostati né eliminati, ed entrambi i tipi coesistono fianco a fianco.
- Nulla li mantiene allineati: una modifica nel repertorio unito non raggiunge i file e una modifica in un file non raggiunge il repertorio unito. Un repertorio unito non può essere diviso di nuovo in file.
- L’albero parte dalla posizione iniziale. I capitoli dell’altro colore vengono saltati; un capitolo che inizia da un’altra posizione viene collegato dove quella posizione compare, oppure segnalato come non collocato.
- I titoli dei capitoli e i nomi dei file diventano nomi di posizione (vedi sotto). Un titolo di capitolo va sulla mossa in cui quel capitolo lascia gli altri capitoli, una sola volta per tutti i capitoli con lo stesso titolo. Un nome di file va sulla posizione condivisa dai suoi capitoli, ma mai su una posizione attraverso cui passano anche i capitoli di un altro file, come 1. e4; il testo con cui iniziano tutti i nomi dei file («Bianco_») viene omesso. I nomi sono una prima proposta: rinomina o rimuovi quelli che preferisci.
- Il commento di un capitolo prima della sua prima mossa va sulla posizione chiamata come quel capitolo, non all’inizio dell’intero albero.
- I progressi di pratica vengono riportati: ogni posizione mantiene la pianificazione della copia che hai ripassato più di recente. La cronologia dei ripassi non viene copiata. Finché esistono anche i vecchi file, allenamento e preparazione contano quelle posizioni due volte, finché non rimuovi tu i vecchi file.
- Quando due file giocano risposte tue diverse nella stessa posizione, restano entrambe, e l’allenamento le accetta tutte e due.
- Un resoconto finale indica il numero di capitoli, linee e posizioni con nome, il progresso di allenamento riportato e gli eventuali capitoli saltati o non collocati.
- Un repertorio tenuto come un unico albero non accetta una seconda partita: la sua scacchiera non offre {{label:Board.Action.AddGame}}, e {{label:Databases.NewGame}} o {{label:Board.Database.Save}} nel suo file viene rifiutato. In [[page:library]], la sua scheda elenca le posizioni con nome; fai clic su una per aprire l’albero in quel punto.

Per portare linee in un repertorio da qualsiasi scacchiera di analisi, scegli {{label:Repertoire.AddLines.Action}} dal menu {{label:Board.Action.More}} della scacchiera. Scegli il repertorio e, per un repertorio con capitoli, il capitolo. Le mosse, i commenti e i segni della scacchiera vengono uniti; una tua risposta diversa da quella del repertorio viene aggiunta accanto, mai al suo posto, e l’allenamento le accetta entrambe. Non viene scritto nulla finché una scheda aperta di quella partita del repertorio ha modifiche non salvate o un conflitto, quando la posizione iniziale della scacchiera non compare nel repertorio oppure quando non c’è nulla di nuovo; se il repertorio cambia mentre le linee vengono aggiunte, non viene scritto nulla e puoi riprovare. Una scheda aperta del repertorio senza modifiche non salvate mostra da sola le nuove linee.

Posizioni con nome e una parte dell’albero:
- Fai clic destro su una mossa nella notazione e scegli {{label:Notation.Name.NamePosition}} per dare un nome alla posizione raggiunta, ad esempio «Najdorf». {{label:Notation.Name.Rename}} e {{label:Notation.Name.Remove}} modificano o rimuovono un nome.
- La scheda {{label:Board.Tabs.Repertoire}} elenca le {{label:Board.Practice.Build.NamedPositions}} nell’ordine dell’albero con le loro linee e carte in scadenza, e la tabella mostra una colonna {{label:Board.Practice.Build.Lines}}. Fai clic su una posizione con nome per andarci e mostrare solo quella parte; {{label:Board.Practice.Build.TrainPart}} nel suo menu apre {{label:Board.Tabs.Practice}} ed esercita solo quella parte.
- Fai clic destro su una mossa e scegli {{label:Notation.Focus.ShowLinesFromHere}} per mostrare solo la parte sottostante: le mosse che vi conducono compaiono come un’unica riga semplice con i loro commenti, seguite da tutto ciò che sta sotto. {{label:Notation.Focus.ShowWhole}} nell’intestazione della notazione mostra di nuovo l’intero albero.
- Quando sono visibili più di 400 mosse, una posizione con nome si apre chiusa, in un’unica riga con il proprio nome e il numero di linee; fai clic sulla riga per aprirla.
- {{label:Notation.CollapseAll}} nell’intestazione della notazione richiude tutte le posizioni con nome e riporta l’elenco all’inizio, così vedi l’elenco breve delle tue aperture. La scacchiera resta dov’è finché non passi a un’altra mossa; le varianti secondarie restano come sono.
- Sopra le mosse, su una riga, ci sono i nomi delle tue posizioni con nome lungo il percorso fino alla mossa attuale, prima la più esterna, per esempio «Caro-Kann › Spinta», seguiti dal nome di libro dell’apertura. Fai clic su un nome per tornare a quella posizione; il suo titolo si apre. Se lungo il percorso non c’è nessuna posizione con nome, la riga mostra solo il nome di libro.
- L’albero delle aperture della posizione attuale è la tabella nella scheda {{label:Board.Tabs.Repertoire}}. Una mossa con il segno di trasposizione si trova dove la posizione è raggiunta con un altro ordine di mosse; un clic porta lì. Per tenere la tabella accanto alla notazione, estrai la scheda dalla barra come area a sé.
- Mentre è mostrata una parte, {{label:Board.Tabs.Practice}} conta ed esercita solo le carte di quella parte.

Limiti di un albero grande:
- La sincronizzazione della Biblioteca carica un repertorio unito come qualsiasi altro file. Il sito web accetta al massimo 20.000 mosse per partita, 40 varianti annidate e 5 MB per file, e non mostra nomi di posizione né chiusura dei nodi.
- Coach legge al massimo circa 8 KB del repertorio al di sotto della posizione su cui chiedi informazioni. Vicino all’inizio di un albero grande si tratta solo di una parte, e Coach ne viene informato.
- Un albero aperto viene conservato anche nell’archiviazione di sessione dell’app. Un albero vicino a 100.000 mosse può superare tale spazio; in quel caso l’app avvisa e il file stesso rimane salvato.
