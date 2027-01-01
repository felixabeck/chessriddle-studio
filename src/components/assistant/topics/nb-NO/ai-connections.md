---
id: ai-connections
title: Coach og KI-tilkoblinger
summary: Koble til en KI-leverandør eller lokal modell for å aktivere Coach.
source: 20317703c58b4ebd
---

KI-tilkoblinger driver Coach, på hver side og ved brettet. Spør den om sjakken din eller om hvordan Studio fungerer. Administrer tilkoblingene dine under [[settings-category:coach]] ({{label:Settings.AI}}).

En tilkobling kan også lese stillingen til en leksjon fra et bilde i [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): bare bildet sendes, etter en melding som spør én gang per tilkobling.

For å legge til en tilkobling velger du ett av disse alternativene i [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: logg inn med ChatGPT-kontoen din i nettleseren. Det krever et ChatGPT Plus- eller Pro-abonnement: ChatGPT lar ikke andre apper bruke en gratiskonto.
- {{label:Settings.Coach.SignIn.Grok}}: logg inn med Grok ved hjelp av en enhetskode (uoffisiell).
- {{label:Settings.Coach.Connections.Add}}: skriv inn en OpenAI-kompatibel basisadresse og en valgfri API-nøkkel. Forhåndsinnstillinger finnes for OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama og LM Studio. Treneren sender mer enn 20 000 tokener med hvert spørsmål, før dine egne ord. En lokal modell i Ollama eller LM Studio trenger derfor en kontekstlengde på minst 64 000 tokener, som du stiller inn i det programmet. Med mindre mislykkes spørsmål, eller modellen ser aldri en del av dem.

Nøkler og innloggingsdata lagres i systemets nøkkelring på datamaskinen din. Når minst én tilkobling er lagret, vises Coach i menyen {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) og på navigasjonslinjen ({{label:Navigation.AskCoach}}).

Velg tilkobling, modell og resonneringsnivå i [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Coach svarer med dette valget. Modellknappen ved siden av {{label:Coach.Send}} viser hvilken modell som svarer og endrer det samme valget; {{label:Coach.NewConversation}} ligger ved siden av.

Bruk {{label:Settings.Coach.Connection.Check}} på en tilkobling for å kontrollere den og liste opp tilgjengelige modeller, eller {{label:Settings.Coach.Connection.Remove}} for å fjerne den.

Slik bruker du Coach på analysebrettet:
- Åpne fanen {{label:Board.Tabs.Coach}} (eller trykk hurtigtasten {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Coach trenger en lokal sjakkcomputer for å kontrollere analysevariantene sine. Velg hvilken motor den bruker i [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), eller installer en motor under [[page:engines]] ({{label:SideBar.Engines}}).
- Spør om stillingen på brettet, hele partiet eller treningen din. Coach sjekker stillingen med motoren bare når spørsmålet ditt trenger det.
- Trekklinjer i svar fra Coach kan holdes over eller klikkes på for å forhåndsvises på et minbrett uten å endre partiet. Klikk {{label:Coach.InsertLine}} ved siden av en linje for å sette den inn som en variant.

Hva treneren vet og gjør:
- Treneren kjenner treningsplanen og materialene dine, notatboken din, treningsloggen og gjennomgangene dine samt de gjennomgåtte partiene dine, og snakker med deg om trening, partier og fremgang. For ratingen din bruker den det nyeste ratede partiet for hvert nettsted og hver betenkningstid blant de gjennomgåtte partiene den leser, hvert med datoen for det partiet, så en gammel rating vises som gammel. Om hvert treningsmateriale kjenner den tittel, type, område, notat, kilde, serie, status og tiden du har logget med det, aldri plasseringen, og den kan ikke åpne selve materialet. Når du legger ved en fil til et materiell, kan treneren søke i den og lese delene et spørsmål trenger.
- Godta merknaden til Coach én gang per KI-tilkobling: det første spørsmålet du sender med en tilkobling åpner merknaden, og et klikk på {{label:PersonalCoach.Notice.Accept}} sender spørsmålet (ingenting sendes før). Merknaden viser hva som sendes til leverandøren for denne tilkoblingen; den samme listen står nederst på denne siden. Du kan også åpne merknaden på forhånd med {{label:PersonalCoach.ShowNotice}} på introduksjonskortet under [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}), eller når en importdialog eller en startet handling tilbyr den for en tilkobling som ennå ikke har godtatt den. For å stoppe Coachen for en tilkobling fjerner du tilkoblingen under [[settings-category:coach]] ({{label:Settings.AI}}). Når en ny tekst i merknaden endrer det som sendes, spør Coachen én gang til før neste spørsmål; introduksjonskortet og Coach-panelet sier fra om det.
- Klikk {{label:Navigation.AskCoach}} i topplinjen for å åpne sidepanelet med Coach ved siden av enhver side uten analysebrett, eller åpne [[page:coach]] ({{label:SideBar.Coach}}). På et analysebrett åpner {{label:Navigation.AskCoach}} brettets {{label:Board.Tabs.Coach}}-panel. Der er det den samme Coachen med den samme samtalen: den ser også partiet, sjekker linjer med motoren, og du kan sette inn linjene som varianter. For å sjekke varianter trenger den en motor. Når Coachen nevner et trekk i partiet, setter et klikk på det brettet til det trekket. Med {{label:Board.SecondWindow.Move}} øverst i sidepanelet flyttes Coachen til et andre vindu og blir der mens du bytter brett og sider. Du kan markere og kopiere spørsmål og svar. Samtalen hører til vinduet, ikke partiet. Studio lagrer den på denne datamaskinen, så den er åpen igjen etter en omstart. {{label:Coach.Conversations}} ved siden av {{label:Coach.NewConversation}} viser tidligere samtaler etter dag, som du kan åpne, gi nytt navn eller slette, med søk når listen er lang; en tidligere samtale du åpner, leser partiet som er åpent nå.
- Første gang du åpner sidepanelet, mens Coach ennå ikke har notater om deg, tilbyr et kort at Coach blir kjent med deg: {{label:PersonalCoach.Setup.Start}} starter noen korte spørsmål om målet ditt, tiden din og hvordan du trener, og du kan hoppe over hvert av dem, og deretter kan Coach foreslå en treningsplan. {{label:PersonalCoach.Setup.NotNow}} legger bort kortet, og {{label:PersonalCoach.Setup.Button}} starter spørsmålene senere.
- I [[page:coach]] → {{label:Coach.Section.MyGames}} spør {{label:Coach.Insights.AskCoach}} Coachen hva som gjentar seg i partiene seksjonen viser, med tidsrommet og filtrene; Coachen leser da én linje per parti, opptil 100. På den nyeste ukeoppsummeringen og den nyeste månedsoppsummeringen i [[page:coach-training]] går {{label:Coach.Training.Review.Discuss}} gjennom den oppsummeringen. Begge vises så lenge det finnes en KI-tilkobling.
- Spør Coachen om partier du har spilt, for eksempel de siste partiene dine, et parti mot noen eller et parti i en åpning eller fra en bestemt tid: den slår dem opp blant de gjennomgåtte partiene dine og leser dem spørsmålet trenger, med kommentarene dine, gjennomgangen og partinotatet ditt. Mens den arbeider, viser den når den ser gjennom partiene dine og hvilket parti den leser. Bare gjennomgåtte partier kan finnes: partier som er lange nok, ikke for lange og innenfor gjennomgangsperioden. Når Coachen nevner et av partiene dine i et svar, åpner en knapp ved siden av partiet med gjennomgangen.
- Når et av partiene dine ikke er analysert ennå, kan Coachen si deg hvorfor, og du kan be om å få partiet analysert: opptil 20 partier om gangen, også partier som er eldre enn 12 måneder, og med automatisk analyse slått av. Motoren din analyserer dem i bakgrunnen på denne datamaskinen, før alle andre partier. Spør Coachen igjen senere for å gå gjennom resultatet. Bare partier du selv har spilt, kan analyseres slik.
- Treneren fører minnet sitt om deg i [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): profilen din og {{label:Coach.Profile.CoachNotesTitle}}, som den holder oppdatert på egen hånd og leser ved hvert spørsmål. Sjakkbakgrunnen din står også der; treneren leser den når et spørsmål trenger det. Når du ber om det, eller etter at dere har snakket om det, endrer treneren også dine egne oppføringer i notatboken, merket «{{label:Coach.Notebook.Badge.ChangedByCoach}}», og den lager treningsmateriell av tekst du sender den. Klikk {{label:Coach.Notebook.Changes.Action.Undo}} under et svar eller under {{label:Coach.Profile.CoachNotesTitle}} for å angre en endring. Den skriver også partinotater selv så lenge {{label:Coach.WriteAccess.GameNotes}} er slått på under {{label:Coach.WriteAccess.Title}} i [[page:coach]] → {{label:Coach.Section.MyGames}}: den legger til i et notat du har skrevet, og erstatter din egen tekst bare hvis du sier ja. Når ett svar gjorde flere endringer, angrer {{label:Coach.Notebook.Changes.Action.UndoAll}} dem samlet.
- Det du kan gjøre for hånd, gjør treneren når du ber om det, og forespørselen din er nok: prinsipper i fokus, arkiverte oppføringer, feiltyper, sletting av notatbokoppføringer, å åpne et parti, en side eller en trener, å starte en treningsøkt, og å endre innstillingene i Studio som listen nederst på denne siden nevner. Tre brytere under {{label:Coach.WriteAccess.Title}} begrenser hva den ellers skriver; fra starten er alle på. Så lenge {{label:Coach.WriteAccess.GameComments}} er på, skriver treneren kommentarer, varianter og trekksymboler i de lagrede partiene og repertoarene dine når du ber om det, endrer opplysningene om partiene dine og legger til partier, varianter, kapitler og repertoarfiler. Den sletter partinotater bare så lenge {{label:Coach.WriteAccess.GameNotes}} er på, og endrer eller sletter treningsmaterialer bare så lenge {{label:Coach.WriteAccess.Training}} er på. Du kan angre endringene, unntatt en ny repertoarfil, innstillinger og hvilke partier som teller som dine, som du endrer tilbake selv. Den sletter aldri filer eller databaser, endrer aldri trekkene du spilte, bruker ikke penger og endrer ikke sine egne tilkoblinger og brytere. Utenom det som går til leverandøren for KI-tilkoblingen din, sender den data ut av Studio i bare ett tilfelle: Når du ber den kontrollere repertoaret ditt, sender Studio stillinger fra det til ChessDB, og ingenting sendes før du godtar en merknad. Den leser øktene dine fra repertoartrening, ChessRiddle Training, frakoblede oppgaver, sluttspilltreneren og koordinattreneren. Når du sier at partier under et annet navn eller i en annen database er dine, legger den til navnet eller slår på kilden under {{label:Coach.YourGames.Title}} i [[page:coach]]; du endrer det tilbake selv der. Spør den hva ChessBase-åpningsbøkene dine gir i en stilling: Den leser bøkene du har lagt til i åpningsutforskeren ({{label:Board.Database.OpeningBooks}}), og ingen andre.
- Så lenge skrivetilgangen for {{label:Coach.WriteAccess.Training}} er på under {{label:Coach.WriteAccess.Title}}, slik den er fra starten, lagrer treneren treningsplaner selv. Når den er av, foreslår treneren dem bare, og du åpner dem med {{label:PersonalCoach.Proposal.Review}} i [[page:coach-training]] ({{label:Coach.Section.Training}}) og lagrer dem selv.
- Klikk på høyttaleren ({{label:CoachVoice.Read}}) under et svar for å høre det. Første gang tilbyr Studio å laste ned taleprogrammet og en stemme for språket i svaret; ikke alle språk har en stemme ennå. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) bestemmer når svar leses opp av seg selv, og [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) hvor raskt. Stemmen kjører på denne datamaskinen.
- Klikk på mikrofonen ({{label:CoachVoice.Input.Start}}) ved siden av spørsmålsfeltet for å si spørsmålet ditt, og klikk igjen eller trykk Enter for å stoppe. Et opptak varer i høyst 2 minutter. Studio skriver ned det du sa på denne datamaskinen og setter det inn i feltet, der du kan endre det; det sendes først når du sender det. Opptaket blir ikke tatt vare på.

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
