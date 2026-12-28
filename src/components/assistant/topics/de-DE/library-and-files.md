---
id: library-and-files
title: Dateien und die Bibliothek
summary: Workspace-Ordner einrichten, PGN-Dateien erstellen und ordnen, Partien öffnen und speichern sowie den Papierkorb verwalten.
source: 562e4aeca7da4565
---

[[page:library]] ({{label:SideBar.Library}}) führt deine Workspace-PGN-Dateien (Partien, Repertoires, Turniere, Puzzles und sonstige Dateien) mit deinen Partiedatenbanken zusammen.

Bevor du Dateien anlegst, wähle einen Workspace-Ordner aus. Wenn noch kein Ordner festgelegt ist, klicke in [[page:library]] auf {{label:Files.ChooseFolder}} oder richte [[setting:files-directory]] ({{label:Settings.Directories.Files}}) unter [[settings-category:directories]] ein.

In [[page:library]]:
- Klicke auf {{label:Files.CreateFile}}, um eine neue PGN-Datei anzulegen, oder auf {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}}, um Dateien in Unterordner zu gliedern.
- Nutze das Eingabefeld {{label:Common.Search}} und das Auswahlmenü {{label:Files.FileType}}, um nach Dateityp oder {{label:Library.GamesDatabase}} zu filtern.
- Wähle eine Datei aus, um eine Vorschau ihrer Partien anzuzeigen (die Vorschau kann ihre Züge mit dem Auge-Button ausblenden, [[setting:hide-preview-moves]]), sie auf dem Analysebrett zu öffnen oder {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} und {{label:Common.Delete}} zu verwenden.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} in der Vorschau einer Datei speichert eine identische Kopie der Datei, zum Beispiel ein Repertoire mit allen Varianten, an einem Ort deiner Wahl.
- Bei Partien, die du von deinen Konten heruntergeladen hast, und anderen PGN-Dateien mit Suchindex zeigt {{label:Collections.SearchGames}} dieselben Partien in der Datenbankansicht, mit Filtern und Statistiken zu Spielern und Eröffnungen. Ein Doppelklick auf eine solche Datei in der Liste öffnet dieselbe Ansicht. Die PGN-Datei bleibt das Original: Änderungen, die du dort machst, werden in ihr gespeichert.
- Ziehe eine PGN-Datei oder eine einzelne Partie auf eine Datenbank, um sie dorthin zu kopieren. Lege PGN-Dateien aus dem Dateimanager auf einer Datenbank ab, um sie zu importieren, oder an einer anderen Stelle, um sie als Brett-Tabs zu öffnen.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} legt einen Ordner für deine Datenbanken an. Ziehe Datenbanken und Ordner hinein oder nutze {{label:Files.Move}}. Die Ordner sind echte Ordner in deinem Datenbank-Ordner. Neue Downloads deiner eigenen Online-Partien landen in {{label:Library.Folders.OnlineGames}}, die Partien eines Gegners in {{label:Library.Folders.Opponents}}; du kannst sie beliebig verschieben.

Während du eine Datei auf dem Analysebrett bearbeitest:
- Speichere Änderungen über die Speichern-Schaltfläche in der oberen Leiste des Bretts (sichtbar, wenn automatisches Speichern ausgeschaltet, nicht verfügbar oder fehlgeschlagen ist), über {{label:Menu.File}} -> {{label:Common.Save}} oder mit dem Tastenkürzel {{label:Settings.Keybinds.Actions.SAVE_FILE}}.
- Aktiviere [[setting:auto-save]] ({{label:Settings.AutoSave}}), um Änderungen an geöffneten Dateien automatisch zu sichern.
- Nutze {{label:Menu.File}} -> {{label:Board.Database.Save}} (oder {{label:Board.Action.More}} -> {{label:Board.Database.Save}} in der oberen Leiste des Bretts), um die aktuelle Partie in einer anderen Bibliotheksdatei oder Datenbank zu speichern.

Das Verschieben einer Datei in {{label:Files.Trash}} löscht sie nicht sofort endgültig. Du kannst im Hinweis direkt auf {{label:Common.Undo}} klicken oder in [[page:library]] zum Bereich {{label:Files.Trash}} scrollen, um eine Datei mit {{label:Files.Restore}} wiederherzustellen, sie mit {{label:Files.DeletePermanently}} zu entfernen oder {{label:Files.EmptyTrash}} auszuführen.

Wenn dein ChessRiddle-Konto verbunden ist, klicke in [[page:library]] auf {{label:Library.Sync.Action}}, um ausgewählte PGN-Dateien und Partiedatenbanken in deine private Bibliothek auf ChessRiddle zu synchronisieren (bis zu 100 Dateien, 5 MB, 40.000 Züge und 5.000 Partien pro Datei). Änderungen, Umbenennungen, Abwahlen und Löschungen werden automatisch übernommen; heruntergeladene Partieverläufe bleiben lokal. Beim Ausschalten kannst du entscheiden, ob die synchronisierten Dateien auf ChessRiddle behalten oder entfernt werden. Um deine Dateien auf einem anderen Computer zu nutzen, melde dich dort mit demselben Konto an und schalte die Synchronisierung ein; Dateien von deinen anderen Geräten stehen im Synchronisierungsdialog, und {{label:Library.Sync.Remote.Get}} lädt sie herunter. Danach erreichen Änderungen auf einem Gerät auch die anderen, und Studio prüft ChessRiddle jede Minute. Wurde eine Datei auf zwei Geräten geändert oder haben dein Gerät und ChessRiddle Dateien mit gleichem Namen, aber anderem Inhalt, fragt Studio, welche Version bleibt: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} oder {{label:Library.Sync.Conflict.KeepBoth}}. Wählst du einen anderen Datenbankordner und synchronisierte Datenbanken liegen nicht darin, pausiert ihre Synchronisierung und Studio fragt, was mit ihren Kopien auf ChessRiddle geschehen soll: {{label:Library.Sync.DatabaseFolder.Keep}} oder {{label:Library.Sync.DatabaseFolder.Remove}}. Die Website selbst bleibt schreibgeschützt.
