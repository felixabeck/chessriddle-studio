---
id: play-against-engine
title: Spelen tegen een engine
summary: Stel een partij tegen een lokale engine of een ander mens in, kies speeltempo's en openingsboeken en speel vanuit elke stelling.
source: 99ededc7612811bf
---

Open [[page:new-tab]] en klik op {{label:Home.Card.PlayChess.Button}} om een partij te beginnen. Je kunt ook vanuit elke stelling op een analysebord spelen door op {{label:Board.Action.PlayFromHere}} in de balk boven het bord te klikken of met de rechtermuisknop op een zet in de notatie.

Voordat je de partij begint:
- Kies voor elke kant {{label:Board.Opponent.Human}} (met een naam) of {{label:Common.Engine}} (kies een geïnstalleerde engine van [[page:engines]] en pas de UCI-opties voor deze partij aan).
- Klik op {{label:Board.Action.ChangeColors}} om wit en zwart te wisselen.
- Onder {{label:Board.Opponent.TimeSettings}} kiest een mens {{label:GoMode.Time}} (met {{label:GoMode.Time}} en {{label:Board.Opponent.Increment}}) of {{label:Board.Opponent.Unlimited}}. Een engine krijgt {{label:Board.Opponent.PerMove}}, waarbij ze voor elke zet een vaste tijd nadenkt (3 seconden, tenzij je dat wijzigt, of in plaats daarvan een diepte of een aantal knopen), of {{label:Board.Opponent.Clock}}, waarbij ze net als een mens op een klok speelt. Spelen beide kanten op een klok, dan houdt {{label:Board.Opponent.SameTimeControl}} hun tijden gelijk: als je de tijd van één kant wijzigt, verandert die van de andere mee. De optie is verborgen zolang een engine met {{label:Board.Opponent.PerMove}} speelt, omdat die engine haar eigen tijd houdt.
- Voor een engine biedt {{label:Board.Opponent.Strength}} {{label:Board.Opponent.FullStrength}} of {{label:Board.Opponent.LimitedStrength}}. Met {{label:Board.Opponent.LimitedStrength}} stel je met een schuifregelaar de rating in waarop de engine speelt, bijvoorbeeld ongeveer 1500 Elo. Dit verschijnt alleen bij engines die hun sterkte kunnen beperken, zoals Stockfish. De CPU-threads en de hashgrootte van de engine staan onder {{label:Board.Opponent.AdvancedSettings}}. Maia heeft geen volle sterkte: met de schuifregelaar kies je de Lichess-rating van de menselijke speler die Maia nabootst.
- Vink eventueel {{label:Board.Opponent.EnableOpeningBook}} aan, kies een {{label:Board.Opponent.OpeningBookFile}} en stel {{label:Board.Opponent.OpeningBookMaxPlies}} in. Een PGN- of EPD-boek geeft de partij een willekeurig begin; het wordt niet gebruikt als je vanuit je eigen stelling of zetten begint.
- Gebruik vóór het begin {{label:Board.Action.EditPosition}} in het menu {{label:Board.Action.More}} van de balk boven het bord (of druk op `E`) als je vanuit een eigen stelling wilt spelen.
- Klik op {{label:Board.Opponent.StartGame}} om te beginnen.

Tijdens een partij:
- Als je als mens tegen een engine speelt, kun je zetten vooraf invoeren (premoves).
- Gebruik {{label:Board.Action.TakeBack}} in de balk boven het bord om je laatste zet terug te nemen.
- Klik op {{label:Board.Opponent.Resign}} (of {{label:Board.Opponent.Abort}} bij een partij tussen twee engines) om de partij te beëindigen.
- Klik op elk moment op {{label:Board.Analysis.Analyze}} om het tabblad in de analysemodus te zetten, of op {{label:Board.Analysis.Logs}} om het enginelogboek te bekijken.
- Klik na afloop van een partij op {{label:Home.NewGame}} om een nieuwe partij in te stellen.

Kies {{label:Board.Action.CopyPgn}} in het menu {{label:Board.Action.More}} (`Ctrl/Cmd+K`) om de partij als PGN te kopiëren. Voor of na een partij opent {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V` zolang het bord de focus heeft) de PGN of FEN van het klembord in een nieuw analysetabblad. Dat kan niet terwijl een partij bezig is.
