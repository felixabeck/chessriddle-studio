---
id: import-game
title: Importere et parti
summary: Importer et parti fra en PGN-fil, innlimt PGN-tekst, en Lichess- eller Chess.com-URL, en FEN-stilling eller bilder eller PDF-skanninger av et håndskrevet noteringsskjema.
source: 243ff82655f11449
---

For å importere et parti eller en stilling åpner du [[page:new-tab]] og klikker {{label:Home.Card.ImportGame.Button}} for å åpne dialogen {{label:Home.Card.ImportGame.Title}}. Du kan også åpne en PGN-fil direkte fra {{label:Menu.File}} -> {{label:Menu.File.OpenFile}} (eller hurtigtasten {{label:Settings.Keybinds.Actions.OPEN_FILE}}). Når AI-funksjoner er tilgjengelige, kan du også gå rett til å lese et noteringsskjema: klikk {{label:Import.PhotoGame}} ved siden av {{label:Databases.NewGame}} i detaljene til en database i [[page:library]], eller velg {{label:Menu.File}} -> {{label:Menu.File.GameFromPhoto}} (eller snarveien {{label:Settings.Keybinds.Actions.PHOTO_GAME}}).

Velg ett av alternativene i dialogen {{label:Home.Card.ImportGame.Title}}:
- **PGN**: Velg en {{label:Common.PGNFile}} fra datamaskinen eller lim inn tekst i {{label:Common.PGNGame}}. Kryss av for {{label:Import.SaveToCollection}} for å lagre en kopi i arbeidsmappen i [[page:library]], skriv inn et {{label:Common.Name}} og velg en {{label:Files.FileType}}. Innlimt tekst med flere partier lagres alltid som en fil i [[page:library]].
- **{{label:Import.Online}}**: Lim inn en {{label:Import.GameURL}} fra Lichess eller Chess.com for å hente partiet og åpne det på et analysebrett.
- **FEN**: Lim inn en FEN-streng for å åpne et analysebrett fra den stillingen.
- **{{label:Import.FromPhoto}}** (når KI-funksjoner er tilgjengelige): Tolk 1 til 4 bilder eller PDF-sider av et håndskrevet noteringsskjema til et nytt parti. Dette krever minst én KI-tilkobling i [[settings-category:coach]] ({{label:Settings.AI}}).

For PGN, {{label:Import.Online}} og FEN klikker du {{label:Home.Card.ImportGame.Button}} for å laste inn partiet i den gjeldende fanen.

Slik importerer du med **{{label:Import.FromPhoto}}**:
- Legg til opptil 4 JPEG-, PNG- eller WebP-bilder eller PDF-sider med {{label:Scoresheet.Intake.ChoosePhotos}}, {{label:Scoresheet.Intake.PasteFromClipboard}} (eller Ctrl+V / Cmd+V mens panelet er åpent), eller ved å dra og slippe bilder eller PDF-filer inn i det åpne panelet. Innliming fungerer bare med bilder. Hver PDF-side teller som ett bilde; fra en lengre PDF brukes de første sidene.
- Velg KI-tilkobling og en modell som kan lese bilder med modellknappen eller i [[setting:coach-model]] ({{label:Settings.Coach.Model}}).
- Klikk {{label:Scoresheet.Read.Button}} for å starte. Før første avlesning på en tilkobling forklarer {{label:Scoresheet.Notice.Title}} at de valgte bildene (inkludert spillernavn og alt annet som står på skjemaet) sendes til den leverandøren, at metadata som kameraplassering fjernes først, og at ingen andre data sendes.
- Studio kontrollerer hvert trekk mot vanlige sjakkregler fra utgangsstillingen og åpner partiet i en ny ulagret analysefane med panelet {{label:Board.Tabs.Photo}} ved siden av brettet.
- Klokketider skrevet ved siden av trekkene leses også og vises etter hvert trekk i notasjonen. Står det en tidskontroll på skjemaet, fyller Studio den inn. Mens du kontrollerer, viser {{label:Board.Tabs.Photo}}-panelet partiets {{label:GameInfo.TimeControl}}; en tidskontroll du velger der, brukes også for neste skjema som ikke har noen.
- Hvis du bare skriver tiden når den endrer seg, slår du på {{label:Scoresheet.CopyBlankTimes}} i panelet: Et trekk uten tid får da tiden fra spillerens forrige trekk og teller som skrevet, også for de neste skjemaene. Ingenting kopieres etter en spillers siste skrevne tid, over ekstra tid som legges til ved en tidskontroll, eller for en spiller som skrev tiden ved færre enn halvparten av trekkene.
- For å fullføre spillernavn og rating klikker du {{label:Scoresheet.Players.FindInFide}} ved siden av et navn under {{label:Scoresheet.Players}} i {{label:Board.Tabs.Photo}}-panelet. Rett navnet i søkefeltet hvis skjemaet ble lest feil, og klikk deretter {{label:Databases.FIDE.UseForGame}} ved riktig spiller: Studio skriver navnet slik FIDE staver det, husker spillerens FIDE-ID og fyller et tomt Elo-felt med FIDE-ratingen fra partiets måned. En Elo som allerede står i partiet, beholdes.
- Usikre eller rettede trekk markeres som usikre i notasjonen. Gå gjennom dem i {{label:Board.Tabs.Photo}}-panelet og klikk {{label:Scoresheet.MarkAsChecked}} etter hvert som du bekrefter hvert trekk. Hvis du retter et trekk underveis eller vil fortsette etter et stopp-punkt, klikker du {{label:Scoresheet.ContinueWithSheet}} for å spille inn de neste lovlige trekkene fra skjemaet. Markeringene blir værende til hvert trekk er rettet eller markert som kontrollert, og {{label:Board.Tabs.Photo}}-panelet kan dras ut av fanene og plasseres som de andre panelene.
- Lagre partiet i en fil eller database med vanlig lagring ({{label:Menu.File}} -> {{label:Common.Save}}, lagre-knappen eller {{label:Board.Database.Save}}). Et parti som startes med {{label:Import.PhotoGame}} i en database, lagres rett i den databasen.
- Studio lagrer bildene på denne datamaskinen så snart partiet er importert. Når du lagrer partiet i en PGN-fil eller en database, beholder det en referanse til dem, slik at {{label:Board.Tabs.Photo}}-panelet viser dem igjen hver gang partiet åpnes. Bilder lastes aldri opp, og biblioteksynkroniseringen sender dem ikke.
- Hvis et bilde ikke finnes på denne datamaskinen (for eksempel en PGN-fil kopiert fra en annen datamaskin), gir panelet beskjed om det, og {{label:Scoresheet.LoadPhotoAgain}} legger det til igjen uten å sende det noe sted.
- Bilder som ikke lenger refereres til av noe parti Studio kjenner til, fjernes etter én dag, så et parti kopiert utenfor Studio beholder bare en referanse til bildene sine.
