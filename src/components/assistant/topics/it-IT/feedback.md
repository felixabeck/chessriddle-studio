---
id: feedback
title: Feedback, registri, cancellazione dei dati salvati e aggiornamenti
summary: Invia feedback, apri i registri dell’applicazione, ricarica o cancella i dati salvati, controlla la versione dell’app e installa gli aggiornamenti.
source: d54fc43e08ba6e57
---

Usa [[feedback]] ({{label:Menu.Help.SendFeedback}}) per segnalare un errore, proporre una funzione, inviare un complimento o condividere altri commenti direttamente con lo sviluppatore.

Puoi aprire il modulo di feedback in qualsiasi momento dal pulsante {{label:Navigation.Feedback}} nella barra di navigazione oppure da {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}}.

Nel modulo di feedback puoi scegliere una tipologia ({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}} o {{label:Feedback.Type.Other}}), scrivere un messaggio (da 10 a 5.000 caratteri), inserire facoltativamente un indirizzo e-mail per ricevere risposta e allegare facoltativamente uno screenshot ({{label:Feedback.TakeScreenshot}}) o un’immagine ({{label:Feedback.ChooseImage}}). La versione dell’app e il sistema operativo vengono inviati insieme al messaggio.

Quando qualcosa in Studio non funziona o manca, il Coach può preparare un messaggio per Felix, che sviluppa Studio. Appare in una scheda sotto la risposta: invialo con {{label:PersonalCoach.Feedback.Send}}, modificalo nel modulo di feedback con {{label:PersonalCoach.Feedback.Edit}} o rifiutalo con {{label:PersonalCoach.Feedback.Decline}}. Puoi leggere il messaggio completo nella scheda e nulla viene inviato senza il tuo clic.

Gli strumenti di risoluzione dei problemi si trovano in [[settings-category:advanced]] ({{label:Settings.Advanced}}):
- **Registri**: apri [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}) per aprire la cartella contenente i file di registro dell’applicazione.
- **Ricarica**: apri [[setting:reload]] ({{label:Menu.View.Reload}}) per ricaricare la finestra dell’applicazione.
- **Cancella dati salvati**: apri [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}}) per eliminare, dopo la conferma, le impostazioni, gli elenchi di account e motori, i layout della scacchiera, le preparazioni contro gli avversari e le schede aperte. Le partite con modifiche non salvate vanno perse; la domanda ne indica il numero. I file PGN, i database e i progressi di allenamento restano.

**Versione dell’app e aggiornamenti**:
- Controlla la versione installata, la versione di Tauri e il sistema operativo tramite {{label:Menu.Help}} -> {{label:Menu.Help.About}} nel menu dell’applicazione. La versione installata è indicata anche in fondo a [[page:settings]].
- Studio verifica automaticamente gli aggiornamenti dopo l’avvio. Quando è disponibile un aggiornamento, una finestra di conferma chiede se scaricarlo. Un avviso mostra poi l’avanzamento e, quando l’aggiornamento è pronto, il pulsante {{label:Updater.RestartNow}}. Studio non si riavvia mai da solo. Se una scheda potrebbe avere modifiche non salvate, il pulsante non riavvia Studio: salva le modifiche, poi premilo di nuovo. Senza il pulsante, su Linux e macOS la nuova versione parte alla prossima apertura di Studio. Su Windows non è ancora installata e Studio la propone di nuovo in quel momento.
