---
id: coach
title: Coach: je partijen en inzichten
summary: Laat je eigen partijen automatisch op de achtergrond beoordelen met je lokale engine, volg inzichten over je partijen heen en bekijk opgeslagen beoordelingen zonder opnieuw te analyseren.
source: 28b33f6cbfabfda6
---

Open [[page:coach]] ({{label:SideBar.Coach}}) via de vaste link bovenaan om je eigen partijen te beoordelen en er patronen in te volgen. De beoordeling draait lokaal met je eigen schaakengine, en je partijen en beoordelingen blijven op deze computer. Vanaf de pagina Coach gaat er alleen iets naar een AI-aanbieder als je haar met een AI-verbinding gebruikt: vragen aan je persoonlijke Coach, en een afbeelding van een bord waaruit je in het notitieboek de stelling van een les laat lezen. Notities die je in het notitieboek importeert, worden ook verstuurd, deel voor deel, zodra je het lezen start, en dat geldt ook voor de partijen waarvan je partijnotities laat maken, elk met je commentaar, één partij tegelijk. Een afbeelding uit een geïmporteerd document wordt verstuurd als je vraagt de stelling ervan te lezen. Als een vraag een bestand nodig heeft dat je aan trainingsmateriaal hebt toegevoegd, leest de persoonlijke Coach er delen van, en die delen gaan met de naam van het bestand naar de aanbieder. Als je om lessen van de diagrammen erin vraagt, gaan ook de afbeeldingen die de Coach leest daarheen. Als je notities importeert, gaan de titels en het begin van de principes, lessen en notities die al in je notitieboek staan mee, zodat dubbele kunnen worden gevonden.

In een kleiner venster heeft {{label:Coach.Section.MyGames}} drie tabs: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} en {{label:Coach.Games.SetupTab}}. Een breed venster toont alles naast elkaar.

Onder {{label:Coach.YourGames.Title}} combineert Studio je verbonden Lichess-, Chess.com- of aliasaccounts van [[page:accounts]] met de spelersnamen die je met {{label:Coach.YourGames.AddName}} invoert. Collecties en databases van accounts worden automatisch meegenomen; elke andere collectie of database in je bibliotheek kun je als partijbron in- of uitschakelen. Een partij telt als de jouwe als precies één speler overeenkomt met een van je namen, en bij partijen zonder overeenkomst wordt voorgesteld nog een naam toe te voegen.

Onder {{label:Coach.Status.Title}} staat de beoordeling op de achtergrond standaard aan; ze beoordeelt één partij tegelijk zolang Studio open is:
- Kies een lokale schaakengine op [[page:engines]] ({{label:SideBar.Engines}}) als er nog geen is geïnstalleerd.
- De beoordeling op de achtergrond pauzeert automatisch als je zelf een partijrapport maakt. Je kunt ook altijd {{label:Coach.Status.Pause}} en {{label:Coach.Status.Resume}} gebruiken.
- Schakel de automatische beoordeling uit met [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}), hier of onder [[settings-category:analysis]].
- Standaard beoordeelt Studio partijen van de afgelopen 12 maanden, de nieuwste eerst. Schakel [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) in om ook oudere partijen mee te nemen.
- [[setting:background-review-strength]] bepaalt hoelang de engine elke stelling doorrekent: {{label:Settings.BackgroundReview.Strength.Quick}} of {{label:Settings.BackgroundReview.Strength.Own}}, met de limiet die je het laatst voor een rapport hebt gekozen. Dit geldt voor partijen die daarna worden beoordeeld; een sterkere beoordeling duurt langer.

De Coach kan je repertoire controleren met ChessDB, een openbare database met beoordeelde stellingen. Vraag het hem en zeg welk repertoire hij moet controleren en vanaf welk verlies een zet voor jou telt. Studio vraagt ChessDB dan op de achtergrond naar elke stelling waarin jij aan zet bent, ongeveer één per seconde. De eerste keer laat het zien wat er wordt verstuurd, en er wordt niets verstuurd voordat je akkoord gaat. Een regel in het Coach-paneel en op deze pagina laat zien hoe ver de controle is, met {{label:Coach.Status.Pause}} en {{label:Common.Stop}}. Vraag de Coach daarna wat hij heeft gevonden: hij noemt de zetten met links naar de stellingen en kan je engine naar de ernstige gevallen laten kijken. Zeg hem welke zetten je bewust speelt: die komen alleen terug als hun beoordeling duidelijk slechter wordt.

Filter onder {{label:Coach.Insights.Title}} op periode (laatste 30 partijen, laatste 100 partijen of afgelopen 12 maanden), speeltempo en kleur om dit te zien:
- Je totale nauwkeurigheid en de nauwkeurigheid per partijfase (opening, middenspel, eindspel).
- Fouten per partij naar soort en per fase.
- Hoe vaak partijen klokgegevens hebben, in tijdnood komen en fouten in tijdnood bevatten.
- Hoe vaak jij je repertoire als eerste verliet en waar dat het vaakst gebeurde. Klik op zo'n punt om die stelling in je repertoire te tonen, of om een van de partijen te openen waarin dat gebeurde; het bord toont de stelling vóór de afwijkende zet.

Er zijn minstens 5 passende beoordeelde partijen nodig voordat er cijfers verschijnen, en veranderingen ten opzichte van de vorige periode verschijnen zodra beide perioden genoeg partijen hebben. Ratings, winstpercentages en uitslagen worden niet bij Inzichten getoond.

Onder {{label:Coach.Games.Title}} toont Studio maximaal 50 van je nieuwste beoordeelde partijen. Klik op een rij om die partij op het analysebord te openen met {{label:Board.Analysis.Report}} vooraan.

Als je een partij opent waarvan de zetten overeenkomen met een opgeslagen beoordeling, opent die beoordeling vanzelf, zonder de engine opnieuw te laten rekenen: {{label:Board.Analysis.Report}} toont haar, en de evaluaties en zettekens staan in de notatie zoals je in [[setting:review-marks]] hebt gekozen. Ze wordt alleen getoond en nooit in de partij opgeslagen, en je eigen tekens blijven.
