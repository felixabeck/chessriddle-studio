---
id: coach-notebook
title: Coach: dein Notizbuch
summary: Eigene Schachprinzipien, Stellungslektionen, Lernnotizen und Partienotizen mit Fehlerzählung direkt in Studio führen, mit täglichen Sicherungen und Markdown-Export.
source: 5194e2f19faa667c
---

Öffne [[page:coach]] ({{label:SideBar.Coach}}) und wechsle zu [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}), um eigene Schachprinzipien, Stellungslektionen, Lernnotizen und Partienotizen an einem Ort zu sammeln. Das Notizbuch startet leer, bleibt auf diesem Computer und funktioniert ohne KI-Verbindung.

Das Notizbuch hat vier Tabs mit Zählern:
- {{label:Coach.Notebook.Tab.Principles}}: Regeln und Gewohnheiten, nach denen du spielen möchtest. Setze mit dem Zielscheiben-Knopf bis zu fünf Prinzipien in den Fokus: Ein Prinzip im Fokus zeigt auf seiner Karte eine gefüllte Zielscheibe und {{label:Coach.Notebook.Badge.InFocus}}, und die Karte bleibt an ihrem Platz. Beim Laden der Liste stehen Prinzipien im Fokus oben. Studio empfiehlt etwa drei; beim Archivieren verlässt ein Prinzip den Fokus. Ein Prinzip zeigt über die zehn neuesten bewertenden Partienotizen hinweg, in wie vielen von M bewerteten Partien es eingehalten wurde („in N von M bewerteten Partien eingehalten“).
- {{label:Coach.Notebook.Tab.Lessons}}: Schlüsselsituationen mit optionaler Zugfolge und Notizen. Klicke auf einer Lektionskarte auf {{label:Coach.Notebook.Action.OpenInAnalysis}}, um die Stellung samt Zugfolge in einem neuen Analyse-Tab zu öffnen.
- {{label:Coach.Notebook.Tab.Notes}}: freie Lernnotizen, Rückblicke und Erinnerungen.
- {{label:Coach.Notebook.Tab.GameNotes}}: Fazit, Erkenntnisse zu einzelnen Zügen, Prinzipienbewertungen und eine Fehlerzählung über deine Partien.

Klicke auf {{label:Coach.Notebook.Action.New}}, um ein Prinzip, eine Lektion oder eine Notiz anzulegen, oder auf {{label:Coach.Notebook.Action.Edit}} auf einer Karte, um sie zu ändern:
- Vergib optional eine Gruppe, um Karten unter Gruppenüberschriften zu ordnen; Einträge ohne Gruppe stehen zuerst. Vorhandene Gruppen werden als Vorschläge angeboten.
- Schreibe Notizen als einfachen Text mit leichter Formatierung: Absätze, `-`- und `1.`-Listen, `**fett**`, `*kursiv*` sowie Inline-Code in Backticks.
- Nutze das Suchfeld, um nach Titel, Notizen, Gruppe oder Quelle zu filtern.
- Mit {{label:Coach.Notebook.Action.Archive}} blendest du ältere Einträge aus; schalte {{label:Coach.Notebook.ShowArchived}} ein, um sie wiederzusehen, und hole sie mit {{label:Coach.Notebook.Action.Restore}} zurück. {{label:Coach.Notebook.Action.Delete}} fragt einmal nach und löscht endgültig.

Um eine Stellung direkt vom Analysebrett zu speichern, öffne {{label:Board.Action.More}} in der oberen Leiste und wähle {{label:Board.Action.SavePositionToNotebook}}. Studio übernimmt die gewählte Stellung, die Brettausrichtung, bis zu zehn folgende Züge und eine Quelle aus den Partiedaten, ohne die Partie zu verändern.

Mit einer KI-Verbindung kann eine Lektion ihre Stellung aus einem Bild übernehmen, etwa aus einem Screenshot aus einem Buch oder einem Onlinekurs:
- Klicke im Lektionsdialog auf {{label:Coach.Notebook.Picture.Paste}} (oder drücke Strg/Cmd+V außerhalb eines Textfelds) oder auf {{label:Coach.Notebook.Picture.Choose}}, um eine JPEG-, PNG- oder WebP-Datei auszuwählen. Das Bild erscheint im Dialog, und sobald eine Stellung gelesen ist, erscheint das kleine Brett daneben.
- Klicke auf den Knopf mit dem Namen deiner Verbindung, um die Stellung zu lesen. Bevor das erste Bild an eine Verbindung geht, fragt Studio einmal nach ({{label:Coach.Notebook.Picture.Notice.Title}}).
- Die Stellung erscheint in {{label:Coach.Notebook.Dialog.PositionLabel}}, und {{label:Common.Undo}} holt zurück, was vorher im Feld stand. Korrigiere eine falsch gelesene Figur in diesem Feld; {{label:Coach.Notebook.Dialog.SideToMove}}, das jede Lektion hat, legt fest, wer am Zug ist.
- Studio speichert das Bild nie: Es ist weg, wenn du es entfernst, eine andere Art wählst oder den Dialog schließt.

Mit einer KI-Verbindung holst du Notizen, die du anderswo führst, etwa ein Trainingsdokument, ins Notizbuch:
- Öffne das Menü {{label:Coach.Notebook.Menu.Label}} und wähle {{label:Coach.Notebook.Menu.Import}}. Wähle ein Word-Dokument (.docx), eine Textdatei (.txt) oder eine Markdown-Datei (.md), oder füge Text ein. PDF-Dateien lassen sich nicht importieren; ein Bild in einem Dokument wird zum Wort `[picture]`, das Bild selbst wird nicht gesendet.
- Der Dialog zeigt die Größe des Textes und in wie vielen Teilen er gelesen wird. Nichts wird gesendet, bevor du auf den Knopf klickst, der deine Verbindung nennt; dann geht der Text Teil für Teil an diesen Anbieter. Der persönliche Coach muss für diese Verbindung eingeschaltet sein.
- Das Modell ordnet deine Notizen in deinen eigenen Worten in Prinzipien, Lektionen und Notizen und schlägt einen Trainingsplan vor, wenn die Notizen beschreiben, wie du trainierst. Eigene Ratschläge fügt es nicht hinzu. Eine importierte Lektion beginnt ohne Stellung.
- Danach markiert Studio Vorschläge, die schon in deinem Notizbuch stehen, und die späteren Kopien eines Vorschlags, der im Text doppelt vorkommt; diese sind zu Beginn ausgeschaltet, die erste Kopie bleibt eingeschaltet, sofern sie nicht schon im Notizbuch steht. Das Modell markiert außerdem Vorschläge, die dasselbe sagen oder einander widersprechen, mit seiner Begründung. Klicke auf {{label:Coach.Import.SkipCompare}}, um ohne die Markierungen des Modells zum Durchsehen zu gelangen.
- Schalte beim Durchsehen jeden Vorschlag ein oder aus, und klicke auf {{label:Coach.Import.Review.Edit}}, um Titel, Notizen, Gruppe oder Art zu ändern. Prüfe einen vorgeschlagenen Plan mit {{label:PersonalCoach.Proposal.Review}}, und sieh unter {{label:Coach.Import.Review.NotImported}}, was weggelassen wurde.
- {{label:Coach.Import.Save.Button}} speichert alle eingeschalteten Vorschläge auf einmal als deine eigenen Einträge, mit einer Quelle, die den Import, die Datei (oder eingefügten Text) und das Datum nennt. Vorher wird nichts gespeichert, und beim Schließen fragt Studio einmal nach.

Schreibe eine Partienotiz vom Analysebrett aus, ohne die Partie zu verändern:
- Öffne {{label:Board.Action.More}} und wähle {{label:Board.Action.GameNote}}, um die Notiz für die geöffnete Partie zu schreiben oder zu bearbeiten.
- Klicke im Bereich {{label:Board.Analysis.Report}} bei einem Schlüsselmoment auf {{label:Board.Analysis.Report.Note}}, um eine vorausgefüllte Erkenntnis zu diesem Zug hinzuzufügen.
- Klicke mit der rechten Maustaste auf einen Hauptzug und wähle {{label:Coach.Notebook.GameNote.AddTakeaway}}, um eine Erkenntnis zu diesem Zug einzutragen. Züge in Nebenvarianten haben diesen Eintrag nicht.
- Schreibe ein {{label:Coach.Notebook.GameNote.ConclusionLabel}}, füge {{label:Coach.Notebook.GameNote.TakeawaysLabel}} für Hauptzüge oder die ganze Partie samt Fehlerart hinzu und bewerte deine Prinzipien im Fokus von Hand als {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}} oder {{label:Coach.Notebook.GameNote.NotRated}}.
- Studio beginnt mit vier Standard-Fehlerarten in deiner Oberflächensprache: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} und {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Über {{label:Coach.Notebook.GameNote.ManageCategories}} im Notizdialog oder neben der Zählung fügst du Kategorien hinzu, benennst sie um, ordnest sie neu oder entfernst sie; Umbenennen erhält alle Zahlen, Entfernen behält den Text der Erkenntnis und löscht nur ihre Kategorie.
- Eine Partienotiz gehört zu den Zügen der Partie, nicht zu einer Datei oder einem Datenbankplatz. Zwei Partien mit denselben Zügen teilen sich eine Notiz. Änderst du die Züge einer Partie später, beginnt die geänderte Partie ohne Notiz und die alte Notiz bleibt unter {{label:Coach.Notebook.Tab.GameNotes}} erhalten.

Mit einer KI-Verbindung werden Partien, die du selbst kommentiert hast, zu Partienotizen, ohne dass du sie noch einmal schreibst:
- Klicke im Tab {{label:Coach.Notebook.Tab.GameNotes}} auf {{label:Coach.GameImport.Entry}} und wähle eine Quelle deiner Partien aus {{label:Coach.Section.MyGames}}. Der persönliche Coach muss für die Verbindung eingeschaltet sein.
- Studio sieht die neuesten 2.000 Partien dieser Quelle auf diesem Computer durch. Es liest eine Partie nur, wenn sie deine ist und mindestens 40 Zeichen deiner eigenen Kommentare enthält. Eine Partie, die schon eine Partienotiz hat, bleibt draußen; von zwei Partien mit denselben Zügen wird nur die neuere gelesen. Ist die ganze Partie zu lang zum Senden, geht ihre Hauptvariante mit jedem Kommentar darin, aber ohne die Nebenvarianten; eine Partie, deren Hauptvariante mit ihren Kommentaren zu lang ist, bleibt draußen, statt ohne sie gesendet zu werden. Der Dialog zeigt, wie viele Partien durchgesehen wurden und warum Partien draußen blieben.
- Vor dem Klick auf die Schaltfläche, die deine Verbindung nennt, wird nichts gesendet. Danach geht jede Partie mit ihren Zügen, Kopfdaten und deinen Kommentaren an diesen Anbieter, eine Partie nach der anderen, höchstens 200 Partien in einem Durchgang. Klicke auf {{label:Coach.GameImport.Stop}}, um aufzuhören; die bis dahin gelesenen Partien bleiben in der Durchsicht.
- Das Modell verwendet nur, was du in deinen Kommentaren geschrieben hast. Es schreibt ein Fazit und Erkenntnisse in deinen eigenen Worten und fügt keine eigene Bewertung und keinen Rat hinzu. Eine Erkenntnis bekommt nur dann eine deiner Fehlerarten, wenn dein Kommentar sie eindeutig nennt. Alte Partien bekommen keine Prinzipien-Bewertungen.
- Schalte in {{label:Coach.GameImport.Review.Title}} jede vorgeschlagene Notiz ein oder aus und bearbeite ihr Fazit und ihre Erkenntnisse. Die Listen darunter zeigen, welche Partien nichts zu notieren enthielten und welche nicht gelesen werden konnten.
- Die Speichern-Schaltfläche speichert alle eingeschalteten Notizen auf einmal. Vorher wird nichts gespeichert, eine bestehende Partienotiz wird nie überschrieben, und das Schließen der Durchsicht fragt einmal nach. Der nächste Durchgang macht mit den Partien weiter, die noch keine Partienotiz haben.

Nutze den Tab {{label:Coach.Notebook.Tab.GameNotes}}, um Notizen durchzusehen und Muster zu erkennen:
- Suche nach Spielernamen, Fazit und Erkenntnistexten, bearbeite oder lösche Notizen oder zeige die Stellung einer Erkenntnis auf einem kleinen Brett.
- Klicke auf {{label:Common.OpenGame}}, um eine Kopie der gespeicherten Züge in einem neuen Analyse-Tab zu öffnen (nicht deine eigene kommentierte Partie). Klicke bei einer Erkenntnis auf {{label:Coach.Notebook.Action.OpenInAnalysis}}, um diese Kopie direkt an ihrem Zug zu öffnen.
- {{label:Coach.Notebook.Tally.Title}} zählt Erkenntnisse je Kategorie über {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}} oder {{label:Coach.Notebook.Tally.WindowAll}} Partienotizen hinweg und zeichnet Balken neben den Zahlen.

Öffne das Menü {{label:Coach.Notebook.Menu.Label}} zum Exportieren oder Prüfen der Sicherungen:
- Wähle {{label:Coach.Notebook.Menu.Export}}, um eine Markdown-Datei mit allen aktiven Einträgen, einem Anhang der archivierten Einträge und deinen Partienotizen zu speichern.
- Studio legt vor der ersten Änderung eines Tages automatisch eine tägliche Sicherung an und behält die sieben neuesten Sicherungen. Vor der Umstellung des Notizbuchformats für Partienotizen legt Studio zusätzlich eine eigene Sicherung (`notebook-before-v2.db3`) im Sicherungsordner ab. Das Menü zeigt das Datum der letzten Sicherung.
- Ist die Notizbuchdatei beschädigt, lässt Studio sie unverändert und bietet zwei Wiederherstellungsaktionen: die neueste gültige Sicherung wiederherstellen oder {{label:Coach.Notebook.Recovery.StartEmpty}} wählen. Beide Aktionen bewahren die beschädigte Datei als eigene Kopie auf.
