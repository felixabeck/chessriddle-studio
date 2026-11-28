---
id: coach-notebook
title: Coach: dein Notizbuch
summary: Eigene Schachprinzipien, Stellungslektionen und Lernnotizen direkt in Studio führen, mit täglichen Sicherungen und Markdown-Export.
source: 6a6c0ad25072eb30
---

Öffne [[page:coach]] ({{label:SideBar.Coach}}) und wechsle zu [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}), um eigene Schachprinzipien, Stellungslektionen und Lernnotizen an einem Ort zu sammeln. Das Notizbuch startet leer, bleibt auf diesem Computer und funktioniert ohne KI-Verbindung.

Das Notizbuch hat drei Tabs mit Zählern:
- {{label:Coach.Notebook.Tab.Principles}}: Regeln und Gewohnheiten, nach denen du spielen möchtest. Setze bis zu fünf Prinzipien in den Fokus, damit sie unter {{label:Coach.Notebook.Focus.Heading}} ganz oben stehen. Studio empfiehlt etwa drei; beim Archivieren verlässt ein Prinzip den Fokus.
- {{label:Coach.Notebook.Tab.Lessons}}: Schlüsselsituationen mit optionaler Zugfolge und Notizen. Klicke auf einer Lektionskarte auf {{label:Coach.Notebook.Action.OpenInAnalysis}}, um die Stellung samt Zugfolge in einem neuen Analyse-Tab zu öffnen.
- {{label:Coach.Notebook.Tab.Notes}}: freie Lernnotizen, Rückblicke und Erinnerungen.

Klicke auf {{label:Coach.Notebook.Action.New}}, um einen Eintrag anzulegen, oder auf {{label:Coach.Notebook.Action.Edit}} auf einer Karte, um ihn zu ändern:
- Vergib optional eine Gruppe, um Karten unter Gruppenüberschriften zu ordnen; Einträge ohne Gruppe stehen zuerst. Vorhandene Gruppen werden als Vorschläge angeboten.
- Schreibe Notizen als einfachen Text mit leichter Formatierung: Absätze, `-`- und `1.`-Listen, `**fett**`, `*kursiv*` sowie Inline-Code in Backticks.
- Nutze das Suchfeld, um nach Titel, Notizen, Gruppe oder Quelle zu filtern.
- Mit {{label:Coach.Notebook.Action.Archive}} blendest du ältere Einträge aus; schalte {{label:Coach.Notebook.ShowArchived}} ein, um sie wiederzusehen, und hole sie mit {{label:Coach.Notebook.Action.Restore}} zurück. {{label:Coach.Notebook.Action.Delete}} fragt einmal nach und löscht endgültig.

Um eine Stellung direkt vom Analysebrett zu speichern, öffne {{label:Board.Action.More}} in der oberen Leiste und wähle {{label:Board.Action.SavePositionToNotebook}}. Studio übernimmt die gewählte Stellung, die Brettausrichtung, bis zu zehn folgende Züge und eine Quelle aus den Partiedaten, ohne die Partie zu verändern.

Öffne das Menü {{label:Coach.Notebook.Menu.Label}} zum Exportieren oder Prüfen der Sicherungen:
- Wähle {{label:Coach.Notebook.Menu.Export}}, um eine Markdown-Datei mit allen aktiven Einträgen und einem Anhang der archivierten Einträge zu speichern.
- Studio legt vor der ersten Änderung eines Tages automatisch eine tägliche Sicherung an und behält die sieben neuesten Sicherungen. Das Menü zeigt das Datum der letzten Sicherung.
- Ist die Notizbuchdatei beschädigt, lässt Studio sie unverändert und bietet zwei Wiederherstellungsaktionen: die neueste gültige Sicherung wiederherstellen oder {{label:Coach.Notebook.Recovery.StartEmpty}} wählen. Beide Aktionen bewahren die beschädigte Datei als eigene Kopie auf.
