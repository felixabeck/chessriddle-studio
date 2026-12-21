---
id: endgames
title: Sluttspilltrening
summary: Spill teoretiske sluttspill mot Studio, som kontrollerer hvert trekk mot sluttspilldatabaser.
source: 5dccc0c9b8c936f4
---

For å trene sluttspill åpner du [[page:new-tab]] og klikker {{label:Home.Card.Endgames.Title}}. Studio har med sluttspilltabellene for alle sluttspill unntatt ett, så fanen virker uten nett; tabellene for {{label:Endgames.Family.RookPawnRook}} lastes ned én gang.

Velg hva du vil øve på i panelet til høyre:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} eller {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: Som {{label:Endgames.Attacker}} får du en vunnet stilling og må vinne den; som {{label:Endgames.Defender}} får du en remisstilling med en bonde eller en offiser mindre og må holde remis. {{label:Endgames.Family.BishopKnightMate}} og {{label:Endgames.Family.QueenRook}} har ingen forsvarerrolle.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} eller {{label:Endgames.Level.Any}}. Vanskeligere stillinger har flere øyeblikk der bare ett trekk holder resultatet, og flere trekk som kaster det bort. En bonde som bare løper til forvandling, finnes bare på det letteste nivået.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} eller {{label:Endgames.Random}}. Dette bestemmer bare hvilken side du spiller.
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} eller {{label:Training.Reply.Slow}}. Dette bestemmer hvor lenge Studio venter etter trekket ditt før det svarer.

Endrer du et valg før ditt første trekk, eller etter at en stilling er ferdig, starter en passende stilling med en gang. Har du allerede trukket i stillingen, spør Studio først: {{label:Endgames.NewPosition}} starter en passende stilling, og {{label:Endgames.KeepPlaying}} beholder stillingen på brettet. De nye valgene gjelder da for neste stilling.

Første gang du velger {{label:Endgames.Family.RookPawnRook}}, står et kort for sluttspilltabellene (33 MB) der {{label:Endgames.NewPosition}} ellers står. Klikk {{label:Common.Install}}: når nedlastingen er ferdig, starter den første stillingen, og senere økter virker uten nett. Under {{label:Endgames.TechniqueLabel}} velger du {{label:Endgames.Technique.Lucena}} som angriper og {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}} eller {{label:Endgames.Technique.ShortSide}} som forsvarer.

Klikk {{label:Endgames.NewPosition}} og spill trekket ditt på brettet. Studio svarer med det seigeste forsvaret eller det mest krevende angrepet. Som angriper fortsetter Studio å prøve å vinne: det unngår avbytter og gjentakelser så lenge det kan.

Hvis et trekk kaster bort resultatet, stopper spillet med en gang og Studio forteller deg hvorfor. Så velger du:
- {{label:Endgames.TakeBack}}: Trekket forsvinner, og du prøver et annet.
- {{label:Endgames.ShowMove}}: Trekket forsvinner, og en pil viser et riktig trekk. Stillingen teller da som ikke løst.
- {{label:Endgames.NewPosition}}: Du forlater denne stillingen.

En stilling er løst når resultatet er sikret: for angriperen ved sjakkmatt eller når materiellet endres og gevinsten består; for forsvareren ved remis etter reglene, når materiellet endres og remisen består, når Studio ikke lenger har noen måte å teste deg på, eller når du har holdt den i 40 trekk. Klikk {{label:Endgames.NextPosition}} for den neste, eller {{label:Endgames.Analyse}} for å åpne trekkene på et analysebrett.

Tallene øverst viser resultatene fra denne økten: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} og {{label:Endgames.Results.NotSolved}}.

Med en KI-tilkobling kan den personlige treneren din lese hvordan hver stilling gikk: trekkene du spilte, tilbaketrekk og et vist trekk.
