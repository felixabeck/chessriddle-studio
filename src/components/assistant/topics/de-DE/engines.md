---
id: engines
title: Schach-Engines und das Analysepanel
summary: Lokale und Cloud-Engines installieren oder hinzufügen, UCI-Optionen konfigurieren und Live-Analyse auf dem Brett nutzen.
source: 7edcdf42ce9e6e78
---

Verwalte deine Schach-Engines auf [[page:engines]] ({{label:SideBar.Engines}}).

Um eine Engine hinzuzufügen, klicke auf [[page:engines]] auf {{label:Common.AddNew}}, um {{label:Engines.Add.Title}} zu öffnen:
- {{label:Common.Download}}: Eine vorkonfigurierte Engine (wie Stockfish) mit {{label:Common.Install}} aus dem Katalog installieren. Maia spielt wie ein Mensch mit der Wertungszahl, die du wählst. Leela Chess Zero gibt es hier für Windows, es benötigt eine NVIDIA-Grafikkarte.
- {{label:Engines.Add.Cloud}}: Online-Analyse-Engines (ChessDB oder Lichess Cloud) mit {{label:Common.Add}} hinzufügen.
- {{label:Engines.Add.FromFile}}: Eine bereits auf deinem Computer vorhandene UCI-Engine-Datei einbinden.

Wähle eine Engine auf [[page:engines]] aus, um sie einzurichten. Bei lokalen Engines kannst du allgemeine Angaben bearbeiten, Standard-UCI-Optionen (wie Threads, Hash und MultiPV) festlegen, Ressourcendateien wie Syzygy-Endspieldatenbanken anhängen, mit {{label:Engines.Settings.Reset}} die Standardwerte wiederherstellen, mit {{label:Common.Duplicate}} die Konfiguration kopieren oder sie mit {{label:Common.Remove}} entfernen. Bei Cloud-Engines kannst du den Namen und {{label:Engines.Settings.NumOfLines}} anpassen. Für jede Engine kannst du unter {{label:Settings.Drawing.Color}} die Farbe ihrer Karte und ihrer Pfeile auf dem Brett wählen und mit einem Klick auf ihr Bild ein anderes aussuchen.

Für eine neuere Version einer Engine, oder wenn ihre Programmdatei verschoben oder ersetzt wurde, klicke auf {{label:Engines.Upgrade.Title}}: Wähle eine Version aus dem Katalog oder klicke auf {{label:Engines.Program.ChooseFile}}. Die Engine behält alle Einstellungen, die das neue Programm unterstützt, sowie Farbe und Bild.

Öffne auf dem Analysebrett den Tab {{label:Board.Tabs.Analysis}}:
- Klicke auf {{label:Board.Analysis.SelectEngines}}, um festzulegen, welche installierten Engines im Panel geladen werden, oder auf {{label:Board.Analysis.ManageEngines}}, um zu [[page:engines]] zu springen.
- Klicke auf einer Engine-Karte auf {{label:Board.Analysis.EnableEngine}} oder {{label:Board.Analysis.DisableEngine}}, um die Analyse zu starten oder zu pausieren, oder nutze {{label:Board.Analysis.EnableAllEngines}} in der unteren Zeile.
- Beim ersten Öffnen startet ein Brett Engines von selbst, wie in [[setting:engine-start]] eingestellt: standardmäßig die Engines, die du zuletzt von Hand gestartet hast.
- Klicke auf {{label:Board.Analysis.CheckThreat}} (oder drücke das Tastenkürzel {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}}), um die gegnerische Drohung zu analysieren.
- Wähle über die Variantenauswahl auf der Karte 1 bis 5 Varianten oder klicke auf {{label:Board.Analysis.EngineSettings}}, um tab-spezifische Einstellungen wie Suchlimit und UCI-Optionen anzupassen.
- Ziehe eine Engine-Karte an ihrem Sechs-Punkte-Griff ({{label:Board.Analysis.ReorderEngine}}), um sie neu zu ordnen oder als eigenes Fenster auf das Brett zu ziehen, oder klicke auf den Griff, um sie per Tastatur zu verschieben. Klicke auf {{label:Board.Area.ReturnToEngines}} oder ziehe das Fenster zurück auf die Tab-Leiste (oder die Kopfzeile von {{label:Board.Tabs.Analysis}}), um es zurückzugeben. Klicke im Fenster auf den Namen der Engine, um eine andere deiner Engines an dieselbe Stelle zu setzen. Um eine Engine auf einem anderen Bildschirm zu zeigen, wähle {{label:Board.SecondWindow.Move}} im Menü ihres Griffs oder in der Kopfzeile ihres Fensters (ziehe ein schmales Fenster breiter, um die Schaltfläche zu sehen); das Thema „Analysebrett, Varianten, Kommentare und Pfeile“ erklärt das zweite Fenster.
- Wenn eine Engine ausfällt, klicke neben {{label:Board.Analysis.RetryEngine}} auf {{label:Board.Analysis.Logs}}, um ihre UCI-Kommunikation anzusehen. Bei einer laufenden Engine findest du denselben Button unter {{label:Board.Analysis.EngineSettings}} auf ihrer Karte.

Steuere Engine-Pfeile auf dem Brett unter [[setting:arrows]] ({{label:Settings.Arrows}}). Lokale Engines werden in dem unter [[setting:engines-directory]] festgelegten Ordner gespeichert.
