---
id: coach-training
title: Coach: treningen din
summary: Hold din egen treningsplan, læremidler, øktnotater i minutter og ukentlige eller månedlige gjennomganger i Studio – lokalt og på dine egne premisser.
source: 6277b365602d769f
---

Åpne [[page:coach]] ({{label:SideBar.Coach}}) og bytt til [[page:coach-training]] ({{label:Coach.Section.Training}}) for å samle treningsplan, læremidler, øktnotater og gjennomganger på ett sted. Alt her fungerer uten KI-tilkobling, ingenting er påkrevd, og ingenting forlater denne datamaskinen med mindre du planlegger med treneren.

Så lenge ingen plan finnes, spør {{label:Coach.Section.Training}} hvordan du vil sette opp planen:
- {{label:Coach.Training.Setup.PlanWithCoach}}: vises så lenge den personlige treneren er slått på. Åpner treneren i sidepanelet og ber den om å hjelpe deg å lage en treningsplan. Har samtalen du har i gang allerede meldinger, spør treneren først: {{label:PersonalCoach.Start.Question.New}}, {{label:PersonalCoach.Start.Question.Continue}} eller {{label:PersonalCoach.Start.Question.NotNow}}. Før treneren foreslår en plan, spør den hvor mye tid du har i uken og hva du vil nå, hvis den ikke allerede vet det. En plan treneren foreslår, lagres først når du lagrer den i planredigeringen.
- {{label:Coach.Training.Setup.StartFromTemplate}}: skriv inn hvor mange timer i uken (1 til 40) du vil trene, og velg {{label:Coach.Training.Setup.UseTemplate}}. Den enkle malen fordeler timene 3:3:2:2 på fire områder (spille og analysere egne partier, taktikk og beregning, åpninger, og sluttspill og strategi), med tre ukentlige og tre månedlige spørsmål. Den vet ingenting om deg; endre hva du vil før du lagrer.
- {{label:Coach.Training.Setup.HavePlan}}: åpner en tom planredigering slik at du kan legge inn din egen struktur fra bunnen av.
- {{label:Coach.Training.Setup.NotNow}}: hopper over oppsettet for nå og husker valget; du kan når som helst gå tilbake til samme spørsmål med {{label:Coach.Training.Plan.StartPlan}} under {{label:Coach.Training.Tab.Plan}}.

Uten den personlige treneren fører en linje under valgene til {{label:Coach.Training.Setup.OpenAiSettings}}, der du kan koble til en trener.

Seksjonen har fire visninger, i tillegg til {{label:Coach.Training.Action.LogSession}} øverst:
- {{label:Coach.Training.Tab.Week}}: viser inneværende uke (fra ukedagen satt i planen din, mandag som standard), piler for tidligere eller senere uker, stolper for registrerte minutter ved siden av hvert områdes valgfrie ukesmål, minutter uten område, sum og antall økter samt ukens øktnotater, nyeste først. Ingen rating, resultater eller rekker vises her.
- {{label:Coach.Training.Tab.Plan}}: viser målet ditt, et fritt notat (der du skriver egne regler som hviledager – Studio har ingen ukeplan etter ukedag), første ukedag, treningsområder med valgfrie ukesmål samt uke- og månedsspørsmål. Klikk {{label:Coach.Notebook.Action.Edit}} for å endre hva som helst; å gi et område nytt navn beholder øktene, mens å fjerne det lar øktene stå uten område.
- {{label:Coach.Training.Tab.Materials}}: lister bøker, kurs, oppgavesett eller andre ressurser med valgfri type, område, plassering og notat. Nettadresser åpnes i nettleseren når du klikker på dem; hylleplasser og andre steder vises som ren tekst. Bruk {{label:Coach.Training.Materials.Finish}} for å merke en ressurs som fullført, slå på {{label:Coach.Training.Materials.ShowFinished}} for å se fullførte, og klikk {{label:Coach.Training.Materials.Reopen}} for å åpne en igjen.
- {{label:Coach.Training.Tab.Reviews}}: viser tilbudte gjennomganger og lagrede uke- og månedsgjennomganger, nyeste først.

Et materiell kan ha én fil. Når den personlige Coachen er slått på, lar {{label:Coach.Training.Materials.File.Attach}} på et materiell deg velge et Word-dokument (.docx), en tekst- eller Markdown-fil (.txt, .md), en PDF eller en PGN-fil. Studio leser filen én gang og beholder teksten i deler på denne datamaskinen; selve filen blir der den er, og Studio beholder bare navnet, aldri plasseringen. En PDF må ha ekte tekst: skannede sider og bilder kan ikke leses, og diagrammer utelates. Ingenting sendes når du legger ved en fil. Når et spørsmål trenger den, ser den personlige Coachen på delene av filen, søker i dem og leser dem den trenger; bare de delene går til KI-leverandøren din, med filnavnet. {{label:Coach.Training.Materials.File.Replace}} leser en annen fil i stedet, og {{label:Coach.Training.Materials.File.Remove}} sletter den beholdte teksten. Den beholdte teksten er ikke med i eksporten eller i notatbokens sikkerhetskopier; eksporten nevner filen.

Klikk {{label:Coach.Training.Action.LogSession}} hvor som helst i {{label:Coach.Section.Training}} for å føre en økt for hånd i minutter – enten den fant sted i Studio, med en bok eller ved brettet. Velg dato (i dag som standard), minutter, et valgfritt område, et valgfritt ufullført læremiddel og et notat, eller rediger og slett notater senere.

Ukentlige og månedlige gjennomganger tilbys, aldri påtvinges:
- Når du åpner [[page:coach]], sjekker Studio om den sist avsluttede uken eller kalendermåneden ennå ikke er gjennomgått eller hoppet over, og om det finnes en plan eller en ført økt i den perioden. Bare den siste avsluttede perioden tilbys, aldri et etterslep, og ingenting vises utenfor [[page:coach]].
- Velg {{label:Coach.Training.Review.Skip}} for å avvise et tilbud uten å skrive gjennomgang, eller start gjennomgangen for å se tre faktablokker ved siden av spørsmålene dine: {{label:Coach.Training.Review.Facts.Training}} (førte minutter mot mål), {{label:Coach.Training.Review.Facts.OwnGames}} (antall gjennomgåtte partier og feil etter type fra den lokale hurtigbufferen) og {{label:Coach.Training.Review.Facts.GameNotes}} (antall notater, lærdommer etter kategori og prinsippmarkeringer som holdt eller brutt).
- Månedlige gjennomganger har også {{label:Coach.Training.Review.RatingsTitle}}, der du skriver inn ratinglinjer for hånd (for eksempel hurtigsjakk eller nærsjakk), med etiketter og opptil seks tidligere verdier fra tidligere månedsgjennomganger ved siden av. La verdien stå tom for å utelate linjen ved lagring.
- Gjennomganger bevarer faktaene slik de ble vist da de ble lagret; senere redigering oppdaterer svar og ratinger uten å skrive om lagrede fakta, og {{label:Common.Delete}} spør én gang før sletting.

Trening deler samme lokale database som [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}). Åpne {{label:Coach.Notebook.Menu.Label}} i notatboken for å kjøre {{label:Coach.Notebook.Menu.Export}} – som også tar med treningsplan, læremidler, øktnotater etter måned og gjennomganger – og for å bruke de samme daglige sikkerhetskopiene og gjenopprettingsvalgene.
