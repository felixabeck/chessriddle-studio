---
id: online-accounts
title: Account online e preparazione sugli avversari
summary: Aggiungi account Lichess e Chess.com, scarica le tue partite e collega account online ai giocatori del database per studiare le aperture di un avversario.
source: c1c1f3821a5679bc
---

Gestisci i tuoi account Lichess e Chess.com su [[page:accounts]] ({{label:SideBar.Accounts}}).

Per aggiungere un account:
1. Fai clic su {{label:Home.Accounts.Add}} su [[page:accounts]].
2. Facoltativamente inserisci o seleziona un {{label:Home.Accounts.PlayerName}} per raggruppare più account sotto un unico profilo giocatore.
3. Scegli Lichess o Chess.com in {{label:Home.Accounts.Website}} e inserisci il {{label:Home.Accounts.Username}}.
4. Per Lichess, seleziona facoltativamente {{label:Home.Accounts.LoginWithBrowser}} per accedere con OAuth. L’accesso abilita scaricamenti più rapidi delle partite e gli esploratori delle aperture online di Lichess sulla scacchiera di analisi.
5. Fai clic su {{label:Common.Add}}.

Su ciascuna scheda account in [[page:accounts]]:
- Fai clic su {{label:Home.Accounts.UpdateStats}} per aggiornare punteggi e statistiche.
- Fai clic sul pulsante di download per scaricare le tue partite in un database locale (i download successivi scaricano solo le partite nuove dall’ultimo aggiornamento).
- Dopo il primo download, Studio scarica da solo le tue nuove partite: all’avvio, quando torni alla sua finestra e ogni mezz’ora finché è aperto.
- Su Linux e macOS, le partite scaricate sono conservate in un file PGN che il primo download crea nella cartella {{label:Library.Folders.OnlineGames}} di [[page:library]].
- Fai clic su {{label:Home.Accounts.RemoveAccount}} per rimuovere l’account.
- Una volta scaricate le partite, la parte destra di [[page:accounts]] mostra le tue statistiche personali ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} e {{label:Home.Personal.Openings}}).

Per studiare le aperture online di un avversario da un database:
1. Apri un database in [[page:library]] e passa alla scheda {{label:Databases.Card.Players}}.
2. Seleziona un giocatore per aprire la sua scheda.
3. Fai clic su {{label:Databases.Opponent.AddShort}} accanto al nome del giocatore per collegare uno o più nomi utente Lichess o Chess.com a quel giocatore.
4. Fai clic su {{label:Databases.Opponent.Manage}} per filtrare per {{label:Databases.OpeningTree.Since}} e {{label:Databases.Opponent.TimeControls}}, oppure per usare {{label:Databases.Opponent.RemoveGames}} o {{label:Databases.Opponent.Unlink}}.
5. Fai clic su {{label:Databases.Opponent.Download}} (o {{label:Databases.Opponent.Update}}) per scaricare le sue partite online.
6. Fai clic su {{label:Databases.OpeningTree.Prepare}} dalle schede della scheda del giocatore ({{label:Home.Personal.Preparation}} o {{label:Home.Personal.Openings}}) per aprire una scacchiera di analisi con le partite dell’avversario fissate nell’esploratore; apri prima {{label:Home.Personal.Openings}} per esplorare il suo albero delle aperture da torneo e online, filtrare per colore e {{label:Databases.OpeningTree.Since}} e scegliere una variante specifica.
