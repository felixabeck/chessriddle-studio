---
id: ai-connections
title: Coach und KI-Verbindungen
summary: Verbinde einen KI-Anbieter oder ein lokales Modell, um den Coach zu nutzen.
source: 20317703c58b4ebd
---

KI-Verbindungen versorgen den Coach, auf jeder Seite und am Brett. Frag ihn zu deinem Schach oder dazu, wie Studio funktioniert. Verwalte deine Verbindungen unter [[settings-category:coach]] ({{label:Settings.AI}}).

Eine Verbindung kann in [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) auch die Stellung einer Lektion aus einem Bild lesen: Gesendet wird nur das Bild, nach einem Hinweis, der einmal pro Verbindung fragt.

Um eine Verbindung hinzuzufügen, wähle unter [[settings-category:coach]] eine dieser Optionen:
- {{label:Settings.Coach.SignIn.ChatGpt}}: Melde dich im Browser mit deinem ChatGPT-Konto an. Dafür brauchst du ein ChatGPT-Plus- oder -Pro-Abo: ChatGPT lässt andere Apps kein kostenloses Konto nutzen.
- {{label:Settings.Coach.SignIn.Grok}}: Melde dich mit einem Gerätecode bei Grok an (inoffiziell).
- {{label:Settings.Coach.Connections.Add}}: Gib eine OpenAI-kompatible Basisadresse und optional einen API-Schlüssel ein. Voreinstellungen gibt es für OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama und LM Studio. Der Coach sendet mit jeder Frage mehr als 20.000 Token, noch vor deinen eigenen Worten. Ein lokales Modell in Ollama oder LM Studio braucht deshalb eine Kontextlänge von mindestens 64.000 Token, die du in dem Programm einstellst. Ist sie kleiner, schlagen Fragen fehl oder das Modell sieht einen Teil davon nie.

Schlüssel und Anmeldedaten werden im Schlüsselbund deines Computers gespeichert. Sobald mindestens eine Verbindung gespeichert ist, erscheint der Coach im Menü {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) und in der Navigationsleiste ({{label:Navigation.AskCoach}}).

Wähle die Verbindung, das Modell und die Denktiefe unter [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Der Coach antwortet mit dieser Auswahl. Die Modell-Schaltfläche neben {{label:Coach.Send}} zeigt an, welches Modell antwortet, und ändert dieselbe Auswahl; {{label:Coach.NewConversation}} sitzt daneben.

Nutze {{label:Settings.Coach.Connection.Check}} bei einer Verbindung, um sie zu prüfen und verfügbare Modelle aufzulisten, oder {{label:Settings.Coach.Connection.Remove}}, um sie zu entfernen.

So nutzt du den Coach auf dem Analysebrett:
- Öffne den Tab {{label:Board.Tabs.Coach}} (oder drücke das Tastenkürzel {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Der Coach benötigt eine lokale Schach-Engine, um seine Analysevarianten zu prüfen. Wähle unter [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), welche Engine er nutzt, oder installiere eine unter [[page:engines]] ({{label:SideBar.Engines}}).
- Frage nach der Stellung auf dem Brett, der ganzen Partie oder deinem Training. Der Coach prüft die Stellung nur dann mit der Engine, wenn deine Frage das braucht.
- Zugfolgen in Antworten des Coach kannst du mit dem Mauszeiger überfahren oder anklicken, um sie auf einem Minibrett anzusehen, ohne die Partie zu verändern. Klicke neben einer Variante auf {{label:Coach.InsertLine}}, um sie als Variante einzufügen.

Was der Coach weiß und tut:
- Der Coach kennt deinen Trainingsplan und deine Materialien, dein Notizbuch, dein Trainingsprotokoll samt Rückblicken sowie deine überprüften Partien und spricht mit dir über dein Training, deine Partien und deine Fortschritte. Für deine Wertung nimmt er die neueste gewertete Partie je Seite und Bedenkzeit unter den überprüften Partien, die er liest, jeweils mit dem Datum dieser Partie, sodass eine alte Wertung als alt erkennbar ist. Von jedem Trainingsmaterial kennt er Titel, Art, Bereich, Notiz, Quelle, Reihe, Status und die Zeit, die du damit verbracht hast, nie aber seinen Speicherort, und er kann das Material selbst nicht öffnen. Wenn du einem Material eine Datei anhängst, kann der Coach sie durchsuchen und die Teile lesen, die eine Frage braucht.
- Nimm den Hinweis des Coachs einmal pro KI-Verbindung an: Die erste Frage, die du mit einer KI-Verbindung sendest, öffnet den Hinweis; ein Klick auf {{label:PersonalCoach.Notice.Accept}} sendet die Frage (vorher wird nichts gesendet). Der Hinweis nennt alles, was an den Anbieter dieser Verbindung gesendet wird; dieselbe Liste steht am Ende dieser Seite. Du kannst den Hinweis auch vorab mit {{label:PersonalCoach.ShowNotice}} auf der Einführungskarte unter [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) öffnen, oder wenn ein Importdialog oder eine gestartete Aktion ihn für eine Verbindung anbietet, die ihn noch nicht angenommen hat. Um den Coach für eine Verbindung zu beenden, entferne die Verbindung unter [[settings-category:coach]] ({{label:Settings.AI}}). Ändert ein neuer Hinweistext, was gesendet wird, fragt der Coach vor deiner nächsten Frage noch einmal nach; die Einführungskarte und das Coach-Feld sagen das.
- Klicke auf {{label:Navigation.AskCoach}} in der Kopfzeile, um die Seitenleiste mit dem Coach neben jeder Nicht-Analyse-Seite zu öffnen, oder öffne [[page:coach]] ({{label:SideBar.Coach}}). Auf einem Analysebrett öffnet {{label:Navigation.AskCoach}} den Bereich {{label:Board.Tabs.Coach}} des Bretts. Dort ist es derselbe Coach mit derselben Unterhaltung: Er sieht auch die Partie, prüft Zugfolgen mit der Engine, und du kannst seine Zugfolgen als Varianten einfügen. Um Zugfolgen zu prüfen, braucht er eine Engine. Nennt der Coach einen Zug der Partie, stellt ein Klick darauf das Brett auf diesen Zug. Mit {{label:Board.SecondWindow.Move}} oben in der Seitenleiste wechselt der Coach in ein zweites Fenster und bleibt dort, während du Bretter und Seiten wechselst. Fragen und Antworten kannst du markieren und kopieren. Die Unterhaltung gehört zum Fenster, nicht zur Partie. Studio speichert sie auf diesem Computer, daher ist sie nach einem Neustart wieder offen. {{label:Coach.Conversations}} neben {{label:Coach.NewConversation}} listet deine früheren Gespräche nach Tagen zum Öffnen, Umbenennen oder Löschen, eine längere Liste mit Suche; ein früheres Gespräch, das du öffnest, liest die Partie, die gerade offen ist.
- Wenn du die Seitenleiste zum ersten Mal öffnest und der Coach noch keine Notizen über dich hat, bietet eine Karte an, dass der Coach dich kennenlernt: {{label:PersonalCoach.Setup.Start}} beginnt ein paar kurze Fragen zu deinem Ziel, deiner Zeit und deinem Training, von denen du jede überspringen kannst, und danach kann der Coach dir einen Trainingsplan vorschlagen. {{label:PersonalCoach.Setup.NotNow}} legt die Karte weg, und {{label:PersonalCoach.Setup.Button}} startet die Fragen später.
- In [[page:coach]] → {{label:Coach.Section.MyGames}} fragt {{label:Coach.Insights.AskCoach}} den Coach, was sich in den Partien wiederholt, die der Bereich mit seinem Zeitraum und seinen Filtern zeigt; der Coach liest dann eine Zeile pro Partie, bis zu 100. Beim neuesten Wochen- und beim neuesten Monatsrückblick in [[page:coach-training]] bespricht {{label:Coach.Training.Review.Discuss}} diesen Rückblick. Beides erscheint, solange eine KI-Verbindung besteht.
- Frag den Coach nach Partien, die du gespielt hast, etwa nach deinen letzten Partien, einer Partie gegen jemanden oder einer Partie in einer Eröffnung oder aus einer bestimmten Zeit: Er sucht sie unter deinen überprüften Partien heraus und liest die, die die Frage braucht, mit deinen Kommentaren, der Auswertung und deiner Partienotiz. Während er arbeitet, zeigt er an, wenn er deine Partien durchsieht und welche Partie er liest. Finden kann er nur überprüfte Partien: Partien, die lang genug, nicht zu lang und im Zeitraum der Überprüfung sind. Nennt der Coach in einer Antwort eine deiner Partien, öffnet ein Knopf daneben die Partie mit ihrer Auswertung.
- Wenn eine deiner Partien noch nicht analysiert ist, sagt dir der Coach, warum, und du kannst ihn bitten, sie analysieren zu lassen: bis zu 20 Partien auf einmal, auch Partien, die älter als 12 Monate sind, und auch bei ausgeschalteter automatischer Analyse. Deine Engine analysiert sie im Hintergrund auf diesem Computer, vor allen anderen Partien. Frag den Coach später noch einmal, um das Ergebnis durchzugehen. Das geht nur mit Partien, die du selbst gespielt hast.
- Sein Gedächtnis über dich führt der Coach in [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): dein Profil und {{label:Coach.Profile.CoachNotesTitle}}, die er von sich aus aktuell hält und bei jeder Frage liest. Dort steht auch dein Schach-Hintergrund; den liest der Coach, wenn eine Frage ihn braucht. Wenn du ihn darum bittest oder ihr darüber gesprochen habt, ändert der Coach auch deine eigenen Einträge im Notizbuch, markiert mit „{{label:Coach.Notebook.Badge.ChangedByCoach}}“, und aus Text, den du ihm schickst, legt er Trainingsmaterial an. Klicke unter einer Antwort oder unter {{label:Coach.Profile.CoachNotesTitle}} auf {{label:Coach.Notebook.Changes.Action.Undo}}, um eine Änderung rückgängig zu machen. Partienotizen schreibt er auch selbst, solange {{label:Coach.WriteAccess.GameNotes}} unter {{label:Coach.WriteAccess.Title}} in [[page:coach]] → {{label:Coach.Section.MyGames}} eingeschaltet ist: Eine Notiz, die du geschrieben hast, ergänzt er, und deinen eigenen Text ersetzt er nur mit deiner Zustimmung. Hat eine Antwort mehrere Änderungen gemacht, nimmt {{label:Coach.Notebook.Changes.Action.UndoAll}} sie zusammen zurück.
- Was du von Hand tun kannst, tut der Coach, wenn du ihn darum bittest, und deine Bitte genügt: Prinzipien im Fokus, archivierte Einträge, Fehlerarten, das Löschen von Notizbucheinträgen, das Öffnen einer Partie, einer Seite oder eines Trainers, das Starten einer Übungssitzung sowie das Ändern der Einstellungen von Studio, die die Liste am Ende dieser Seite nennt. Was er sonst schreibt, begrenzen drei Schalter unter {{label:Coach.WriteAccess.Title}}; zu Beginn sind alle eingeschaltet. Solange {{label:Coach.WriteAccess.GameComments}} eingeschaltet ist, schreibt der Coach auf deine Bitte Kommentare, Varianten und Zugsymbole in deine gespeicherten Partien und Repertoires, ändert die Daten deiner Partien und fügt Partien, Varianten, Kapitel und Repertoire-Dateien hinzu. Partienotizen löscht er nur, solange {{label:Coach.WriteAccess.GameNotes}} eingeschaltet ist, und Trainingsmaterialien ändert oder löscht er nur, solange {{label:Coach.WriteAccess.Training}} eingeschaltet ist. Seine Änderungen kannst du rückgängig machen, außer einer neuen Repertoire-Datei, Einstellungen und welche Partien als deine zählen; das stellst du selbst zurück. Er löscht nie Dateien oder Datenbanken, ändert nie die gespielten Züge, gibt kein Geld aus und ändert nicht seine eigenen Verbindungen und Schalter. Außer an den Anbieter deiner KI-Verbindung sendet er nur in einem Fall Daten aus Studio hinaus: Wenn du ihn bittest, dein Repertoire zu prüfen, sendet Studio Stellungen daraus an ChessDB, und bevor du einen Hinweis annimmst, wird nichts gesendet. Er liest deine Übungssitzungen aus dem Repertoire-Training, dem ChessRiddle Training, den Offline-Aufgaben, dem Endspieltrainer und dem Koordinatentrainer. Sagst du ihm, dass Partien unter einem anderen Namen oder in einer anderen Datenbank deine sind, fügt er den Namen hinzu oder schaltet die Quelle unter {{label:Coach.YourGames.Title}} in [[page:coach]] ein; zurückstellen kannst du das dort selbst. Frag ihn, was deine ChessBase-Eröffnungsbücher in einer Stellung angeben: Er liest die Bücher, die du dem Eröffnungsexplorer hinzugefügt hast ({{label:Board.Database.OpeningBooks}}), und keine anderen.
- Solange der Schreibzugriff für {{label:Coach.WriteAccess.Training}} unter {{label:Coach.WriteAccess.Title}} eingeschaltet ist, wie zu Beginn, speichert der Coach Trainingspläne selbst. Ist er ausgeschaltet, schlägt er sie nur vor, sodass du sie mit {{label:PersonalCoach.Proposal.Review}} in [[page:coach-training]] ({{label:Coach.Section.Training}}) öffnest und selbst speicherst.
- Klicke unter einer Antwort auf den Lautsprecher ({{label:CoachVoice.Read}}), um sie zu hören. Beim ersten Mal bietet Studio das Sprachprogramm und eine Stimme für die Sprache der Antwort zum Herunterladen an; noch nicht jede Sprache hat eine Stimme. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) legt fest, wann der Coach von selbst vorliest, und [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}), wie schnell. Die Stimme läuft auf diesem Computer.
- Klicke neben dem Fragefeld auf das Mikrofon ({{label:CoachVoice.Input.Start}}), um deine Frage zu sprechen, und klicke noch einmal darauf oder drücke Enter, um aufzuhören. Eine Aufnahme dauert höchstens 2 Minuten. Studio schreibt auf diesem Computer auf, was du gesagt hast, und setzt es in das Feld, wo du es ändern kannst; Studio sendet es erst, wenn du es abschickst. Studio bewahrt die Aufnahme nicht auf.

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
