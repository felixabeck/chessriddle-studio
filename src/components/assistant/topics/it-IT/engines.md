---
id: engines
title: Motori scacchistici e pannello di analisi
summary: Installa o aggiungi motori locali e cloud, configura le opzioni UCI e usa l’analisi in tempo reale sulla scacchiera.
source: 7edcdf42ce9e6e78
---

Gestisci i tuoi motori scacchistici su [[page:engines]] ({{label:SideBar.Engines}}).

Per aggiungere un motore, fai clic su {{label:Common.AddNew}} su [[page:engines]] per aprire {{label:Engines.Add.Title}}:
- {{label:Common.Download}}: installa un motore preconfigurato (come Stockfish) dal catalogo con {{label:Common.Install}}. Maia gioca come una persona del punteggio che scegli. Leela Chess Zero, disponibile per Windows, richiede una scheda grafica NVIDIA.
- {{label:Engines.Add.Cloud}}: aggiungi motori di analisi online (ChessDB o Lichess Cloud) con {{label:Common.Add}}.
- {{label:Engines.Add.FromFile}}: registra un file eseguibile UCI già presente sul tuo computer.

Seleziona un motore su [[page:engines]] per configurarlo. Per i motori locali puoi modificare i dettagli generali, impostare le opzioni UCI predefinite (come Threads, Hash e MultiPV), collegare file di risorse come le tablebase Syzygy, fare clic su {{label:Engines.Settings.Reset}} per ripristinare i valori predefiniti, {{label:Common.Duplicate}} per copiare la configurazione o {{label:Common.Remove}} per rimuoverlo. Per i motori cloud puoi modificare il nome e {{label:Engines.Settings.NumOfLines}}. Per ogni motore puoi scegliere in {{label:Settings.Drawing.Color}} il colore della scheda e delle frecce sulla scacchiera, e fare clic sull'immagine per sceglierne un'altra.

Per usare una versione più recente di un motore, o se il suo file di programma è stato spostato o sostituito, fai clic su {{label:Engines.Upgrade.Title}}: scegli una versione dal catalogo oppure {{label:Engines.Program.ChooseFile}}. Il motore conserva tutte le impostazioni supportate dal nuovo programma, il colore e l'immagine.

Sulla scacchiera di analisi, apri la scheda {{label:Board.Tabs.Analysis}}:
- Fai clic su {{label:Board.Analysis.SelectEngines}} per scegliere quali motori installati caricare nel pannello, oppure su {{label:Board.Analysis.ManageEngines}} per passare a [[page:engines]].
- Fai clic su {{label:Board.Analysis.EnableEngine}} o {{label:Board.Analysis.DisableEngine}} sulla scheda di un motore per avviare o mettere in pausa l’analisi, oppure usa {{label:Board.Analysis.EnableAllEngines}} nella riga inferiore.
- La prima volta che apri una scacchiera, avvia da sola i motori come impostato in [[setting:engine-start]]: per impostazione predefinita, quelli che hai avviato a mano per ultimi.
- Fai clic su {{label:Board.Analysis.CheckThreat}} (o premi la scorciatoia {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}}) per analizzare la minaccia dell’avversario.
- Usa il selettore delle linee sulla scheda per scegliere da 1 a 5 linee, oppure fai clic su {{label:Board.Analysis.EngineSettings}} per regolare le impostazioni per scheda come il limite di ricerca e le opzioni UCI.
- Trascina una scheda motore dalla sua impugnatura a sei punti ({{label:Board.Analysis.ReorderEngine}}) per riordinarla o portarla sulla scacchiera come finestra propria, oppure fai clic sull’impugnatura per spostarla da tastiera. Fai clic su {{label:Board.Area.ReturnToEngines}} o trascina la finestra sulla barra delle schede (o sull’intestazione di {{label:Board.Tabs.Analysis}}) per riportarla indietro. Fai clic sul nome del motore nella sua finestra per mettere un altro dei tuoi motori allo stesso posto. Per mostrare un motore su un altro schermo, scegli {{label:Board.SecondWindow.Move}} nel menu della sua maniglia o nell’intestazione della sua finestra (allarga una finestra stretta per vederlo); l’argomento «Scacchiera di analisi, varianti, commenti e frecce» spiega la seconda finestra.
- Se un motore si interrompe, fai clic su {{label:Board.Analysis.Logs}} accanto a {{label:Board.Analysis.RetryEngine}} per consultare la sua comunicazione UCI. Per un motore in funzione, lo stesso pulsante si trova in {{label:Board.Analysis.EngineSettings}} sulla sua scheda.

Controlla le frecce del motore sulla scacchiera con [[setting:arrows]] ({{label:Settings.Arrows}}). I motori locali sono archiviati nella cartella impostata in [[setting:engines-directory]].
