---
id: ai-connections
title: Coach og KI-tilkoblinger
summary: Koble til en KI-leverandør eller lokal modell for å aktivere Coach på analysebrettet og Assistant.
source: e3cd2c920609bcfa
---

KI-tilkoblinger driver både Coach (på analysebrettet) og Assistant. Administrer tilkoblingene dine under [[settings-category:coach]] ({{label:Settings.AI}}).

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
- Din personlige Coach kjenner treningsplanen din, notatboken din, treningsloggen og gjennomgangene dine samt de gjennomgåtte partiene dine, og snakker med deg om trening, partier og fremgang.
- Slå den på per KI-tilkobling med {{label:PersonalCoach.TurnOn}} på introduksjonskortet under [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) eller i sidepanelets {{label:PersonalCoach.Title}}-modus. Slå den av per tilkobling under [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Før du slår den på, viser Studio et varsel med alt hvert spørsmål sender til leverandøren for den tilkoblingen: spørsmålet ditt og den gjeldende samtalen; Coach sine notater; treningsplanen din; prinsippene dine i fokus; treningsloggen og gjennomgangene dine; notatbokoppføringer og partinotater som Coach slår opp; et sammendrag av de gjennomgåtte partiene dine med datoer, resultater og motstandernavn; og det den åpne siden viser. Studio forteller Coach hva den åpne siden viser ved hvert spørsmål.
- Når den er slått på, klikker du {{label:Navigation.AskCoach}} i topplinjen for å åpne sidepanelet i {{label:PersonalCoach.Title}}-modus ved siden av enhver side uten analysebrett (en bryter øverst veksler mellom {{label:PersonalCoach.Title}} og {{label:Assistant.Title}}), eller åpner [[page:coach]] ({{label:SideBar.Coach}}). På et analysebrett åpner {{label:Navigation.AskCoach}} brettets {{label:Board.Tabs.Coach}}-panel, som svarer om stillingen.
- Coach lagrer notater i [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) under {{label:Coach.Notebook.Tab.CoachNotes}}, merket «{{label:Coach.Notebook.Badge.WrittenByCoach}}». Klikk {{label:Coach.Notebook.Changes.Action.Undo}} under et svar eller i {{label:Coach.Notebook.Tab.CoachNotes}} for å angre en endring.
- Den foreslår bare treningsplaner som du åpner med {{label:PersonalCoach.Proposal.Review}} i [[page:coach-training]] ({{label:Coach.Section.Training}}) og lagrer selv. Samtalen blir ikke beholdt etter at vinduet lukkes.
