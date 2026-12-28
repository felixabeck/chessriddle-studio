---
id: library-and-files
title: File e Biblioteca
summary: Configura una cartella di lavoro, crea e organizza file PGN, apri e salva partite e gestisci il cestino.
source: d38120f1a0951b9c
---

[[page:library]] ({{label:SideBar.Library}}) riunisce i file PGN del tuo spazio di lavoro (partite, repertori, tornei, puzzle e altri file) e i tuoi database di partite.

Prima di creare file, scegli una cartella di lavoro. Se non è ancora impostata alcuna cartella, fai clic su {{label:Files.ChooseFolder}} in [[page:library]], oppure configura [[setting:files-directory]] ({{label:Settings.Directories.Files}}) sotto [[settings-category:directories]].

Su [[page:library]]:
- Fai clic su {{label:Files.CreateFile}} per creare un nuovo file PGN o su {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} per organizzare i file in sottocartelle.
- Usa il campo {{label:Common.Search}} e il menu {{label:Files.FileType}} per filtrare per tipo di file o {{label:Library.GamesDatabase}}.
- Seleziona un file per visualizzarne l’anteprima delle partite (l’anteprima può nascondere le mosse con il pulsante a forma di occhio, [[setting:hide-preview-moves]]), aprirlo sulla scacchiera di analisi oppure usare {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} e {{label:Common.Delete}}.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} nell’anteprima di un file salva una copia identica del file, ad esempio un repertorio con tutte le sue varianti, nella posizione che scegli.
- Per le partite scaricate dai tuoi account e gli altri file PGN con un indice di ricerca, {{label:Collections.SearchGames}} mostra le stesse partite nella vista database, con filtri e statistiche su giocatori e aperture. Un doppio clic su un file di questo tipo nell’elenco apre la stessa vista. Il file PGN resta l’originale: le modifiche che fai lì vengono salvate nel file.
- Trascina un file PGN o una singola partita su un database per copiarli al suo interno. Rilascia file PGN dal gestore dei file su un database per importarli, oppure in qualsiasi altro punto per aprirli come schede scacchiera.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} crea una cartella per i tuoi database. Trascina al suo interno database e cartelle oppure usa {{label:Files.Move}}. Le cartelle sono vere cartelle nella tua cartella dei database. I nuovi download delle tue partite online finiscono in {{label:Library.Folders.OnlineGames}}, le partite di un avversario in {{label:Library.Folders.Opponents}}; puoi spostarle dove vuoi.

Mentre modifichi un file sulla scacchiera di analisi:
- Salva le modifiche con il pulsante di salvataggio nella barra superiore della scacchiera (visibile quando il salvataggio automatico è disattivato, non disponibile o non è riuscito), {{label:Menu.File}} -> {{label:Common.Save}}, oppure con la scorciatoia {{label:Settings.Keybinds.Actions.SAVE_FILE}}.
- Attiva [[setting:auto-save]] ({{label:Settings.AutoSave}}) per salvare automaticamente le modifiche ai file aperti.
- Usa {{label:Menu.File}} -> {{label:Board.Database.Save}} (o {{label:Board.Action.More}} -> {{label:Board.Database.Save}} nella barra superiore della scacchiera) per salvare la partita corrente in un altro file della libreria o database.

Spostare un file in {{label:Files.Trash}} non lo elimina subito in modo definitivo. Puoi fare subito clic su {{label:Common.Undo}} nell’avviso, oppure scorrere fino alla sezione {{label:Files.Trash}} in [[page:library]] per usare {{label:Files.Restore}}, {{label:Files.DeletePermanently}} o {{label:Files.EmptyTrash}}.

Quando il tuo account ChessRiddle è collegato, fai clic su {{label:Library.Sync.Action}} su [[page:library]] per sincronizzare i file PGN e i database di partite selezionati con la tua libreria privata su ChessRiddle (fino a 100 file, 5 MB, 40.000 mosse e 5.000 partite per file). Modifiche, rinomine, deselezioni ed eliminazioni aggiornano automaticamente i tuoi file su ChessRiddle; le cronologie delle partite scaricate restano in locale. Disattivando la sincronizzazione puoi scegliere se mantenere o rimuovere i file sincronizzati su ChessRiddle. Per usare i tuoi file su un altro computer, accedi lì con lo stesso account e attiva la sincronizzazione; i file dei tuoi altri dispositivi compaiono nella finestra di sincronizzazione e {{label:Library.Sync.Remote.Get}} li scarica. Da quel momento le modifiche al contenuto fatte su un dispositivo arrivano agli altri, e Studio controlla ChessRiddle ogni minuto. Un nuovo nome compare su ChessRiddle, ma non sugli altri tuoi computer. Se su un computer deselezioni un file, lo elimini o lo rimuovi da ChessRiddle, gli altri tuoi computer conservano il loro e mostrano «{{label:Library.Sync.File.RemovedElsewhere}}». Lì {{label:Library.Sync.File.UploadAgain}} lo riporta su ChessRiddle e {{label:Files.MoveToTrash}} toglie un file PGN anche da quel computer. Se un file è stato modificato su due dispositivi, o se il tuo dispositivo e ChessRiddle hanno file con lo stesso nome ma contenuto diverso, Studio chiede quale versione tenere: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} o {{label:Library.Sync.Conflict.KeepBoth}}. Se scegli un’altra cartella dei database e i database sincronizzati non vi si trovano, la loro sincronizzazione si ferma e Studio chiede che cosa fare delle loro copie su ChessRiddle: {{label:Library.Sync.DatabaseFolder.Keep}} o {{label:Library.Sync.DatabaseFolder.Remove}}. Il sito resta in sola lettura.
