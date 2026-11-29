---
id: coach-training
title: Coach: il tuo allenamento
summary: Tieni il tuo piano di allenamento, i materiali di studio, le note di sessione in minuti e i resoconti settimanali o mensili in Studio, tutto in locale e secondo le tue regole.
source: 09e000469197f4d2
---

Apri [[page:coach]] ({{label:SideBar.Coach}}) e passa a [[page:coach-training]] ({{label:Coach.Section.Training}}) per tenere in un solo posto piano di allenamento, materiali, note di sessione e resoconti. Tutto funziona senza connessione AI, nulla è obbligatorio e nulla lascia questo computer, a meno che tu non pianifichi con il Coach.

Finché non esiste un piano, {{label:Coach.Section.Training}} chiede come vuoi impostare il tuo piano:
- {{label:Coach.Training.Setup.PlanWithCoach}}: compare mentre il Coach personale è attivo. Apre il Coach nel pannello laterale e gli chiede, nella conversazione in corso, di aiutarti a creare un piano di allenamento. Un piano proposto dal Coach viene salvato solo quando lo salvi tu nell'editor del piano.
- {{label:Coach.Training.Setup.StartFromTemplate}}: inserisci quante ore a settimana (da 1 a 40) vuoi allenarti e scegli {{label:Coach.Training.Setup.UseTemplate}}. Il modello semplice divide le ore in proporzione 3:3:2:2 tra quattro aree (giocare e analizzare le proprie partite, tattica e calcolo, aperture, finali e strategia), con tre domande settimanali e tre mensili. Non sa nulla di te; cambia ciò che vuoi prima di salvare.
- {{label:Coach.Training.Setup.HavePlan}}: apre l'editor del piano vuoto per inserire da zero la tua struttura.
- {{label:Coach.Training.Setup.NotNow}}: salta la configurazione per ora e ricorda la tua scelta; puoi tornare alla stessa domanda in qualsiasi momento con {{label:Coach.Training.Plan.StartPlan}} in {{label:Coach.Training.Tab.Plan}}.

Senza il Coach personale, una riga sotto le scelte porta a {{label:Coach.Training.Setup.OpenAiSettings}}, dove puoi collegare un Coach.

La sezione offre quattro viste, più {{label:Coach.Training.Action.LogSession}} nell'intestazione:
- {{label:Coach.Training.Tab.Week}}: mostra la settimana corrente (a partire dal giorno impostato nel piano, lunedì per impostazione predefinita), frecce per spostarsi tra settimane precedenti o successive, barre per i minuti registrati accanto all'obiettivo settimanale facoltativo di ciascuna area, i minuti senza area, il totale e il numero di sessioni, e le note della settimana dalla più recente alla più vecchia. Qui non vengono mostrati punteggi Elo, risultati o serie.
- {{label:Coach.Training.Tab.Plan}}: mostra il tuo obiettivo, una nota libera (dove scrivere le tue regole, come i giorni di riposo: Studio non usa un calendario per giorni della settimana), il primo giorno della settimana, le aree di allenamento con obiettivi settimanali facoltativi e le domande di resoconto settimanali e mensili. Fai clic su {{label:Coach.Notebook.Action.Edit}} per modificare qualsiasi elemento; rinominare un'area mantiene le sue sessioni, mentre rimuoverla lascia quelle sessioni senza area.
- {{label:Coach.Training.Tab.Materials}}: elenca libri, corsi, raccolte di esercizi o altre risorse con tipo, area, posizione e nota facoltativi. Gli indirizzi web si aprono nel browser al clic; indicazioni di scaffale o altre posizioni restano testo semplice. Usa {{label:Coach.Training.Materials.Finish}} per segnare una risorsa come completata, attiva {{label:Coach.Training.Materials.ShowFinished}} per vedere quelle completate e fai clic su {{label:Coach.Training.Materials.Reopen}} per riaprirne una.
- {{label:Coach.Training.Tab.Reviews}}: mostra eventuali resoconti proposti e i tuoi resoconti settimanali e mensili salvati, dal più recente al più vecchio.

Fai clic su {{label:Coach.Training.Action.LogSession}} da qualsiasi punto di {{label:Coach.Section.Training}} per annotare a mano una sessione in minuti, che si sia svolta in Studio, su un libro o sulla scacchiera. Scegli una data (oggi per impostazione predefinita), i minuti, un'area facoltativa, un materiale non completato facoltativo e una nota; in seguito puoi modificare o eliminare le note.

I resoconti settimanali e mensili vengono proposti, mai imposti:
- Quando apri [[page:coach]], Studio controlla se l'ultima settimana conclusa o l'ultimo mese solare concluso non è ancora stato esaminato né saltato e se esiste un piano oppure hai registrato almeno una sessione in quel periodo. Viene proposto solo l'ultimo periodo concluso, mai gli arretrati, e fuori da [[page:coach]] non appare nulla.
- Scegli {{label:Coach.Training.Review.Skip}} per chiudere una proposta senza scrivere un resoconto, oppure avvia il resoconto per vedere tre blocchi di dati accanto alle tue domande: {{label:Coach.Training.Review.Facts.Training}} (minuti registrati rispetto agli obiettivi), {{label:Coach.Training.Review.Facts.OwnGames}} (numero di partite analizzate ed errori per tipo dalla cache locale) e {{label:Coach.Training.Review.Facts.GameNotes}} (numero di note, spunti per categoria e principi rispettati o violati).
- I resoconti mensili includono anche {{label:Coach.Training.Review.RatingsTitle}}, dove digiti a mano eventuali righe di punteggio (ad esempio rapid o a tavolino), con le etichette e fino a sei valori precedenti mostrati accanto. Lascia vuoto il valore per escludere quella riga al salvataggio.
- I resoconti mantengono i dati memorizzati così come mostrati al momento del salvataggio; modificarli in seguito aggiorna risposte e punteggi senza riscrivere i dati salvati, e {{label:Common.Delete}} chiede conferma una volta prima di rimuovere un resoconto.

Allenamento condivide lo stesso database locale di [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}). Apri {{label:Coach.Notebook.Menu.Label}} nel taccuino per eseguire {{label:Coach.Notebook.Menu.Export}} — che include piano, materiali, note di sessione per mese e resoconti — e per usare gli stessi backup giornalieri e opzioni di ripristino.
