---
id: ai-connections
title: Coach og KI-tilkoblinger
summary: Koble til en KI-leverandør eller lokal modell for å aktivere Coach på analysebrettet og Assistant.
source: 2f1cded08b44b24a
---

KI-tilkoblinger driver både Coach (på analysebrettet) og Assistant. Administrer tilkoblingene dine under [[settings-category:coach]] ({{label:Settings.AI}}).

En tilkobling kan også lese stillingen til en leksjon fra et bilde i [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): bare bildet sendes, etter en melding som spør én gang per tilkobling.

For å legge til en tilkobling velger du ett av disse alternativene i [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: logg inn med ChatGPT-kontoen din i nettleseren.
- {{label:Settings.Coach.SignIn.Grok}}: logg inn med Grok ved hjelp av en enhetskode (uoffisiell).
- {{label:Settings.Coach.Connections.Add}}: skriv inn en OpenAI-kompatibel basisadresse og en valgfri API-nøkkel. Forhåndsinnstillinger finnes for OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama og LM Studio.

Nøkler og innloggingsdata lagres i systemets nøkkelring på datamaskinen din. Når minst én tilkobling er lagret, vises Assistant i menyen {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) og på navigasjonslinjen ({{label:Navigation.Assistant}}).

Velg tilkobling, modell og resonneringsnivå i [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Både Coach og Assistant svarer med dette ene valget. Modellknappen ved siden av {{label:Coach.Send}} i begge panelene viser hvilken modell som svarer og endrer det samme valget; {{label:Coach.NewConversation}} ligger ved siden av.

Bruk {{label:Settings.Coach.Connection.Check}} på en tilkobling for å kontrollere den og liste opp tilgjengelige modeller, eller {{label:Settings.Coach.Connection.Remove}} for å fjerne den.

Slik bruker du Coach på analysebrettet:
- Åpne fanen {{label:Board.Tabs.Coach}} (eller trykk hurtigtasten {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Coach trenger en lokal sjakkcomputer for å kontrollere analysevariantene sine. Velg hvilken motor den bruker i [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), eller installer en motor under [[page:engines]] ({{label:SideBar.Engines}}).
- Still spørsmål om den gjeldende stillingen. Før den første meldingen til en tilkobling viser Studio en melding med hva som sendes (stillingen, PGN for det gjeldende partiet, motoranalyse, trekkstatistikk fra referansedatabasen hvis valgt og samsvarende repertoarlinjer).
- Trekklinjer i svar fra Coach kan holdes over eller klikkes på for å forhåndsvises på et minbrett uten å endre partiet. Klikk {{label:Coach.InsertLine}} ved siden av en linje for å sette den inn som en variant.

Slik bruker du din personlige Coach:
- Din personlige Coach kjenner treningsplanen og materialene dine, notatboken din, treningsloggen og gjennomgangene dine samt de gjennomgåtte partiene dine, og snakker med deg om trening, partier og fremgang. For ratingen din bruker den det nyeste ratede partiet for hvert nettsted og hver betenkningstid blant de gjennomgåtte partiene den leser, hvert med datoen for det partiet, så en gammel rating vises som gammel. Om hvert treningsmateriale kjenner den tittel, type, område, notat, om du har fullført det og tiden du har logget med det, aldri plasseringen, og den kan ikke åpne selve materialet.
- Slå den på per KI-tilkobling med {{label:PersonalCoach.TurnOn}} på introduksjonskortet under [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) eller i sidepanelets {{label:PersonalCoach.Title}}-modus. Slå den av per tilkobling under [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Før du slår den på, viser Studio et varsel med alt hvert spørsmål sender til leverandøren for den tilkoblingen: spørsmålet ditt og den gjeldende samtalen; Coach sine notater; treningsplanen din; prinsippene dine i fokus; treningsloggen og gjennomgangene dine, med materialet for hver økt; treningsmaterialene dine med notater, om de er fullført og tiden som er logget med hvert av dem; notatbokoppføringer og partinotater som Coach slår opp; et sammendrag av de gjennomgåtte partiene dine med datoer, resultater, motstandernavn, begge spillernes rating og om partiet ble spilt på Lichess, på Chess.com eller et annet sted, med din nyeste rating per nettsted og betenkningstid; og det den åpne siden viser. Studio forteller Coach hva den åpne siden viser ved hvert spørsmål. Når du spør fra et analysebrett, sender spørsmålet også stillingen, partiet med kommentarene dine, hva repertoarfilene dine spiller fra den stillingen, gjennomgangen av partiet og partinotatet ditt, og hva motoren og referansedatabasen din på denne datamaskinen sier om stillingen. Når du spør om partier du har spilt, slår Coachen dem opp blant de gjennomgåtte partiene dine, og spørsmålet sender da også disse partiene: trekkene, kommentarene dine i dem, gjennomgangen og partinotatet ditt.
- Når den er slått på, klikker du {{label:Navigation.AskCoach}} i topplinjen for å åpne sidepanelet i {{label:PersonalCoach.Title}}-modus ved siden av enhver side uten analysebrett (en bryter øverst veksler mellom {{label:PersonalCoach.Title}} og {{label:Assistant.Title}}), eller åpner [[page:coach]] ({{label:SideBar.Coach}}). På et analysebrett åpner {{label:Navigation.AskCoach}} brettets {{label:Board.Tabs.Coach}}-panel, som svarer om stillingen. Der er det den samme Coachen med den samme samtalen: den ser også partiet, sjekker linjer med motoren, og du kan sette inn linjene som varianter. Ved brettet trenger den en motor. Samtalen hører til vinduet, ikke partiet, og forsvinner etter en omstart; en samtale som {{label:Board.Tabs.Coach}}-panelet tidligere lagret med en fane, kommer tilbake når du slår av den personlige Coachen.
- I [[page:coach]] → {{label:Coach.Section.MyGames}} spør {{label:Coach.Insights.AskCoach}} Coachen hva som gjentar seg i partiene seksjonen viser, med tidsrommet og filtrene; Coachen leser da én linje per parti, opptil 100. På den nyeste ukeoppsummeringen og den nyeste månedsoppsummeringen i [[page:coach-training]] går {{label:Coach.Training.Review.Discuss}} gjennom den oppsummeringen. Begge vises bare når den personlige Coachen er slått på.
- Spør Coachen om partier du har spilt, for eksempel de siste partiene dine, et parti mot noen eller et parti i en åpning eller fra en bestemt tid: den slår dem opp blant de gjennomgåtte partiene dine og leser dem spørsmålet trenger, med kommentarene dine, gjennomgangen og partinotatet ditt. Mens den arbeider, viser den når den ser gjennom partiene dine og hvilket parti den leser. Bare gjennomgåtte partier kan finnes: partier som er lange nok, ikke for lange og innenfor gjennomgangsperioden.
- Coach lagrer notater i [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) under {{label:Coach.Notebook.Tab.CoachNotes}}, merket «{{label:Coach.Notebook.Badge.WrittenByCoach}}». Klikk {{label:Coach.Notebook.Changes.Action.Undo}} under et svar eller i {{label:Coach.Notebook.Tab.CoachNotes}} for å angre en endring.
- Den foreslår bare treningsplaner som du åpner med {{label:PersonalCoach.Proposal.Review}} i [[page:coach-training]] ({{label:Coach.Section.Training}}) og lagrer selv. Samtalen blir ikke beholdt etter at vinduet lukkes.
