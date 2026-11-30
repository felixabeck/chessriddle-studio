---
id: ai-connections
title: Coach und KI-Verbindungen
summary: Verbinde einen KI-Anbieter oder ein lokales Modell, um den Coach auf dem Analysebrett und den Assistant zu nutzen.
source: b1f02bf70009b757
---

KI-Verbindungen versorgen sowohl den Coach (auf dem Analysebrett) als auch den Assistant. Verwalte deine Verbindungen unter [[settings-category:coach]] ({{label:Settings.AI}}).

Eine Verbindung kann in [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) auch die Stellung einer Lektion aus einem Bild lesen: Gesendet wird nur das Bild, nach einem Hinweis, der einmal pro Verbindung fragt.

Um eine Verbindung hinzuzufügen, wähle unter [[settings-category:coach]] eine dieser Optionen:
- {{label:Settings.Coach.SignIn.ChatGpt}}: Melde dich im Browser mit deinem ChatGPT-Konto an.
- {{label:Settings.Coach.SignIn.Grok}}: Melde dich mit einem Gerätecode bei Grok an (inoffiziell).
- {{label:Settings.Coach.Connections.Add}}: Gib eine OpenAI-kompatible Basisadresse und optional einen API-Schlüssel ein. Voreinstellungen gibt es für OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama und LM Studio.

Schlüssel und Anmeldedaten werden im Schlüsselbund deines Computers gespeichert. Sobald mindestens eine Verbindung gespeichert ist, erscheint der Assistant im Menü {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) und in der Navigationsleiste ({{label:Navigation.Assistant}}).

Wähle die Verbindung, das Modell und die Denktiefe unter [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Coach und Assistant antworten beide mit dieser einen Auswahl. Die Modell-Schaltfläche neben {{label:Coach.Send}} in beiden Bereichen zeigt an, welches Modell antwortet, und ändert dieselbe Auswahl; {{label:Coach.NewConversation}} sitzt daneben.

Nutze {{label:Settings.Coach.Connection.Check}} bei einer Verbindung, um sie zu prüfen und verfügbare Modelle aufzulisten, oder {{label:Settings.Coach.Connection.Remove}}, um sie zu entfernen.

So nutzt du den Coach auf dem Analysebrett:
- Öffne den Tab {{label:Board.Tabs.Coach}} (oder drücke das Tastenkürzel {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Der Coach benötigt eine lokale Schach-Engine, um seine Analysevarianten zu prüfen. Wähle unter [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), welche Engine er nutzt, oder installiere eine unter [[page:engines]] ({{label:SideBar.Engines}}).
- Stelle Fragen zur aktuellen Stellung. Vor der ersten Nachricht an eine Verbindung zeigt Studio einen Hinweis mit allen gesendeten Daten (Stellung, PGN der aktuellen Partie, Engine-Analyse, Zugstatistiken der Referenzdatenbank falls gewählt sowie passende Repertoire-Varianten).
- Zugfolgen in Antworten des Coach kannst du mit dem Mauszeiger überfahren oder anklicken, um sie auf einem Minibrett anzusehen, ohne die Partie zu verändern. Klicke neben einer Variante auf {{label:Coach.InsertLine}}, um sie als Variante einzufügen.

So nutzt du deinen persönlichen Coach:
- Dein persönlicher Coach kennt deinen Trainingsplan und deine Materialien, dein Notizbuch, dein Trainingsprotokoll samt Rückblicken sowie deine überprüften Partien und spricht mit dir über dein Training, deine Partien und deine Fortschritte. Für deine Wertung nimmt er die neueste gewertete Partie je Seite und Bedenkzeit unter den überprüften Partien, die er liest, jeweils mit dem Datum dieser Partie, sodass eine alte Wertung als alt erkennbar ist. Von jedem Trainingsmaterial kennt er Titel, Art, Bereich, Notiz, ob du es abgeschlossen hast, und die Zeit, die du damit verbracht hast, nie aber seinen Speicherort, und er kann das Material selbst nicht öffnen.
- Schalte ihn pro KI-Verbindung mit {{label:PersonalCoach.TurnOn}} auf der Einführungskarte unter [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) oder im Modus {{label:PersonalCoach.Title}} der Seitenleiste ein. Schalte ihn pro Verbindung unter [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}) wieder aus.
- Vor dem Einschalten zeigt Studio einen Hinweis mit allem, was jede Frage an den Anbieter dieser Verbindung sendet: deine Frage und das aktuelle Gespräch; die Notizen des Coach; deinen Trainingsplan; deine Prinzipien im Fokus; dein Trainingsprotokoll und deine Rückblicke mit dem Material jeder Einheit; deine Trainingsmaterialien mit ihren Notizen, ob sie abgeschlossen sind, und der mit jedem verbrachten Zeit; Notizbucheinträge und Partienotizen, die der Coach nachschlägt; eine Zusammenfassung deiner überprüften Partien mit Daten, Ergebnissen, Namen der Gegner, den Wertungen beider Spieler und ob eine Partie auf Lichess, auf Chess.com oder anderswo gespielt wurde, mit deiner neuesten Wertung je Seite und Bedenkzeit; sowie das, was die geöffnete Seite zeigt. Studio teilt dem Coach bei jeder Frage mit, was die geöffnete Seite zeigt. Fragst du an einem Analysebrett, sendet die Frage außerdem die Stellung, die Partie mit deinen Kommentaren, was deine Repertoiredateien aus dieser Stellung spielen, die Auswertung der Partie und deine Partienotiz dazu sowie, was die Engine und deine Referenzdatenbank auf diesem Computer zur Stellung sagen.
- Nach dem Einschalten öffnet {{label:Navigation.AskCoach}} in der Kopfzeile die Seitenleiste im Modus {{label:PersonalCoach.Title}} neben jeder Nicht-Analyse-Seite (ein Schalter oben wechselt zwischen {{label:PersonalCoach.Title}} und {{label:Assistant.Title}}), oder öffne [[page:coach]] ({{label:SideBar.Coach}}). Auf einem Analysebrett öffnet {{label:Navigation.AskCoach}} den Bereich {{label:Board.Tabs.Coach}} des Bretts, der zur Stellung antwortet. Dort ist es derselbe Coach mit derselben Unterhaltung: Er sieht auch die Partie, prüft Zugfolgen mit der Engine, und du kannst seine Zugfolgen als Varianten einfügen. Am Brett braucht er eine Engine. Die Unterhaltung gehört zum Fenster, nicht zur Partie, und ist nach einem Neustart weg; eine Unterhaltung, die das Feld {{label:Board.Tabs.Coach}} vorher mit einem Tab gespeichert hat, kommt zurück, wenn du den persönlichen Coach ausschaltest.
- In [[page:coach]] → {{label:Coach.Section.MyGames}} fragt {{label:Coach.Insights.AskCoach}} den Coach, was sich in den Partien wiederholt, die der Bereich mit seinem Zeitraum und seinen Filtern zeigt; der Coach liest dann eine Zeile pro Partie, bis zu 100. Beim neuesten Wochen- und beim neuesten Monatsrückblick in [[page:coach-training]] bespricht {{label:Coach.Training.Review.Discuss}} diesen Rückblick. Beides erscheint nur bei eingeschaltetem persönlichem Coach.
- Der Coach führt eigene Notizen in [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) unter {{label:Coach.Notebook.Tab.CoachNotes}}, markiert mit „{{label:Coach.Notebook.Badge.WrittenByCoach}}“. Klicke unter einer Antwort oder in {{label:Coach.Notebook.Tab.CoachNotes}} auf {{label:Coach.Notebook.Changes.Action.Undo}}, um eine Änderung rückgängig zu machen.
- Trainingspläne schlägt er nur vor, sodass du sie mit {{label:PersonalCoach.Proposal.Review}} in [[page:coach-training]] ({{label:Coach.Section.Training}}) öffnest und selbst speicherst. Dein Gespräch bleibt nach dem Schließen des Fensters nicht erhalten.
