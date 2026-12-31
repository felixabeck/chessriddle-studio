---
id: feedback
title: Feedback, logs, clearing saved data, and updates
summary: Send feedback, open application logs, reload or clear saved data, check app version info, and install updates.
---

Use [[feedback]] ({{label:Menu.Help.SendFeedback}}) to report a bug, suggest a feature, send praise, or share other feedback directly with the developer.

You can open the feedback form at any time from the {{label:Navigation.Feedback}} button in the navigation row or from {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}}.

In the feedback form you can choose a type ({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}}, or {{label:Feedback.Type.Other}}), write a message (10 to 5,000 characters), optionally enter an email address for a reply, and optionally attach a screenshot ({{label:Feedback.TakeScreenshot}}) or image ({{label:Feedback.ChooseImage}}). Your app version and operating system are included with the message.

When something in Studio falls short, the Coach can prepare a message to Felix, who makes Studio. It stands on a card below the answer: send it with {{label:PersonalCoach.Feedback.Send}}, change it in the feedback form with {{label:PersonalCoach.Feedback.Edit}}, or decline it with {{label:PersonalCoach.Feedback.Decline}}. You can read the whole message on the card, and nothing is sent without your click.

Troubleshooting tools live in [[settings-category:advanced]] ({{label:Settings.Advanced}}):
- **Logs**: open [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}) to open the folder containing the application log files.
- **Reload**: open [[setting:reload]] ({{label:Menu.View.Reload}}) to reload the application window.
- **Clear saved data**: open [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}}) to delete your settings, the lists of accounts and engines, board layouts, opponent preparations and open tabs after confirmation. Games with unsaved changes are lost; the question says how many there are. PGN files, databases and practice progress are kept.

**App version and updates**:
- Check the installed version, Tauri version, and operating system via {{label:Menu.Help}} -> {{label:Menu.Help.About}} in the application menu. The installed version is also shown at the bottom of [[page:settings]].
- Studio checks for updates automatically after startup. When an update is available, a confirmation dialog asks whether to download it. A notice then shows the progress and, once the update is ready, the {{label:Updater.RestartNow}} button. Studio never restarts by itself. If a tab may have unsaved changes, the button does not restart Studio: save your changes, then press it again. Without the button, the new version starts the next time you open Studio on Linux and macOS. On Windows it is not installed yet, and Studio offers it again then.
