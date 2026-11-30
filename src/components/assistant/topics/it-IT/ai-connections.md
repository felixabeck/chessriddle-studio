---
id: ai-connections
title: Coach e connessioni IA
summary: Collega un provider di IA o un modello locale per abilitare il Coach sulla scacchiera di analisi e l’Assistant.
source: b1f02bf70009b757
---

Le connessioni IA alimentano sia il Coach (sulla scacchiera di analisi) sia l’Assistant. Gestisci le tue connessioni in [[settings-category:coach]] ({{label:Settings.AI}}).

Una connessione può anche leggere la posizione di una lezione da un’immagine in [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): viene inviata solo l’immagine, dopo un avviso che chiede una volta per connessione.

Per aggiungere una connessione, scegli una di queste opzioni in [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: accedi con il tuo account ChatGPT nel browser.
- {{label:Settings.Coach.SignIn.Grok}}: accedi a Grok tramite un codice dispositivo (non ufficiale).
- {{label:Settings.Coach.Connections.Add}}: inserisci un indirizzo di base compatibile con OpenAI e una chiave API facoltativa. Sono disponibili impostazioni predefinite per OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama e LM Studio.

Le chiavi e le credenziali di accesso vengono salvate nel portachiavi di sistema del tuo computer. Non appena è salvata almeno una connessione, l’Assistant compare nel menu {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) e nella barra di navigazione ({{label:Navigation.Assistant}}).

Scegli la connessione, il modello e il livello di ragionamento in [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Sia il Coach sia l’Assistant rispondono con questa stessa scelta. Il pulsante del modello accanto a {{label:Coach.Send}} in entrambi i pannelli mostra quale modello risponde e modifica la stessa scelta; {{label:Coach.NewConversation}} si trova accanto.

Usa {{label:Settings.Coach.Connection.Check}} su una connessione per verificarla ed elencare i modelli disponibili, oppure {{label:Settings.Coach.Connection.Remove}} per rimuoverla.

Per usare il Coach sulla scacchiera di analisi:
- Apri la scheda {{label:Board.Tabs.Coach}} (oppure premi la scorciatoia {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Il Coach richiede un motore scacchistico locale per verificare le proprie varianti di analisi. Scegli quale motore usa in [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), oppure installane uno su [[page:engines]] ({{label:SideBar.Engines}}).
- Fai domande sulla posizione corrente. Prima del primo messaggio a una connessione, Studio mostra un avviso con ciò che viene inviato (la posizione, il PGN della partita corrente, l’analisi del motore, le statistiche delle mosse del database di riferimento se selezionato e le linee corrispondenti del repertorio).
- Puoi passare il cursore o fare clic sulle sequenze di mosse nelle risposte del Coach per vederle in anteprima su una mini-scacchiera senza modificare la partita. Fai clic su {{label:Coach.InsertLine}} accanto a una linea per inserirla come variante.

Per usare il tuo Coach personale:
- Il tuo Coach personale conosce il tuo piano di allenamento e i tuoi materiali, il tuo taccuino, il diario e le revisioni dell’allenamento e le tue partite analizzate, e parla con te di allenamento, partite e progressi. Per il tuo punteggio usa la partita con punteggio più recente di ogni sito e cadenza tra le partite analizzate che legge, ciascuna con la data di quella partita, così un punteggio vecchio appare come vecchio. Di ogni materiale di allenamento conosce titolo, tipo, area, nota, se l’hai completato e il tempo che vi hai registrato, mai la sua posizione, e non può aprire il materiale stesso.
- Attivalo per ciascuna connessione IA con {{label:PersonalCoach.TurnOn}} sulla scheda introduttiva in [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) oppure nella modalità {{label:PersonalCoach.Title}} del pannello laterale. Disattivalo per ciascuna connessione in [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Prima dell’attivazione, Studio mostra un avviso con ciò che ogni domanda invia al provider di quella connessione: la tua domanda e la conversazione attuale; le note del Coach; il tuo piano di allenamento; i tuoi principi in primo piano; il tuo diario e le revisioni dell’allenamento, con il materiale di ogni sessione; i tuoi materiali di allenamento con le loro note, se sono completati e il tempo registrato con ciascuno; le voci del taccuino e le note di partita consultate dal Coach; un riepilogo delle partite analizzate con date, risultati, nomi degli avversari, punteggi di entrambi i giocatori e se la partita è stata giocata su Lichess, su Chess.com o altrove, con il tuo punteggio più recente per sito e cadenza; e ciò che mostra la pagina aperta. Studio informa il Coach su ciò che mostra la pagina aperta a ogni domanda. Quando chiedi da una scacchiera di analisi, la domanda invia anche la posizione, la partita con i tuoi commenti, ciò che i tuoi file di repertorio giocano da quella posizione, l'analisi della partita e la tua nota della partita, e ciò che dicono della posizione il motore e il tuo database di riferimento su questo computer.
- Una volta attivato, fai clic su {{label:Navigation.AskCoach}} nell’intestazione per aprire il pannello laterale in modalità {{label:PersonalCoach.Title}} accanto a qualsiasi pagina non di analisi (un selettore in alto alterna tra {{label:PersonalCoach.Title}} e {{label:Assistant.Title}}), oppure apri [[page:coach]] ({{label:SideBar.Coach}}). Su una scacchiera di analisi, {{label:Navigation.AskCoach}} apre il pannello {{label:Board.Tabs.Coach}} della scacchiera, che risponde sulla posizione. Lì è lo stesso Coach con la stessa conversazione: vede anche la partita, verifica le linee con il motore e puoi inserire le sue linee come varianti. Alla scacchiera gli serve un motore. La conversazione appartiene alla finestra, non alla partita, e sparisce dopo un riavvio; una conversazione che il pannello {{label:Board.Tabs.Coach}} teneva prima con una scheda torna quando disattivi il Coach personale.
- In [[page:coach]] → {{label:Coach.Section.MyGames}}, {{label:Coach.Insights.AskCoach}} chiede al Coach cosa si ripete nelle partite mostrate dalla sezione, con il suo periodo e i suoi filtri; il Coach legge allora una riga per partita, fino a 100. Sul bilancio settimanale più recente e su quello mensile più recente in [[page:coach-training]], {{label:Coach.Training.Review.Discuss}} ripercorre quel bilancio. Entrambi compaiono solo con il Coach personale attivo.
- Il Coach salva note in [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) sotto {{label:Coach.Notebook.Tab.CoachNotes}}, contrassegnate con «{{label:Coach.Notebook.Badge.WrittenByCoach}}». Fai clic su {{label:Coach.Notebook.Changes.Action.Undo}} sotto una risposta o in {{label:Coach.Notebook.Tab.CoachNotes}} per annullare una modifica.
- Propone soltanto piani di allenamento da aprire con {{label:PersonalCoach.Proposal.Review}} in [[page:coach-training]] ({{label:Coach.Section.Training}}) e salvare in autonomia. La conversazione non viene conservata alla chiusura della finestra.
