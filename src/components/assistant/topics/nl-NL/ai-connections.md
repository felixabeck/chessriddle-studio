---
id: ai-connections
title: Coach en AI-verbindingen
summary: Verbind een AI-aanbieder of lokaal model om de Coach te gebruiken.
source: 20317703c58b4ebd
---

AI-verbindingen vormen de basis voor de Coach, op elke pagina en aan het bord. Vraag hem naar je schaken of naar hoe Studio werkt. Beheer je verbindingen in [[settings-category:coach]] ({{label:Settings.AI}}).

Een verbinding kan ook de stelling van een les uit een afbeelding lezen in [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): alleen de afbeelding wordt verstuurd, na een melding die één keer per verbinding om toestemming vraagt.

Kies een van deze mogelijkheden in [[settings-category:coach]] om een verbinding toe te voegen:
- {{label:Settings.Coach.SignIn.ChatGpt}}: meld je in de browser aan met je ChatGPT-account. Daarvoor is een abonnement op ChatGPT Plus of Pro nodig: ChatGPT staat andere apps niet toe een gratis account te gebruiken.
- {{label:Settings.Coach.SignIn.Grok}}: meld je aan bij Grok met een apparaatcode (niet officieel).
- {{label:Settings.Coach.Connections.Add}}: voer een OpenAI-compatibel basisadres en eventueel een API-sleutel in. Er zijn voorinstellingen voor OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama en LM Studio. De Coach stuurt met elke vraag meer dan 20.000 tokens mee, nog vóór je eigen woorden. Een lokaal model in Ollama of LM Studio heeft daarom een contextlengte van minstens 64.000 tokens nodig, die je in dat programma instelt. Is die kleiner, dan mislukken vragen of ziet het model een deel ervan nooit.

Sleutels en aanmeldgegevens worden in de sleutelbos van je computer bewaard. Zodra er minstens één verbinding is opgeslagen, verschijnt de Coach in het menu {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) en in de navigatiebalk ({{label:Navigation.AskCoach}}).

Kies de verbinding, het model en het denkniveau in [[setting:coach-model]] ({{label:Settings.Coach.Model}}). De Coach antwoordt met die keuze. De modelknop naast {{label:Coach.Send}} toont welk model antwoordt en wijzigt dezelfde keuze; {{label:Coach.NewConversation}} staat ernaast.

Gebruik {{label:Settings.Coach.Connection.Check}} bij een verbinding om haar te controleren en de beschikbare modellen te zien, of {{label:Settings.Coach.Connection.Remove}} om haar te verwijderen.

Zo gebruik je de Coach op het analysebord:
- Open de tab {{label:Board.Tabs.Coach}} (of gebruik de sneltoets {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- De Coach heeft een lokale schaakengine nodig om zijn varianten te controleren. Kies welke engine hij gebruikt in [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), of installeer een engine op [[page:engines]] ({{label:SideBar.Engines}}).
- Vraag naar de stelling op het bord, de hele partij of je training. De Coach controleert de stelling alleen met de engine als je vraag dat nodig maakt.
- Varianten in antwoorden van de Coach kun je aanwijzen of aanklikken om ze op een klein bord te bekijken zonder de partij te wijzigen. Klik op {{label:Coach.InsertLine}} naast een variant om haar als zijvariant in te voegen.

Wat de Coach weet en doet:
- De Coach kent je trainingsplan en materiaal, je notitieboek, je trainingslogboek en terugblikken en je beoordeelde partijen, en praat met je over je training, partijen en vooruitgang. Voor je rating gebruikt hij per site en speeltempo de nieuwste partij met rating uit de beoordeelde partijen die hij leest, telkens met de datum van die partij, zodat een oude rating ook als oud herkenbaar is. Van elk trainingsmateriaal kent hij de titel, de soort, het gebied, de notitie, de bron, de serie, de status en de tijd die je ermee hebt vastgelegd, maar nooit de locatie, en hij kan het materiaal zelf niet openen. Als je een bestand aan materiaal toevoegt, kan de Coach het doorzoeken en de delen lezen die een vraag nodig maakt.
- De eerste vraag die je met een AI-verbinding verstuurt, opent de melding van de Coach; klik op {{label:PersonalCoach.Notice.Accept}} om de vraag te versturen (daarvoor wordt er niets verstuurd). De melding noemt wat er naar de aanbieder van die verbinding wordt gestuurd; dezelfde lijst staat onderaan deze pagina. Je kunt de melding ook vooraf openen met {{label:PersonalCoach.ShowNotice}} op de introductiekaart op [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}), of als een importvenster of een gestarte actie haar aanbiedt voor een verbinding die haar nog niet heeft geaccepteerd. Wil je de Coach voor een verbinding stoppen, verwijder de verbinding dan onder [[settings-category:coach]] ({{label:Settings.AI}}). Als een nieuwe tekst van de melding verandert wat er wordt verstuurd, vraagt de Coach vóór je volgende vraag opnieuw om toestemming; de introductiekaart en het paneel van de Coach vermelden dat.
- Klik bovenaan op {{label:Navigation.AskCoach}} om naast elke pagina zonder analysebord het zijpaneel met de Coach te openen, of open [[page:coach]] ({{label:SideBar.Coach}}). Op een analysebord opent {{label:Navigation.AskCoach}} het paneel {{label:Board.Tabs.Coach}} van het bord. Daar is het dezelfde Coach met hetzelfde gesprek: hij ziet ook de partij, controleert varianten met de engine, en je kunt zijn varianten als zijvarianten invoegen. Om varianten te controleren heeft hij een engine nodig. Als de Coach een zet uit de partij noemt, klik je erop om het bord op die zet te zetten. Met {{label:Board.SecondWindow.Move}} bovenaan het zijpaneel verhuist de Coach naar een tweede venster en blijft hij daar terwijl je van bord en pagina wisselt. Je kunt elke vraag en elk antwoord selecteren en kopiëren. Het gesprek hoort bij het venster, niet bij de partij. Studio bewaart het op deze computer, zodat het na een herstart weer open is. {{label:Coach.Conversations}} naast {{label:Coach.NewConversation}} toont je eerdere gesprekken per dag om te openen, te hernoemen of te verwijderen, met een zoekveld zodra het er meer dan een paar zijn; een eerder gesprek dat je opent, leest de partij die nu open is.
- De eerste keer dat je het zijpaneel opent, zolang de Coach nog geen notities over jou heeft, biedt een kaart aan waarmee de Coach je leert kennen: {{label:PersonalCoach.Setup.Start}} begint met een paar korte vragen over je doel, je tijd en hoe je traint, die je allemaal kunt overslaan, en daarna kan de Coach een trainingsplan voorstellen. {{label:PersonalCoach.Setup.NotNow}} haalt de kaart weg, en met {{label:PersonalCoach.Setup.Button}} start je de vragen later.
- In [[page:coach]] → {{label:Coach.Section.MyGames}} vraagt {{label:Coach.Insights.AskCoach}} de Coach wat zich herhaalt in de partijen die daar worden getoond, met de gekozen periode en filters; de Coach leest dan één regel per partij, tot 100 partijen. Bij de nieuwste wekelijkse en de nieuwste maandelijkse terugblik in [[page:coach-training]] bespreekt {{label:Coach.Training.Review.Discuss}} die terugblik met je. Beide verschijnen zolang er een AI-verbinding is.
- Vraag de Coach naar partijen die je hebt gespeeld, zoals je laatste partijen, een partij tegen iemand, of een partij in een opening of uit een bepaalde tijd: hij zoekt ze op tussen je beoordeelde partijen en leest de partijen die de vraag nodig maakt, met je commentaar, de beoordeling en je partijnotitie. Terwijl hij bezig is, zie je wanneer hij je partijen doorzoekt en welke partij hij leest. Alleen beoordeelde partijen kunnen worden gevonden: partijen die lang genoeg zijn, niet te lang, en binnen de beoordelingsperiode vallen. Als de Coach een van je partijen in een antwoord noemt, opent een knop ernaast de partij met de beoordeling.
- Als een van je partijen nog geen beoordeling heeft, kan de Coach je vertellen waarom, en je kunt hem vragen de partij te laten beoordelen: tot 20 partijen tegelijk, ook partijen ouder dan 12 maanden en als de automatische beoordeling uitstaat. Je engine beoordeelt ze op de achtergrond op deze computer, vóór alle andere partijen. Vraag de Coach later opnieuw om het resultaat te bespreken. Alleen partijen die je zelf hebt gespeeld, kunnen zo worden beoordeeld.
- De Coach houdt zijn geheugen over jou bij in [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): je profiel en {{label:Coach.Profile.CoachNotesTitle}}, die hij zelf bijwerkt en bij elke vraag leest. Je schaakachtergrond staat daar ook; de Coach leest die als een vraag dat nodig maakt. Als je het hem vraagt, of nadat je het met hem hebt besproken, wijzigt de Coach ook je eigen items in het notitieboek, gemarkeerd met "{{label:Coach.Notebook.Badge.ChangedByCoach}}", en hij maakt trainingsmateriaal van tekst die je hem stuurt. Klik op {{label:Coach.Notebook.Changes.Action.Undo}} onder een antwoord of onder {{label:Coach.Profile.CoachNotesTitle}} om een wijziging ongedaan te maken. Hij schrijft ook zelf partijnotities zolang {{label:Coach.WriteAccess.GameNotes}} aanstaat onder {{label:Coach.WriteAccess.Title}} in [[page:coach]] → {{label:Coach.Section.MyGames}}: hij vult een notitie van jou aan en vervangt je eigen tekst alleen als je akkoord gaat. Als één antwoord meerdere wijzigingen heeft gemaakt, draait {{label:Coach.Notebook.Changes.Action.UndoAll}} ze samen terug.
- Wat je met de hand kunt doen, doet de Coach als je erom vraagt, en je vraag is genoeg: principes in focus, gearchiveerde items, soorten fouten, het verwijderen van notitieboekitems, het openen van een partij, een pagina of een trainer, het starten van een oefensessie, en het wijzigen van de instellingen van Studio die de lijst onderaan deze pagina noemt. Drie schakelaars onder {{label:Coach.WriteAccess.Title}} beperken wat hij verder schrijft; in het begin staan ze allemaal aan. Zolang {{label:Coach.WriteAccess.GameComments}} aanstaat, schrijft de Coach op jouw verzoek commentaar, varianten en zettekens in je opgeslagen partijen en repertoires, wijzigt hij de gegevens van je partijen en voegt hij partijen, varianten, hoofdstukken en repertoirebestanden toe. Partijnotities verwijdert hij alleen zolang {{label:Coach.WriteAccess.GameNotes}} aanstaat, en trainingsmateriaal wijzigt of verwijdert hij alleen zolang {{label:Coach.WriteAccess.Training}} aanstaat. Je kunt zijn wijzigingen ongedaan maken, behalve een nieuw repertoirebestand, instellingen en welke partijen als de jouwe tellen; die zet je zelf terug. Hij verwijdert nooit bestanden of databases, verandert nooit de zetten die je speelde, geeft geen geld uit en verandert zijn eigen verbindingen en schakelaars niet. Behalve naar de aanbieder van je AI-verbinding stuurt hij maar in één geval gegevens buiten Studio: als je hem vraagt je repertoire te controleren, stuurt Studio stellingen daaruit naar ChessDB, en er wordt niets verstuurd voordat je een melding accepteert. Hij leest je oefensessies uit Oefenen van het repertoire, ChessRiddle Training, de offline puzzels, de eindspeltrainer en de coördinatentrainer. Zeg je dat partijen onder een andere naam of in een andere database van jou zijn, dan voegt hij de naam toe of zet hij de bron aan onder {{label:Coach.YourGames.Title}} in [[page:coach]]; terugzetten doe je daar zelf. Vraag hem wat je ChessBase-openingsboeken in een stelling geven: hij leest de boeken die je aan de openingsverkenner hebt toegevoegd ({{label:Board.Database.OpeningBooks}}) en geen andere.
- Zolang schrijftoegang voor {{label:Coach.WriteAccess.Training}} aanstaat onder {{label:Coach.WriteAccess.Title}}, zoals in het begin, slaat de Coach trainingsplannen zelf op. Staat die uit, dan stelt hij ze alleen voor: je opent ze met {{label:PersonalCoach.Proposal.Review}} in [[page:coach-training]] ({{label:Coach.Section.Training}}) en slaat ze zelf op.
- Klik op de luidspreker ({{label:CoachVoice.Read}}) onder een antwoord om het te horen. De eerste keer biedt Studio het spraakprogramma en een stem voor de taal van het antwoord als download aan; nog niet elke taal heeft een stem. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) bepaalt wanneer antwoorden vanzelf worden voorgelezen en [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) hoe snel. De stem draait op deze computer.
- Klik op de microfoon ({{label:CoachVoice.Input.Start}}) naast het vraagveld om je vraag in te spreken, en klik er nog een keer op of druk op Enter om te stoppen. Een opname duurt hoogstens 2 minuten. Studio schrijft op deze computer op wat je hebt gezegd en zet het in het veld, waar je het kunt aanpassen; het wordt pas verstuurd als jij het verstuurt. De opname wordt niet bewaard.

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
