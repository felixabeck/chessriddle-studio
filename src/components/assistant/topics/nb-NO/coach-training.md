---
id: coach-training
title: Coach: treningen din
summary: Hold din egen treningsplan, læremidler, øktnotater i minutter og ukentlige eller månedlige gjennomganger i Studio – lokalt og på dine egne premisser.
source: 09e000469197f4d2
---

Åpne [[page:coach]] ({{label:SideBar.Coach}}) og bytt til [[page:coach-training]] ({{label:Coach.Section.Training}}) for å samle treningsplan, læremidler, øktnotater og gjennomganger på ett sted. Alt her fungerer uten KI-tilkobling, ingenting er påkrevd, og ingenting forlater denne datamaskinen med mindre du planlegger med treneren.

Så lenge ingen plan finnes, spør {{label:Coach.Section.Training}} hvordan du vil sette opp planen:
- {{label:Coach.Training.Setup.PlanWithCoach}}: vises så lenge den personlige treneren er slått på. Åpner treneren i sidepanelet og ber den, i samtalen du har i gang, om å hjelpe deg å lage en treningsplan. En plan treneren foreslår, lagres først når du lagrer den i planredigeringen.
- {{label:Coach.Training.Setup.StartFromTemplate}}: skriv inn hvor mange timer i uken (1 til 40) du vil trene, og velg {{label:Coach.Training.Setup.UseTemplate}}. Den enkle malen fordeler timene 3:3:2:2 på fire områder (spille og analysere egne partier, taktikk og beregning, åpninger, og sluttspill og strategi), med tre ukentlige og tre månedlige spørsmål. Den vet ingenting om deg; endre hva du vil før du lagrer.
- {{label:Coach.Training.Setup.HavePlan}}: åpner en tom planredigering slik at du kan legge inn din egen struktur fra bunnen av.
- {{label:Coach.Training.Setup.NotNow}}: hopper over oppsettet for nå og husker valget; du kan når som helst gå tilbake til samme spørsmål med {{label:Coach.Training.Plan.StartPlan}} under {{label:Coach.Training.Tab.Plan}}.

Uten den personlige treneren fører en linje under valgene til {{label:Coach.Training.Setup.OpenAiSettings}}, der du kan koble til en trener.

Seksjonen har fire visninger, i tillegg til {{label:Coach.Training.Action.LogSession}} øverst:
- {{label:Coach.Training.Tab.Week}}: viser inneværende uke (fra ukedagen satt i planen din, mandag som standard), piler for tidligere eller senere uker, stolper for registrerte minutter ved siden av hvert områdes valgfrie ukesmål, minutter uten område, sum og antall økter samt ukens øktnotater, nyeste først. Ingen rating, resultater eller rekker vises her.
- {{label:Coach.Training.Tab.Plan}}: viser målet ditt, et fritt notat (der du skriver egne regler som hviledager – Studio har ingen ukeplan etter ukedag), første ukedag, treningsområder med valgfrie ukesmål samt uke- og månedsspørsmål. Klikk {{label:Coach.Notebook.Action.Edit}} for å endre hva som helst; å gi et område nytt navn beholder øktene, mens å fjerne det lar øktene stå uten område.
- {{label:Coach.Training.Tab.Materials}}: lister bøker, kurs, oppgavesett eller andre ressurser med valgfri type, område, plassering og notat. Nettadresser åpnes i nettleseren når du klikker på dem; hylleplasser og andre steder vises som ren tekst. Bruk {{label:Coach.Training.Materials.Finish}} for å merke en ressurs som fullført, slå på {{label:Coach.Training.Materials.ShowFinished}} for å se fullførte, og klikk {{label:Coach.Training.Materials.Reopen}} for å åpne en igjen.
- {{label:Coach.Training.Tab.Reviews}}: viser tilbudte gjennomganger og lagrede uke- og månedsgjennomganger, nyeste først.

Klikk {{label:Coach.Training.Action.LogSession}} hvor som helst i {{label:Coach.Section.Training}} for å føre en økt for hånd i minutter – enten den fant sted i Studio, med en bok eller ved brettet. Velg dato (i dag som standard), minutter, et valgfritt område, et valgfritt ufullført læremiddel og et notat, eller rediger og slett notater senere.

Ukentlige og månedlige gjennomganger tilbys, aldri påtvinges:
- Når du åpner [[page:coach]], sjekker Studio om den sist avsluttede uken eller kalendermåneden ennå ikke er gjennomgått eller hoppet over, og om det finnes en plan eller en ført økt i den perioden. Bare den siste avsluttede perioden tilbys, aldri et etterslep, og ingenting vises utenfor [[page:coach]].
- Velg {{label:Coach.Training.Review.Skip}} for å avvise et tilbud uten å skrive gjennomgang, eller start gjennomgangen for å se tre faktablokker ved siden av spørsmålene dine: {{label:Coach.Training.Review.Facts.Training}} (førte minutter mot mål), {{label:Coach.Training.Review.Facts.OwnGames}} (antall gjennomgåtte partier og feil etter type fra den lokale hurtigbufferen) og {{label:Coach.Training.Review.Facts.GameNotes}} (antall notater, lærdommer etter kategori og prinsippmarkeringer som holdt eller brutt).
- Månedlige gjennomganger har også {{label:Coach.Training.Review.RatingsTitle}}, der du skriver inn ratinglinjer for hånd (for eksempel hurtigsjakk eller nærsjakk), med etiketter og opptil seks tidligere verdier fra tidligere månedsgjennomganger ved siden av. La verdien stå tom for å utelate linjen ved lagring.
- Gjennomganger bevarer faktaene slik de ble vist da de ble lagret; senere redigering oppdaterer svar og ratinger uten å skrive om lagrede fakta, og {{label:Common.Delete}} spør én gang før sletting.

Trening deler samme lokale database som [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}). Åpne {{label:Coach.Notebook.Menu.Label}} i notatboken for å kjøre {{label:Coach.Notebook.Menu.Export}} – som også tar med treningsplan, læremidler, øktnotater etter måned og gjennomganger – og for å bruke de samme daglige sikkerhetskopiene og gjenopprettingsvalgene.
