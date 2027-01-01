---
id: ai-connections
title: Coach e connessioni IA
summary: Collega un provider di IA o un modello locale per abilitare il Coach.
source: 20317703c58b4ebd
---

Le connessioni IA alimentano il Coach, su ogni pagina e alla scacchiera. Chiedigli dei tuoi scacchi o di come funziona Studio. Gestisci le tue connessioni in [[settings-category:coach]] ({{label:Settings.AI}}).

Una connessione può anche leggere la posizione di una lezione da un’immagine in [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): viene inviata solo l’immagine, dopo un avviso che chiede una volta per connessione.

Per aggiungere una connessione, scegli una di queste opzioni in [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: accedi con il tuo account ChatGPT nel browser. Richiede un piano ChatGPT Plus o Pro: ChatGPT non consente ad altre app di usare un account gratuito.
- {{label:Settings.Coach.SignIn.Grok}}: accedi a Grok tramite un codice dispositivo (non ufficiale).
- {{label:Settings.Coach.Connections.Add}}: inserisci un indirizzo di base compatibile con OpenAI e una chiave API facoltativa. Sono disponibili impostazioni predefinite per OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama e LM Studio. Il Coach invia più di 20.000 token con ogni domanda, prima ancora delle tue parole. Un modello locale in Ollama o LM Studio ha quindi bisogno di una lunghezza di contesto di almeno 64.000 token, da impostare in quel programma. Con meno, le domande falliscono o il modello non ne vede mai una parte.

Le chiavi e le credenziali di accesso vengono salvate nel portachiavi di sistema del tuo computer. Non appena è salvata almeno una connessione, il Coach compare nel menu {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) e nella barra di navigazione ({{label:Navigation.AskCoach}}).

Scegli la connessione, il modello e il livello di ragionamento in [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Il Coach risponde con questa scelta. Il pulsante del modello accanto a {{label:Coach.Send}} mostra quale modello risponde e modifica la stessa scelta; {{label:Coach.NewConversation}} si trova accanto.

Usa {{label:Settings.Coach.Connection.Check}} su una connessione per verificarla ed elencare i modelli disponibili, oppure {{label:Settings.Coach.Connection.Remove}} per rimuoverla.

Per usare il Coach sulla scacchiera di analisi:
- Apri la scheda {{label:Board.Tabs.Coach}} (oppure premi la scorciatoia {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Il Coach richiede un motore scacchistico locale per verificare le proprie varianti di analisi. Scegli quale motore usa in [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), oppure installane uno su [[page:engines]] ({{label:SideBar.Engines}}).
- Chiedi della posizione sulla scacchiera, dell'intera partita o del tuo allenamento. Il Coach verifica la posizione con il motore solo quando la tua domanda lo richiede.
- Puoi passare il cursore o fare clic sulle sequenze di mosse nelle risposte del Coach per vederle in anteprima su una mini-scacchiera senza modificare la partita. Fai clic su {{label:Coach.InsertLine}} accanto a una linea per inserirla come variante.

Che cosa sa e che cosa fa il Coach:
- Il Coach conosce il tuo piano di allenamento e i tuoi materiali, il tuo taccuino, il diario e le revisioni dell’allenamento e le tue partite analizzate, e parla con te di allenamento, partite e progressi. Per il tuo punteggio usa la partita con punteggio più recente di ogni sito e cadenza tra le partite analizzate che legge, ciascuna con la data di quella partita, così un punteggio vecchio appare come vecchio. Di ogni materiale di allenamento conosce titolo, tipo, area, nota, fonte, serie, stato e il tempo che vi hai registrato, mai la sua posizione, e non può aprire il materiale stesso. Quando alleghi un file a un materiale, il Coach può esaminarlo e leggere le parti di cui una domanda ha bisogno.
- Accetta l'avviso del Coach una volta per connessione IA: la prima domanda inviata con una connessione apre l'avviso e facendo clic su {{label:PersonalCoach.Notice.Accept}} la domanda viene inviata (prima non viene inviato nulla). L'avviso elenca ciò che viene inviato al fornitore di quella connessione; lo stesso elenco è alla fine di questa pagina. Puoi anche aprire l'avviso in anticipo con {{label:PersonalCoach.ShowNotice}} sulla scheda di presentazione in [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}), oppure quando una finestra di importazione o un'azione avviata lo propone per una connessione che non lo ha ancora accettato. Per fermare il Coach per una connessione, rimuovi la connessione in [[settings-category:coach]] ({{label:Settings.AI}}). Quando un nuovo testo dell'avviso cambia ciò che viene inviato, il Coach chiede ancora una volta prima della prossima domanda; la scheda di introduzione e il pannello del Coach lo indicano.
- Fai clic su {{label:Navigation.AskCoach}} nell’intestazione per aprire il pannello laterale con il Coach accanto a qualsiasi pagina non di analisi, oppure apri [[page:coach]] ({{label:SideBar.Coach}}). Su una scacchiera di analisi, {{label:Navigation.AskCoach}} apre il pannello {{label:Board.Tabs.Coach}} della scacchiera. Lì è lo stesso Coach con la stessa conversazione: vede anche la partita, verifica le linee con il motore e puoi inserire le sue linee come varianti. Per verificare le linee gli serve un motore. Quando il Coach nomina una mossa della partita, un clic porta la scacchiera su quella mossa. Con {{label:Board.SecondWindow.Move}} in alto nel pannello laterale, il Coach si sposta in una seconda finestra e resta lì mentre cambi scacchiere e pagine. Puoi selezionare e copiare domande e risposte. La conversazione appartiene alla finestra, non alla partita. Studio la salva su questo computer, quindi dopo un riavvio è di nuovo aperta. {{label:Coach.Conversations}}, accanto a {{label:Coach.NewConversation}}, elenca le conversazioni precedenti per giorno, da aprire, rinominare o eliminare, con una ricerca quando l’elenco è lungo; una conversazione precedente che apri legge la partita aperta in quel momento.
- La prima volta che apri il pannello laterale, finché il Coach non ha ancora note su di te, una scheda propone che il Coach ti conosca: {{label:PersonalCoach.Setup.Start}} avvia alcune brevi domande sul tuo obiettivo, sul tuo tempo e su come ti alleni, ognuna delle quali puoi saltare, e poi il Coach può suggerirti un piano di allenamento. {{label:PersonalCoach.Setup.NotNow}} mette via la scheda e {{label:PersonalCoach.Setup.Button}} avvia le domande più tardi.
- In [[page:coach]] → {{label:Coach.Section.MyGames}}, {{label:Coach.Insights.AskCoach}} chiede al Coach cosa si ripete nelle partite mostrate dalla sezione, con il suo periodo e i suoi filtri; il Coach legge allora una riga per partita, fino a 100. Sul bilancio settimanale più recente e su quello mensile più recente in [[page:coach-training]], {{label:Coach.Training.Review.Discuss}} ripercorre quel bilancio. Entrambi compaiono finché esiste una connessione IA.
- Chiedi al Coach di partite che hai giocato, come le tue ultime partite, una partita contro qualcuno o una partita in un’apertura o di un certo periodo: le cerca tra le tue partite analizzate e legge quelle che servono alla domanda, con i tuoi commenti, l’analisi e la tua nota sulla partita. Mentre lavora, mostra quando scorre le tue partite e quale partita legge. Si possono trovare solo partite analizzate: quelle abbastanza lunghe, non troppo lunghe e dentro il periodo di analisi. Quando il Coach nomina una delle tue partite in una risposta, un pulsante accanto apre la partita con la sua analisi.
- Quando una delle tue partite non è ancora stata analizzata, il Coach può dirti perché e puoi chiedergli di farla analizzare: fino a 20 partite alla volta, anche partite più vecchie di 12 mesi e con l'analisi automatica disattivata. Il tuo motore le analizza in background su questo computer, prima di ogni altra partita. Chiedi di nuovo al Coach più tardi per ripercorrere il risultato. Si possono analizzare così solo le partite che hai giocato tu.
- Il Coach tiene la sua memoria di te in [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): il tuo profilo e {{label:Coach.Profile.CoachNotesTitle}}, che aggiorna da solo e legge a ogni domanda. Lì c’è anche il tuo percorso scacchistico; il Coach lo legge quando una domanda lo richiede. Quando glielo chiedi, o dopo averne parlato, il Coach cambia anche le tue voci del quaderno, contrassegnate con «{{label:Coach.Notebook.Badge.ChangedByCoach}}», e crea materiali di allenamento dal testo che gli mandi. Fai clic su {{label:Coach.Notebook.Changes.Action.Undo}} sotto una risposta o sotto {{label:Coach.Profile.CoachNotesTitle}} per annullare una modifica. Scrive anche da solo le note delle partite finché {{label:Coach.WriteAccess.GameNotes}} è attivo in {{label:Coach.WriteAccess.Title}}, in [[page:coach]] → {{label:Coach.Section.MyGames}}: integra una nota scritta da te e sostituisce il tuo testo solo con il tuo consenso. Quando una risposta ha fatto più modifiche, {{label:Coach.Notebook.Changes.Action.UndoAll}} le annulla insieme.
- Quello che puoi fare a mano, il Coach lo fa quando glielo chiedi, e la tua richiesta basta: i principi in evidenza, le voci archiviate, i tipi di errore, l'eliminazione di voci del taccuino, l'apertura di una partita, di una pagina o di un allenatore, l'avvio di una sessione di allenamento e la modifica delle impostazioni di Studio indicate nell'elenco alla fine di questa pagina. Tre interruttori in {{label:Coach.WriteAccess.Title}} limitano che cos'altro scrive; all'inizio sono tutti attivi. Finché {{label:Coach.WriteAccess.GameComments}} è attivo, il Coach scrive su tua richiesta commenti, varianti e simboli delle mosse nelle tue partite e nei tuoi repertori salvati, cambia i dati delle tue partite e aggiunge partite, varianti, capitoli e file di repertorio. Elimina le note di partita solo finché {{label:Coach.WriteAccess.GameNotes}} è attivo, e modifica o elimina i materiali di allenamento solo finché {{label:Coach.WriteAccess.Training}} è attivo. Puoi annullare le sue modifiche, tranne un nuovo file di repertorio, le impostazioni e quali partite contano come tue, che ripristini tu. Non elimina mai file o database, non cambia le mosse giocate, non spende denaro e non cambia le proprie connessioni e i propri interruttori. A parte ciò che va al fornitore della tua connessione IA, invia dati fuori da Studio in un solo caso: quando gli chiedi di controllare il tuo repertorio, Studio ne invia posizioni a ChessDB, e non viene inviato nulla prima che tu accetti un avviso. Legge le tue sessioni di allenamento del repertorio, di ChessRiddle Training, dei problemi offline, dell'allenatore di finali e dell'allenatore di coordinate. Se gli dici che le partite con un altro nome o in un altro database sono tue, aggiunge il nome o attiva la fonte in {{label:Coach.YourGames.Title}} in [[page:coach]]; lo annulli tu stesso lì. Chiedigli che cosa danno i tuoi libri delle aperture ChessBase in una posizione: legge i libri che hai aggiunto all'esploratore delle aperture ({{label:Board.Database.OpeningBooks}}) e nessun altro.
- Finché l'accesso in scrittura per {{label:Coach.WriteAccess.Training}} è attivo in {{label:Coach.WriteAccess.Title}}, come all'inizio, il Coach salva da solo i piani di allenamento. Se è disattivato, li propone soltanto: li apri con {{label:PersonalCoach.Proposal.Review}} in [[page:coach-training]] ({{label:Coach.Section.Training}}) e li salvi tu.
- Fai clic sull’altoparlante ({{label:CoachVoice.Read}}) sotto una risposta per ascoltarla. La prima volta Studio propone di scaricare il programma vocale e una voce per la lingua della risposta; non tutte le lingue hanno già una voce. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) stabilisce quando le risposte vengono lette da sole e [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) a che velocità. La voce funziona su questo computer.
- Fai clic sul microfono ({{label:CoachVoice.Input.Start}}) accanto al campo della domanda per dire la tua domanda, poi fai di nuovo clic o premi Invio per terminare. Una registrazione dura al massimo 2 minuti. Studio scrive su questo computer ciò che hai detto e lo mette nel campo, dove puoi modificarlo; viene inviato solo quando lo invii tu. La registrazione non viene conservata.

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
