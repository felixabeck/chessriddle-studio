---
id: coach-training
title: Coach: dein Training
summary: Führe deinen eigenen Trainingsplan, Lernmaterialien, Einheitsnotizen in Minuten sowie Wochen- und Monatsrückblicke in Studio – lokal und nach deinen Regeln.
source: 09e000469197f4d2
---

Öffne [[page:coach]] ({{label:SideBar.Coach}}) und wechsle zu [[page:coach-training]] ({{label:Coach.Section.Training}}), um Trainingsplan, Materialien, Einheitsnotizen und Rückblicke an einem Ort zu führen. Alles hier funktioniert ohne KI-Verbindung, nichts ist Pflicht und nichts verlässt diesen Computer, außer du planst mit dem Coach.

Solange noch kein Plan existiert, fragt {{label:Coach.Section.Training}}, wie du deinen Plan aufsetzen möchtest:
- {{label:Coach.Training.Setup.PlanWithCoach}}: erscheint, solange der persönliche Coach eingeschaltet ist. Öffnet den Coach in der Seitenleiste und bittet ihn im laufenden Gespräch, mit dir einen Trainingsplan zu erstellen. Einen Plan, den der Coach vorschlägt, speichert Studio erst, wenn du ihn im Planeditor speicherst.
- {{label:Coach.Training.Setup.StartFromTemplate}}: Gib ein, wie viele Stunden pro Woche (1 bis 40) du trainieren möchtest, und wähle {{label:Coach.Training.Setup.UseTemplate}}. Die einfache Vorlage teilt die Stunden im Verhältnis 3:3:2:2 auf vier Bereiche auf (eigene Partien spielen und analysieren, Taktik und Berechnung, Eröffnungen sowie Endspiele und Strategie), samt drei wöchentlichen und drei monatlichen Fragen. Sie weiß nichts über dich; ändere vor dem Speichern, was du willst.
- {{label:Coach.Training.Setup.HavePlan}}: Öffnet den leeren Planeditor, damit du deine eigene Struktur von Grund auf eingeben kannst.
- {{label:Coach.Training.Setup.NotNow}}: Überspringt die Einrichtung vorerst und merkt sich deine Wahl; zur selben Frage kommst du jederzeit mit {{label:Coach.Training.Plan.StartPlan}} unter {{label:Coach.Training.Tab.Plan}} zurück.

Ohne persönlichen Coach führt eine Zeile unter den Antworten zu {{label:Coach.Training.Setup.OpenAiSettings}}, wo du einen Coach verbindest.

Der Bereich bietet vier Ansichten sowie {{label:Coach.Training.Action.LogSession}} oben im Kopf:
- {{label:Coach.Training.Tab.Week}}: Zeigt die laufende Woche (ab dem im Plan festgelegten Wochenbeginn, standardmäßig Montag), Pfeile für frühere und spätere Wochen, Balken für eingetragene Minuten neben jedem optionalen Wochenziel, Minuten ohne Bereich, Summe und Anzahl der Einheiten sowie die Einheitsnotizen der Woche, neueste zuerst. Wertungen, Ergebnisse oder Serien werden nicht gezeigt.
- {{label:Coach.Training.Tab.Plan}}: Zeigt dein Ziel, eine freie Notiz (für deine eigenen Regeln wie Ruhetage – Studio führt keinen Wochenplan nach Wochentagen), den Wochenbeginn, deine Trainingsbereiche mit optionalen Wochenzielen sowie deine Wochen- und Monatsfragen. Mit {{label:Coach.Notebook.Action.Edit}} änderst du alles; das Umbenennen eines Bereichs behält seine Einheiten, das Entfernen löst nur die Zuordnung.
- {{label:Coach.Training.Tab.Materials}}: Listet Bücher, Kurse, Aufgabensammlungen oder andere Hilfsmittel mit optionaler Art, Bereich, Ort und Notiz. Webadressen öffnen sich per Klick im Browser, Regalhinweise oder andere Orte bleiben einfacher Text. Mit {{label:Coach.Training.Materials.Finish}} markierst du ein Material als abgeschlossen, mit {{label:Coach.Training.Materials.ShowFinished}} blendest du abgeschlossene ein und mit {{label:Coach.Training.Materials.Reopen}} öffnest du sie wieder.
- {{label:Coach.Training.Tab.Reviews}}: Zeigt angebotene Rückblicke und deine gespeicherten Wochen- und Monatsrückblicke, neueste zuerst.

Klicke von überall in {{label:Coach.Section.Training}} auf {{label:Coach.Training.Action.LogSession}}, um eine Einheit von Hand in Minuten festzuhalten – ob in Studio, mit einem Buch oder am Brett. Wähle Datum (standardmäßig heute), Minuten, optional einen Bereich, optional ein laufendes Material sowie eine Notiz; Einträge lassen sich später bearbeiten oder löschen.

Wochen- und Monatsrückblicke werden angeboten, niemals erzwungen:
- Beim Öffnen von [[page:coach]] prüft Studio, ob die zuletzt beendete Woche oder der zuletzt beendete Kalendermonat noch weder beantwortet noch übersprungen wurde und entweder ein Plan vorliegt oder eine Einheit in diesem Zeitraum eingetragen ist. Es wird immer nur der letzte abgeschlossene Zeitraum angeboten, kein Rückstau, und außerhalb von [[page:coach]] erscheint nichts.
- Wähle {{label:Coach.Training.Review.Skip}}, um ein Angebot ohne Eintrag zu schließen, oder starte den Rückblick, um neben deinen Fragen drei Faktenblöcke zu sehen: {{label:Coach.Training.Review.Facts.Training}} (eingetragene Minuten gegen Ziele), {{label:Coach.Training.Review.Facts.OwnGames}} (Anzahl überprüfter Partien und Fehler nach Art aus dem lokalen Prüfcache) und {{label:Coach.Training.Review.Facts.GameNotes}} (Anzahl der Notizen, Erkenntnisse nach Kategorie sowie eingehaltene und gebrochene Prinzipien).
- Monatsrückblicke enthalten zusätzlich {{label:Coach.Training.Review.RatingsTitle}}, wo du beliebige Wertungszeilen von Hand einträgst (etwa Schnellschach oder DWZ/Elo), zusammen mit den Bezeichnungen und bis zu sechs früheren Werten aus vorigen Monatsrückblicken. Zeilen ohne Zahl werden beim Speichern ausgelassen.
- Rückblicke bewahren die angezeigten Fakten unverändert auf; beim späteren Bearbeiten änderst du nur Antworten und Wertungen, und {{label:Common.Delete}} fragt vor dem Löschen einmal nach.

Training nutzt dieselbe lokale Datenbank wie [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}). Öffne im Notizbuch {{label:Coach.Notebook.Menu.Label}}, um {{label:Coach.Notebook.Menu.Export}} auszuführen – der Export umfasst auch Plan, Materialien, Einheitsnotizen nach Monaten und Rückblicke – sowie für die gemeinsamen täglichen Sicherungen und Wiederherstellungsaktionen.
