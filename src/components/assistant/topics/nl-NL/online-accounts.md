---
id: online-accounts
title: Onlineaccounts en voorbereiding op tegenstanders
summary: Voeg Lichess- en Chess.com-accounts toe, download je partijen en koppel onlineaccounts aan spelers in een database om de openingen van een tegenstander te bestuderen.
source: c1c1f3821a5679bc
---

Beheer je Lichess- en Chess.com-accounts op [[page:accounts]] ({{label:SideBar.Accounts}}).

Zo voeg je een account toe:
1. Klik op {{label:Home.Accounts.Add}} op [[page:accounts]].
2. Voer eventueel een {{label:Home.Accounts.PlayerName}} in of kies er een, om meerdere accounts onder één spelersprofiel te groeperen.
3. Kies Lichess of Chess.com onder {{label:Home.Accounts.Website}} en voer de {{label:Home.Accounts.Username}} in.
4. Vink bij Lichess eventueel {{label:Home.Accounts.LoginWithBrowser}} aan om je met OAuth aan te melden. Daarmee download je partijen sneller en kun je de onlineopeningsverkenners van Lichess op het analysebord gebruiken.
5. Klik op {{label:Common.Add}}.

Op elke accountkaart op [[page:accounts]]:
- Klik op {{label:Home.Accounts.UpdateStats}} om je ratings en statistieken te vernieuwen.
- Klik op de downloadknop om je partijen naar een lokale database te downloaden (volgende downloads halen alleen de partijen op die sinds de vorige download nieuw zijn).
- Na de eerste download haalt Studio je nieuwe partijen vanzelf op: bij het starten, wanneer je terugkeert naar het venster en elk half uur zolang het geopend is.
- Op Linux en macOS staan je gedownloade partijen in een PGN-bestand dat de eerste download aanmaakt in de map {{label:Library.Folders.OnlineGames}} van [[page:library]].
- Klik op {{label:Home.Accounts.RemoveAccount}} om het account te verwijderen.
- Zodra er partijen zijn gedownload, toont de rechterkant van [[page:accounts]] je persoonlijke statistieken ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} en {{label:Home.Personal.Openings}}).

Zo bestudeer je vanuit een database de online openingen van een tegenstander:
1. Open een database in [[page:library]] en ga naar de tab {{label:Databases.Card.Players}}.
2. Selecteer een speler om de spelerskaart te openen.
3. Klik op {{label:Databases.Opponent.AddShort}} naast de naam van de speler om een of meer gebruikersnamen van Lichess of Chess.com aan die speler te koppelen.
4. Klik op {{label:Databases.Opponent.Manage}} om te filteren op {{label:Databases.OpeningTree.Since}} en {{label:Databases.Opponent.TimeControls}}, of voor {{label:Databases.Opponent.RemoveGames}} of {{label:Databases.Opponent.Unlink}}.
5. Klik op {{label:Databases.Opponent.Download}} (of {{label:Databases.Opponent.Update}}) om de onlinepartijen op te halen.
6. Klik in de tabs van de spelerskaart ({{label:Home.Personal.Preparation}} of {{label:Home.Personal.Openings}}) op {{label:Databases.OpeningTree.Prepare}} om een analysebord te openen met de partijen van de tegenstander vastgezet in de verkenner; open eerst {{label:Home.Personal.Openings}} om door de openingsboom van partijen aan het bord en online te bladeren, te filteren op kleur en {{label:Databases.OpeningTree.Since}} en een bepaalde variant te kiezen.
