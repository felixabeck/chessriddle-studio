---
id: coach
title: Coach: le tue partite e statistiche
summary: Analizza automaticamente le tue partite in background con il tuo motore locale, consulta le statistiche aggregate e apri le analisi salvate senza ricalcolarle.
source: 3f71943342a1c917
---

Apri [[page:coach]] ({{label:SideBar.Coach}}) dal link fissato nell’intestazione per analizzare le tue partite e seguire gli schemi che si ripetono. L’analisi gira in locale con il tuo motore scacchistico, e le tue partite e analisi restano su questo computer. Qualcosa va a un fornitore di IA solo quando usi una connessione IA. L'argomento «Coach e connessioni IA» elenca ciò che viene inviato.

In una finestra più piccola, {{label:Coach.Section.MyGames}} ha tre schede: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} e {{label:Coach.Games.SetupTab}}. Una finestra larga mostra tutto affiancato.

In {{label:Coach.YourGames.Title}}, Studio unisce gli account Lichess, Chess.com o alias collegati in [[page:accounts]] con i nomi giocatore aggiunti tramite {{label:Coach.YourGames.AddName}}. Le raccolte e i database collegati agli account vengono inclusi automaticamente; qualsiasi altra raccolta o database nella libreria può essere attivato o disattivato come fonte. Una partita viene considerata tua quando esattamente uno dei due giocatori corrisponde a uno dei tuoi nomi, e in presenza di partite non abbinate viene proposto di aggiungere un altro nome.

In {{label:Coach.Status.Title}}, l'analisi in background è attiva per impostazione predefinita ed elabora una partita alla volta mentre Studio è aperto:
- Scegli un motore locale in [[page:engines]] ({{label:SideBar.Engines}}) se non ne hai ancora installato uno.
- L'analisi in background si mette automaticamente in pausa mentre esegui un report manuale della partita. Puoi anche usare {{label:Coach.Status.Pause}} e {{label:Coach.Status.Resume}} in qualsiasi momento.
- Disattiva la revisione automatica con [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}), qui oppure in [[settings-category:analysis]].
- Per impostazione predefinita Studio esamina le partite degli ultimi 12 mesi, partendo dalle più recenti. Attiva [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) per includere anche le partite più vecchie.
- [[setting:background-review-strength]] stabilisce quanto a lungo il motore analizza ogni posizione: {{label:Settings.BackgroundReview.Strength.Quick}} o {{label:Settings.BackgroundReview.Strength.Own}}, cioè con il limite scelto per ultimo per un report. Vale per le partite analizzate da quel momento; una revisione più forte richiede più tempo.

Il Coach può controllare il tuo repertorio con ChessDB, un database pubblico di posizioni valutate. Chiediglielo e digli quale repertorio controllare e da quale perdita in poi una mossa conta per te. Studio interroga allora ChessDB in secondo piano su ogni posizione in cui tocca a te muovere, circa una al secondo. La prima volta ti mostra che cosa viene inviato, e non viene inviato nulla prima che tu accetti. Una riga nel pannello del Coach e in questa pagina mostra a che punto è il controllo, con {{label:Coach.Status.Pause}} e {{label:Common.Stop}}. Poi chiedi al Coach che cosa ha trovato: nomina le mosse con i link alle posizioni e può far guardare al tuo motore i casi seri. Digli quali mosse giochi di proposito: tornano solo quando la loro valutazione peggiora nettamente.

Il Coach può far guardare al tuo motore qualsiasi posizione, in ogni pagina. Può anche svolgere da solo un compito grande, per esempio tradurre i commenti di un intero repertorio, aggiungere spiegazioni o aggiungere varianti a molte partite. Chiediglielo nella chat e di' quali capitoli o partite intendi. Il Coach avvia allora un incarico: finché Studio è aperto, lavora in secondo piano su un capitolo o una partita dopo l'altra, e non devi chiedergli di continuare. L'incarico cambia solo quei capitoli e quelle partite, solo nel modo che hai chiesto, e mai le mosse giocate. Una riga nel pannello del Coach e in questa pagina mostra a che punto è, con {{label:Coach.Status.Pause}}, {{label:Coach.Status.Resume}} e {{label:Common.Stop}}. Dopo un riavvio l'incarico continua. Un capitolo o una partita con modifiche non salvate aspetta finché non le salvi, e il tuo uso del motore ha la precedenza. Quando raggiungi il limite del tuo piano IA, l'incarico va in pausa e mantiene il suo posto. Alla fine la riga elenca ciò che è stato tralasciato. Quando l'incarico è in pausa o terminato, {{label:Coach.Notebook.Changes.Action.UndoAll}} annulla ciò che ha cambiato, tranne nei capitoli e nelle partite modificati di nuovo da allora.

In {{label:Coach.Insights.Title}}, filtra per finestra (ultime 30 partite, ultime 100 partite o ultimi 12 mesi), cadenza di tempo e colore per vedere:
- Precisione complessiva e precisione per fase di gioco (apertura, mediogioco, finale).
- Errori per partita per tipo e per fase.
- Frequenza delle partite con dati dell'orologio, delle partite giocate in ristrettezza di tempo e degli errori commessi in ristrettezza di tempo.
- Quante volte hai lasciato per primo il tuo repertorio e i punti di deviazione più frequenti. Fai clic su un punto di deviazione per mostrare quella posizione nel tuo repertorio o aprire una delle partite che hanno deviato lì. La scacchiera mostra la posizione prima della mossa che devia.

Servono almeno 5 partite analizzate corrispondenti per visualizzare i numeri, e il confronto con la finestra precedente appare quando entrambe le finestre contengono abbastanza partite. Punteggi Elo, percentuali di vittoria e risultati delle partite non vengono mostrati in questa sezione.

In {{label:Coach.Games.Title}}, Studio elenca fino a 50 delle tue partite analizzate più recenti. Fai clic su una riga per aprire la partita sulla scacchiera di analisi con la scheda {{label:Board.Analysis.Report}} in primo piano.

Quando apri una partita le cui mosse corrispondono a un'analisi salvata, l'analisi si apre da sola, senza rieseguire il motore: {{label:Board.Analysis.Report}} la mostra, e le sue valutazioni e i segni delle mosse compaiono nella notazione secondo la tua scelta in [[setting:review-marks]]. Viene solo mostrata, mai salvata nella partita, e i tuoi segni restano.
