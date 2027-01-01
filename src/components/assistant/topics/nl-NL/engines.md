---
id: engines
title: Schaakengines en het analysepaneel
summary: Installeer lokale engines of voeg cloudengines toe, stel UCI-opties in en gebruik live-analyse op het bord.
source: 7edcdf42ce9e6e78
---

Beheer je schaakengines op [[page:engines]] ({{label:SideBar.Engines}}).

Klik op {{label:Common.AddNew}} op [[page:engines]] om {{label:Engines.Add.Title}} te openen en een engine toe te voegen:
- {{label:Common.Download}}: installeer een vooraf ingestelde engine (zoals Stockfish) uit de catalogus met {{label:Common.Install}}. Maia speelt als een mens met de rating die jij kiest. Leela Chess Zero, beschikbaar op Windows, heeft een grafische kaart van NVIDIA nodig.
- {{label:Engines.Add.Cloud}}: voeg online analyse-engines (ChessDB of Lichess Cloud) toe met {{label:Common.Add}}.
- {{label:Engines.Add.FromFile}}: voeg een UCI-engine toe die al op je computer staat.

Selecteer een engine op [[page:engines]] om haar in te stellen. Bij lokale engines kun je algemene gegevens bewerken, standaard-UCI-opties instellen (zoals Threads, Hash en MultiPV), bestanden zoals Syzygy-tablebases toevoegen, met {{label:Engines.Settings.Reset}} terug naar de standaard gaan, met {{label:Common.Duplicate}} de configuratie kopiëren of met {{label:Common.Remove}} de engine verwijderen. Bij cloudengines kun je de naam en {{label:Engines.Settings.NumOfLines}} bewerken. Bij elke engine kun je de {{label:Settings.Drawing.Color}} van de kaart en de pijlen op het bord kiezen, en op de afbeelding klikken om een andere te kiezen.

Klik op {{label:Engines.Upgrade.Title}} om een nieuwere versie van een engine te gebruiken of als het programmabestand is verplaatst of vervangen: kies een versie uit de catalogus of klik op {{label:Engines.Program.ChooseFile}}. De engine houdt alle instellingen die het nieuwe programma ondersteunt, en ook de kleur en afbeelding.

Open op het analysebord de tab {{label:Board.Tabs.Analysis}}:
- Klik op {{label:Board.Analysis.SelectEngines}} om te kiezen welke geïnstalleerde engines in het paneel worden geladen, of op {{label:Board.Analysis.ManageEngines}} om naar [[page:engines]] te gaan.
- Klik op {{label:Board.Analysis.EnableEngine}} of {{label:Board.Analysis.DisableEngine}} op een enginekaart om de analyse te starten of te pauzeren, of gebruik {{label:Board.Analysis.EnableAllEngines}} in de onderste rij.
- Wanneer je een bord voor het eerst opent, start het vanzelf engines zoals ingesteld bij [[setting:engine-start]]: standaard de engines die je het laatst zelf hebt gestart.
- Klik op {{label:Board.Analysis.CheckThreat}} (of gebruik de sneltoets {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}}) om de dreiging van de tegenstander te analyseren.
- Kies met de keuzelijst op een kaart 1 tot 5 varianten, of klik op {{label:Board.Analysis.EngineSettings}} om instellingen voor dit tabblad aan te passen, zoals de zoeklimiet en UCI-opties.
- Sleep een enginekaart aan de greep met zes stippen ({{label:Board.Analysis.ReorderEngine}}) om de volgorde te wijzigen of haar als eigen venster naar het bord te halen, of klik op de greep om haar met het toetsenbord te verplaatsen. Klik op {{label:Board.Area.ReturnToEngines}} of sleep het venster terug over de tablijst (of de kop {{label:Board.Tabs.Analysis}}) om het terug te zetten. Klik in het venster op de naam van de engine om een andere van je engines op dezelfde plaats te zetten. Om een engine op een ander scherm te tonen, kies je {{label:Board.SecondWindow.Move}} in het menu van de greep of in de kopbalk van het venster (maak een smal venster breder om de knop te zien); het onderwerp ‘Analysebord, varianten, commentaar en pijlen’ legt het tweede venster uit.
- Als er iets misgaat met een engine, klik je op {{label:Board.Analysis.Logs}} naast {{label:Board.Analysis.RetryEngine}} om de UCI-communicatie te bekijken. Bij een engine die draait, staat dezelfde knop onder {{label:Board.Analysis.EngineSettings}} op de kaart.

Enginepijlen op het bord stel je in met [[setting:arrows]] ({{label:Settings.Arrows}}). Lokale engines worden bewaard in de map die in [[setting:engines-directory]] is ingesteld.
