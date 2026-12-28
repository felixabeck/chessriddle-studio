---
id: library-and-files
title: Bestanden en de Bibliotheek
summary: Stel een werkmap in, maak en orden PGN-bestanden, open en bewaar partijen en beheer de prullenbak.
source: d38120f1a0951b9c
---

[[page:library]] ({{label:SideBar.Library}}) brengt de PGN-bestanden uit je werkmap (partijen, repertoires, toernooien, puzzels en andere bestanden) en je partijdatabases samen.

Kies een werkmap voordat je bestanden maakt. Is er nog geen map ingesteld, klik dan op {{label:Files.ChooseFolder}} op [[page:library]], of stel [[setting:files-directory]] ({{label:Settings.Directories.Files}}) in onder [[settings-category:directories]].

Op [[page:library]]:
- Klik op {{label:Files.CreateFile}} om een nieuw PGN-bestand te maken, of op {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} om bestanden in submappen te ordenen.
- Gebruik het veld {{label:Common.Search}} en de keuzelijst {{label:Files.FileType}} om te filteren op bestandstype of {{label:Library.GamesDatabase}}.
- Selecteer een bestand om een voorvertoning van de partijen te zien (met de knop met het oog verberg je daarin de zetten, [[setting:hide-preview-moves]]), open het op het analysebord, of gebruik {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} en {{label:Common.Delete}}.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} in de voorvertoning van een bestand slaat een identieke kopie van het bestand op, bijvoorbeeld een repertoire met alle varianten, op een plaats die je kiest.
- Bij partijen die van je accounts zijn gedownload, en bij andere PGN-bestanden met een zoekindex, toont {{label:Collections.SearchGames}} dezelfde partijen in de databaseweergave, met filters en statistieken over spelers en openingen. Een dubbelklik op zo'n bestand in de lijst opent dezelfde weergave. Het PGN-bestand blijft het origineel: wijzigingen die je daar maakt, worden erin opgeslagen.
- Sleep een PGN-bestand of één partij naar een database om die te kopiëren. Laat PGN-bestanden uit je bestandsbeheer op een database los om ze te importeren, of ergens anders om ze als bordtabbladen te openen.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} maakt een map voor je databases. Sleep databases en mappen erin, of gebruik {{label:Files.Move}}. Het zijn echte mappen in je databasemap. Nieuwe downloads van je eigen onlinepartijen gaan naar {{label:Library.Folders.OnlineGames}}, de partijen van een tegenstander naar {{label:Library.Folders.Opponents}}; je kunt ze overal heen verplaatsen.

Terwijl je een bestand op het analysebord bewerkt:
- Sla wijzigingen op met de opslagknop in de balk boven het bord (zichtbaar als automatisch opslaan uitstaat, niet beschikbaar is of is mislukt), met {{label:Menu.File}} -> {{label:Common.Save}} of met de sneltoets {{label:Settings.Keybinds.Actions.SAVE_FILE}}.
- Schakel [[setting:auto-save]] ({{label:Settings.AutoSave}}) in om bewerkingen van geopende bestanden automatisch op te slaan.
- Gebruik {{label:Menu.File}} -> {{label:Board.Database.Save}} (of {{label:Board.Action.More}} -> {{label:Board.Database.Save}} in de balk boven het bord) om de huidige partij in een ander bibliotheekbestand of een andere database op te slaan.

Een bestand dat je naar {{label:Files.Trash}} verplaatst, wordt niet meteen definitief verwijderd. Je kunt direct op {{label:Common.Undo}} in de melding klikken, of naar het onderdeel {{label:Files.Trash}} in [[page:library]] scrollen voor {{label:Files.Restore}}, {{label:Files.DeletePermanently}} of {{label:Files.EmptyTrash}}.

Als je ChessRiddle-account is verbonden, klik je op {{label:Library.Sync.Action}} op [[page:library]] om geselecteerde PGN-bestanden en partijdatabases met je privébibliotheek op ChessRiddle te synchroniseren (maximaal 100 bestanden, en per bestand 5 MB, 40.000 zetten en 5.000 partijen). Bewerkingen, nieuwe namen, deselecties en verwijderingen werken je bestanden op ChessRiddle automatisch bij; gedownloade partijgeschiedenissen blijven lokaal. Als je de synchronisatie uitschakelt, kun je de gesynchroniseerde bestanden op ChessRiddle houden of verwijderen. Wil je je bestanden op een andere computer gebruiken, meld je daar dan met hetzelfde account aan en schakel de synchronisatie in; bestanden van je andere apparaten staan in het synchronisatievenster, en {{label:Library.Sync.Remote.Get}} downloadt ze. Vanaf dan komen bewerkingen op het ene apparaat ook op de andere, en Studio kijkt elke minuut bij ChessRiddle. Een nieuwe naam verschijnt op ChessRiddle, maar niet op je andere computers. Als je op één computer een bestand deselecteert, verwijdert of van ChessRiddle haalt, houden je andere computers hun bestand en tonen ze "{{label:Library.Sync.File.RemovedElsewhere}}". Daar zet {{label:Library.Sync.File.UploadAgain}} het terug op ChessRiddle, en {{label:Files.MoveToTrash}} haalt een PGN-bestand ook van die computer weg. Is een bestand op twee apparaten gewijzigd, of hebben je apparaat en ChessRiddle bestanden met dezelfde naam maar een andere inhoud, dan vraagt Studio welke versie je wilt houden: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} of {{label:Library.Sync.Conflict.KeepBoth}}. Kies je een andere databasemap en staan gesynchroniseerde databases daar niet in, dan pauzeert de synchronisatie van databases en vraagt Studio wat er met hun kopieën op ChessRiddle moet gebeuren: {{label:Library.Sync.DatabaseFolder.Keep}} of {{label:Library.Sync.DatabaseFolder.Remove}}. De website zelf blijft alleen-lezen.
