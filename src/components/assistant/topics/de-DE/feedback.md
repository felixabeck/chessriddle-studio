---
id: feedback
title: Feedback, Protokolle, gespeicherte Daten löschen und Updates
summary: Feedback senden, Anwendungsprotokolle öffnen, App neu laden oder gespeicherte Daten löschen, App-Version prüfen und Updates installieren.
source: d54fc43e08ba6e57
---

Nutze [[feedback]] ({{label:Menu.Help.SendFeedback}}), um Fehler zu melden, Funktionen vorzuschlagen, Lob auszusprechen oder sonstiges Feedback direkt an den Entwickler zu senden.

Du kannst das Feedback-Formular jederzeit über die Schaltfläche {{label:Navigation.Feedback}} in der Navigationsleiste oder über {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}} öffnen.

Im Feedback-Formular kannst du eine Kategorie wählen ({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}} oder {{label:Feedback.Type.Other}}), eine Nachricht schreiben (10 bis 5.000 Zeichen), optional eine E-Mail-Adresse für eine Antwort angeben und optional ein Bildschirmfoto ({{label:Feedback.TakeScreenshot}}) oder ein Bild ({{label:Feedback.ChooseImage}}) anhängen. Deine App-Version und dein Betriebssystem werden mit der Nachricht gesendet.

Wenn in Studio etwas nicht klappt oder fehlt, kann der Coach eine Nachricht an Felix vorbereiten, der Studio entwickelt. Sie steht auf einer Karte unter der Antwort: Sende sie mit {{label:PersonalCoach.Feedback.Send}}, ändere sie mit {{label:PersonalCoach.Feedback.Edit}} im Feedback-Formular oder lehne sie mit {{label:PersonalCoach.Feedback.Decline}} ab. Du kannst die ganze Nachricht auf der Karte lesen, und ohne deinen Klick wird nichts gesendet.

Werkzeuge zur Fehlerbehebung findest du unter [[settings-category:advanced]] ({{label:Settings.Advanced}}):
- **Protokolle**: Öffne [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}), um den Ordner mit den Anwendungsprotokollen zu öffnen.
- **Neu laden**: Öffne [[setting:reload]] ({{label:Menu.View.Reload}}), um das Anwendungsfenster neu zu laden.
- **Gespeicherte Daten löschen**: Öffne [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}}), um nach einer Bestätigung deine Einstellungen, die Listen der Konten und Engines, Brett-Layouts, Gegnervorbereitungen und offene Tabs zu löschen. Partien mit ungespeicherten Änderungen gehen verloren; die Rückfrage nennt ihre Anzahl. PGN-Dateien, Datenbanken und Trainingsfortschritt bleiben erhalten.

**App-Version und Updates**:
- Prüfe die installierte Version, die Tauri-Version und das Betriebssystem über {{label:Menu.Help}} -> {{label:Menu.Help.About}} im Anwendungsmenü. Die installierte Version steht auch ganz unten unter [[page:settings]].
- Studio sucht nach dem Start automatisch nach Updates. Sobald ein Update verfügbar ist, fragt ein Bestätigungsdialog, ob es heruntergeladen werden soll. Danach zeigt ein Hinweis den Fortschritt und, sobald das Update bereit ist, die Schaltfläche {{label:Updater.RestartNow}}. Studio startet nie von selbst neu. Wenn ein Tab ungespeicherte Änderungen haben könnte, startet die Schaltfläche Studio nicht neu: Speichere deine Änderungen und klicke sie dann erneut an. Ohne die Schaltfläche startet unter Linux und macOS die neue Version, wenn du Studio das nächste Mal öffnest. Unter Windows ist sie dann noch nicht installiert, und Studio bietet sie wieder an.
