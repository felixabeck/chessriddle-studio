---
id: coach-notebook
title: Coach: il tuo taccuino
summary: Conserva i tuoi principi scacchistici, le lezioni con posizione e gli appunti di studio in Studio, con backup giornalieri ed esportazione in Markdown.
source: 6a6c0ad25072eb30
---

Apri [[page:coach]] ({{label:SideBar.Coach}}) e passa a [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) per tenere in un solo posto i tuoi principi scacchistici, le lezioni su posizione e gli appunti di studio. Il taccuino parte vuoto, resta su questo computer e funziona senza alcuna connessione AI.

Il taccuino ha tre schede con contatori:
- {{label:Coach.Notebook.Tab.Principles}}: regole e abitudini con cui vuoi giocare. Metti in evidenza fino a cinque principi per mostrarli per primi sotto {{label:Coach.Notebook.Focus.Heading}}. Studio ne consiglia circa tre; archiviare un principio lo toglie dall'evidenza.
- {{label:Coach.Notebook.Tab.Lessons}}: posizioni chiave con una sequenza di mosse facoltativa e note. Fai clic su {{label:Coach.Notebook.Action.OpenInAnalysis}} su una scheda lezione per aprire quella posizione e la sua linea in una nuova scheda di analisi.
- {{label:Coach.Notebook.Tab.Notes}}: appunti liberi di studio, riflessioni e promemoria.

Fai clic su {{label:Coach.Notebook.Action.New}} per creare una voce, oppure su {{label:Coach.Notebook.Action.Edit}} su una scheda per modificarla:
- Aggiungi un'etichetta di gruppo facoltativa per organizzare le schede sotto intestazioni di gruppo, con le voci senza gruppo per prime. I gruppi esistenti vengono proposti come suggerimenti.
- Scrivi le note in testo semplice con formattazione leggera: paragrafi, elenchi `-` e `1.`, `**grassetto**`, `*corsivo*` e codice in linea tra apici inversi.
- Usa il campo di ricerca per filtrare per titolo, note, gruppo o fonte.
- Usa {{label:Coach.Notebook.Action.Archive}} per nascondere le voci non più attive, attiva {{label:Coach.Notebook.ShowArchived}} per rivederle e fai clic su {{label:Coach.Notebook.Action.Restore}} per ripristinarle. {{label:Coach.Notebook.Action.Delete}} chiede conferma una sola volta ed elimina definitivamente.

Per salvare una posizione direttamente da una scacchiera di analisi, apri {{label:Board.Action.More}} nella barra superiore e scegli {{label:Board.Action.SavePositionToNotebook}}. Studio precompila la posizione selezionata, l'orientamento della scacchiera, fino a dieci mosse successive e una fonte tratta dalle intestazioni della partita senza modificare la partita.

Apri il menu {{label:Coach.Notebook.Menu.Label}} per esportare o controllare i backup:
- Scegli {{label:Coach.Notebook.Menu.Export}} per salvare un documento Markdown con tutte le voci attive e un'appendice delle voci archiviate.
- Studio salva automaticamente un backup giornaliero prima della prima modifica di ogni giorno e conserva i sette backup più recenti. Il menu mostra la data del backup più recente.
- Se il file del taccuino è danneggiato, Studio lo lascia intatto e offre due azioni di ripristino: ripristinare il backup valido più recente oppure scegliere {{label:Coach.Notebook.Recovery.StartEmpty}}. Entrambe le azioni conservano il file danneggiato come copia separata.
