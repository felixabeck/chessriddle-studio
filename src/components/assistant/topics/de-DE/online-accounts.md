---
id: online-accounts
title: Online-Konten und Gegnervorbereitung
summary: Lichess- und Chess.com-Konten hinzufügen, eigene Partien herunterladen und Online-Konten mit Datenbankspielern verknüpfen, um gegnerische Eröffnungen zu studieren.
source: c1c1f3821a5679bc
---

Verwalte deine Lichess- und Chess.com-Konten auf [[page:accounts]] ({{label:SideBar.Accounts}}).

So fügst du ein Konto hinzu:
1. Klicke auf [[page:accounts]] auf {{label:Home.Accounts.Add}}.
2. Gib optional einen {{label:Home.Accounts.PlayerName}} ein oder wähle ihn aus, um mehrere Konten unter einem Spielerprofil zusammenzufassen.
3. Wähle unter {{label:Home.Accounts.Website}} Lichess oder Chess.com und gib den {{label:Home.Accounts.Username}} ein.
4. Bei Lichess kannst du optional {{label:Home.Accounts.LoginWithBrowser}} aktivieren, um dich per OAuth anzumelden. Die Anmeldung schaltet schnellere Partiedownloads und die Lichess-Online-Eröffnungs-Explorer auf dem Analysebrett frei.
5. Klicke auf {{label:Common.Add}}.

Auf jeder Kontokarte unter [[page:accounts]]:
- Klicke auf {{label:Home.Accounts.UpdateStats}}, um deine Wertungszahlen und Statistiken zu aktualisieren.
- Klicke auf die Download-Schaltfläche, um deine Partien in eine lokale Datenbank herunterzuladen (weitere Downloads holen nur neue Partien seit dem letzten Abruf).
- Nach dem ersten Download holt Studio deine neuen Partien von selbst: beim Start, wenn du zu seinem Fenster zurückkehrst und jede halbe Stunde, solange es geöffnet ist.
- Unter Linux und macOS liegen deine heruntergeladenen Partien in einer PGN-Datei, die der erste Download im Ordner {{label:Library.Folders.OnlineGames}} unter [[page:library]] anlegt.
- Klicke auf {{label:Home.Accounts.RemoveAccount}}, um das Konto zu entfernen.
- Sobald Partien heruntergeladen sind, zeigt die rechte Seite von [[page:accounts]] deine persönlichen Statistiken ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} und {{label:Home.Personal.Openings}}).

So studierst du die Online-Eröffnungen eines Gegners aus einer Datenbank:
1. Öffne eine Datenbank in [[page:library]] und wechsle zum Tab {{label:Databases.Card.Players}}.
2. Wähle einen Spieler aus, um seine Spielerkarte zu öffnen.
3. Klicke neben dem Spielernamen auf {{label:Databases.Opponent.AddShort}}, um einen oder mehrere Lichess- oder Chess.com-Benutzernamen mit diesem Spieler zu verknüpfen.
4. Klicke auf {{label:Databases.Opponent.Manage}}, um nach {{label:Databases.OpeningTree.Since}} und {{label:Databases.Opponent.TimeControls}} zu filtern oder {{label:Databases.Opponent.RemoveGames}} bzw. {{label:Databases.Opponent.Unlink}} auszuführen.
5. Klicke auf {{label:Databases.Opponent.Download}} (oder {{label:Databases.Opponent.Update}}), um die Online-Partien abzurufen.
6. Klicke auf den Tabs der Spielerkarte ({{label:Home.Personal.Preparation}} oder {{label:Home.Personal.Openings}}) auf {{label:Databases.OpeningTree.Prepare}}, um ein Analysebrett mit angehefteten Gegnerpartien im Explorer zu öffnen; öffne zuerst {{label:Home.Personal.Openings}}, um den gemeinsamen Turnier- und Online-Eröffnungsbaum zu durchstöbern, nach Farbe und {{label:Databases.OpeningTree.Since}} zu filtern und eine bestimmte Variante auszuwählen.
