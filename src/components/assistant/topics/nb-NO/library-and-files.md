---
id: library-and-files
title: Filer og biblioteket
summary: Sett opp en arbeidsmappe, opprett og organiser PGN-filer, åpne og lagre partier og administrer papirkurven.
source: ea0025a9a75510d5
---

[[page:library]] ({{label:SideBar.Library}}) samler PGN-filene i arbeidsområdet ditt (partier, repertoarer, turneringer, oppgaver og andre filer) sammen med partidatabasene dine.

Før du oppretter filer må du velge en arbeidsmappe. Hvis ingen mappe er valgt ennå, klikker du {{label:Files.ChooseFolder}} på [[page:library]], eller konfigurerer [[setting:files-directory]] ({{label:Settings.Directories.Files}}) under [[settings-category:directories]].

På [[page:library]]:
- Klikk {{label:Files.CreateFile}} for å opprette en ny PGN-fil eller {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} for å organisere filer i undermapper. Gi en mappe nytt navn med {{label:Library.Folders.Rename}} (blyanten i raden); filene beholder treningsfremgangen. {{label:Library.Folders.OnlineGames}} beholder navnet sitt og står alltid sist.
- Bruk søkefeltet {{label:Common.Search}} og rullegardinmenyen {{label:Files.FileType}} til å filtrere etter filtype eller {{label:Library.GamesDatabase}}.
- Velg en fil for å forhåndsvise partiene i den (forhåndsvisningen kan skjule trekkene med øyeknappen, [[setting:hide-preview-moves]]), åpne den på analysebrettet eller bruke {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} og {{label:Common.Delete}}.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} i forhåndsvisningen av en fil lagrer en identisk kopi av filen, for eksempel et repertoar med alle variantene, der du velger.
- På Linux og macOS viser {{label:Collections.SearchGames}}, for partier du har lastet ned fra kontoene dine og andre PGN-filer med søkeindeks, de samme partiene i databasevisningen, med filtre og statistikk over spillere og åpninger. Et dobbeltklikk på en slik fil i listen åpner den samme visningen. PGN-filen forblir originalen: endringer du gjør der, lagres i den.
- Dra en PGN-fil eller et enkelt parti til en database for å kopiere det dit. Slipp PGN-filer fra filbehandleren på en database for å importere dem, eller hvor som helst ellers for å åpne dem som brettfaner.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} oppretter en mappe for databasene dine. Dra databaser og mapper inn i den, eller bruk {{label:Files.Move}}. Mappene er ekte mapper i databasemappen din. Nedlastede partier til en motstander havner i {{label:Library.Folders.Opponents}}. Dine egne nettpartier havner i {{label:Library.Folders.OnlineGames}}: på Windows i databasemappen din, på Linux og macOS som PGN-filer blant filene dine. Du kan flytte partiene hvor du vil.

Mens du redigerer en fil på analysebrettet:
- Lagre endringer med lagreknappen i brettets topplinje (vises når automatisk lagring er slått av, utilgjengelig eller mislyktes), {{label:Common.Save}} i programmenyen, eller hurtigtasten {{label:Settings.Keybinds.Actions.SAVE_FILE}}.
- Slå på [[setting:auto-save]] ({{label:Settings.AutoSave}}) for å lagre endringer i åpnede filer automatisk.
- Bruk {{label:Board.Database.Save}} i programmenyen (eller {{label:Board.Action.More}} -> {{label:Board.Database.Save}} i brettets topplinje) for å lagre det gjeldende partiet i en annen biblioteksfil eller database.

Å flytte en fil til {{label:Files.Trash}} sletter den ikke permanent med én gang. Du kan klikke {{label:Common.Undo}} direkte i varselet, eller bla ned til delen {{label:Files.Trash}} i [[page:library]] for å bruke {{label:Files.Restore}}, {{label:Files.DeletePermanently}} eller {{label:Files.EmptyTrash}}.

Når ChessRiddle-kontoen din er tilkoblet, klikker du {{label:Library.Sync.Action}} på [[page:library]] for å synkronisere valgte PGN-filer og partidatabaser til ditt private bibliotek på ChessRiddle (opptil 100 filer, 5 MB, 40 000 trekk og 5 000 partier per fil). Redigeringer, navneendringer, fravalg og slettinger oppdaterer filene dine på ChessRiddle automatisk; nedlastede partihistorikker forblir lokale. Når du slår av synkronisering, kan du velge å beholde eller fjerne de synkroniserte filene på ChessRiddle. For å bruke filene dine på en annen datamaskin logger du inn der med samme konto og slår på synkronisering; filer fra de andre enhetene dine vises i synkroniseringsdialogen, og {{label:Library.Sync.Remote.Get}} laster dem ned. Etter det når redigeringer på én enhet de andre, og Studio sjekker ChessRiddle hvert minutt. Et nytt navn vises på ChessRiddle, men ikke på de andre datamaskinene dine. Hvis du velger bort en fil, sletter den eller fjerner den fra ChessRiddle på én datamaskin, beholder de andre datamaskinene sin fil og viser «{{label:Library.Sync.File.RemovedElsewhere}}». Der legger {{label:Library.Sync.File.UploadAgain}} den tilbake på ChessRiddle, og {{label:Files.MoveToTrash}} fjerner en PGN-fil fra den datamaskinen også. Hvis en fil ble endret på to enheter, eller enheten din og ChessRiddle har filer med samme navn, men ulikt innhold, spør Studio hvilken versjon som skal beholdes: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} eller {{label:Library.Sync.Conflict.KeepBoth}}. Hvis du velger en annen databasemappe og synkroniserte databaser ikke ligger der, settes synkroniseringen av databaser på pause, og Studio spør hva som skal skje med kopiene på ChessRiddle: {{label:Library.Sync.DatabaseFolder.Keep}} eller {{label:Library.Sync.DatabaseFolder.Remove}}. Selve nettstedet er fortsatt skrivebeskyttet.
