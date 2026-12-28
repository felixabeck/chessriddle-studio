---
id: online-accounts
title: Konta online i przygotowanie pod przeciwnika
summary: Dodawaj konta Lichess i Chess.com, pobieraj swoje partie oraz łącz konta online z graczami z bazy danych, aby badać debiuty przeciwnika.
source: c1c1f3821a5679bc
---

Zarządzaj swoimi kontami Lichess i Chess.com w [[page:accounts]] ({{label:SideBar.Accounts}}).

Aby dodać konto:
1. Kliknij {{label:Home.Accounts.Add}} w [[page:accounts]].
2. Opcjonalnie wpisz lub wybierz {{label:Home.Accounts.PlayerName}}, aby zgrupować wiele kont pod jednym profilem gracza.
3. Wybierz Lichess lub Chess.com w polu {{label:Home.Accounts.Website}} i wpisz {{label:Home.Accounts.Username}}.
4. Dla Lichess możesz opcjonalnie zaznaczyć {{label:Home.Accounts.LoginWithBrowser}}, aby zalogować się przez OAuth. Logowanie odblokowuje szybsze pobieranie partii oraz internetowe eksploratory debiutów Lichess na tablicy analizy.
5. Kliknij {{label:Common.Add}}.

Na każdej karcie konta w [[page:accounts]]:
- Kliknij {{label:Home.Accounts.UpdateStats}}, aby odświeżyć swoje rankingi i statystyki.
- Kliknij przycisk pobierania, aby pobrać swoje partie do lokalnej bazy danych (kolejne pobrania ściągają tylko nowe partie od ostatniego razu).
- Po pierwszym pobraniu Studio samo pobiera nowe partie: przy uruchomieniu, gdy wracasz do jego okna, i co pół godziny, dopóki jest otwarte.
- W systemach Linux i macOS pobrane partie są przechowywane w pliku PGN, który pierwsze pobranie tworzy w folderze {{label:Library.Folders.OnlineGames}} w [[page:library]].
- Kliknij {{label:Home.Accounts.RemoveAccount}}, aby usunąć konto.
- Po pobraniu partii prawa strona [[page:accounts]] wyświetla Twoje statystyki osobiste ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} i {{label:Home.Personal.Openings}}).

Aby zbadać internetowe debiuty przeciwnika z bazy danych:
1. Otwórz bazę danych w [[page:library]] i przejdź do karty {{label:Databases.Card.Players}}.
2. Wybierz gracza, aby otworzyć jego kartę gracza.
3. Kliknij {{label:Databases.Opponent.AddShort}} obok nazwiska gracza, aby powiązać z tym graczem jedną lub więcej nazw użytkownika z Lichess albo Chess.com.
4. Kliknij {{label:Databases.Opponent.Manage}}, aby filtrować według {{label:Databases.OpeningTree.Since}} i {{label:Databases.Opponent.TimeControls}}, albo użyć {{label:Databases.Opponent.RemoveGames}} lub {{label:Databases.Opponent.Unlink}}.
5. Kliknij {{label:Databases.Opponent.Download}} (lub {{label:Databases.Opponent.Update}}), aby pobrać jego partie online.
6. Kliknij {{label:Databases.OpeningTree.Prepare}} na kartach na karcie gracza ({{label:Home.Personal.Preparation}} lub {{label:Home.Personal.Openings}}), aby otworzyć tablicę analizy z partiami przeciwnika przypiętymi w eksploratorze; otwórz najpierw {{label:Home.Personal.Openings}}, aby przeglądać jego turniejowe i internetowe drzewo debiutów, filtrować według koloru i {{label:Databases.OpeningTree.Since}} oraz wybrać konkretną linię.
