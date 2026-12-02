---
id: repertoires
title: Åpningsrepertoarer
summary: Opprett et repertoar, før det som filer eller som ett tre, importer og legg til linjer, navngi stillinger og jobb med én del, bygg dekning mot en referansedatabase, øv med tidsfordelt repetisjon, behold flere egne svar i én stilling og hold oversikt over åpne varianter, transponeringer og gjennomgangsmerker.
source: 9f6c355cc196d048
---

Repertoarer er PGN-filer av typen Repertoar som legger til fanen {{label:Board.Tabs.Practice}} på analysebrettet.

For å opprette et repertoar åpner du [[page:new-tab]] og klikker {{label:Home.Card.NewRepertoire.Title}} (eller oppretter en repertoarfil i [[page:library]]). Skriv inn et {{label:Common.Name}}, velg {{label:Common.WHITE}} eller {{label:Common.BLACK}}, velg eller lim inn en PGN under {{label:Home.Card.NewRepertoire.FromPgn}} om ønskelig, og klikk {{label:Common.Create}}. Du kan også importere en PGN fra {{label:Home.Card.ImportGame.Title}} med {{label:Import.SaveToCollection}} på og filtypen {{label:Files.FileType.Repertoire}}.

Bygg repertoaret ditt i {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}}:
- Klikk {{label:Board.Practice.Build.ImportPgn}} for å flette en PGN-fil eller innlimte partier inn i det åpne repertoaret (fungerer både med og uten referansedatabase).
- Angi en {{label:Databases.Settings.ReferenceDatabase}} i [[page:library]] slik at byggeren kan vise trekkfrekvenser og dekning.
- På et tomt repertoar kan du starte fra en av de innebygde malene i {{label:Board.Practice.Build.Presets}} eller legge inn trekk på brettet.
- Marker startstillingen for repertoaret med {{label:Board.Practice.Build.SetAsStart}} (eller høyreklikk et trekk i notasjonen og velg {{label:Menu.MarkAsStart}}). Treningen dekker da bare linjene under denne stillingen. Et repertoar som holdes som ett tre spør ikke etter en start: det rommer hele repertoaret ditt, og {{label:Board.Practice.Build.TrainPart}} trener én del av det i stedet.
- Klikk på trekk i {{label:Board.Practice.Build.OpponentMoves}} eller {{label:Board.Practice.Build.YourResponse}} for å legge til eller følge linjer. Bruk {{label:Board.Practice.Build.NextGap}} og {{label:Board.Practice.Build.BiggestGap}} for å hoppe til udekkede motstandersvar over minste antall partier satt i [[setting:repertoire-depth]].

Øv på repertoaret i {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}}:
- Klikk {{label:Board.Practice.StartPractice}} for å øve på forfalte og nye stillinger med tidsfordelt repetisjon, eller {{label:Board.Practice.PracticeFullRepertoire}} for å gå gjennom hver stilling i repertoaret.
- Spill det forberedte trekket ditt på brettet. Hvis du står fast etter et feiltrekk, klikker du {{label:Board.Practice.ShowMove}}.
- Se over alle kort med {{label:Board.Practice.ShowAll}}, sjekk historikken med {{label:Board.Practice.ShowLogs}} eller nullstill fremdriften med {{label:Common.Reset}}.
- Repertoarer med kort til repetisjon vises også under {{label:Home.Library.Due}} på [[page:new-tab]].
- Konfigurer vurdering av tidsfordelt repetisjon og grenser for nye kort i [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

I notasjonen på analysebrettet:
- En sidevariant som bare er ett trekk lang får en stiplet ramme som {{label:Notation.OpenVariation}} slik at du ser uferdige grener. Trykk hurtigtasten {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} for å hoppe til den neste.
- Når en stilling dukker opp i en annen gren av det samme repertoaret, vises et {{label:Notation.Transposition}}-ikon ved siden av trekket; klikk på det for å hoppe til den andre grenen.
- Når en importert PGN inneholder et annet svar for din side, legges det importerte trekket til som en variant og merkes som {{label:Notation.ReviewMove}}. Behold det (se nedenfor), eller høyreklikk trekket og velg {{label:Menu.MarkAsReviewed}} for å fjerne merket.

Flere egne svar:
- Et repertoar inneholder ofte mer enn ett svar fra deg i en stilling, for eksempel to forberedte svar slik at motstandere ikke kan forberede seg mot ett enkelt. Det er normalt. Treningen spør etter hovedtrekket (det første) og godtar også hvert trekk du beholder ved siden av.
- Trestatistikklinjen viser hvor mange stillinger som har flere av dine svar, og hvor mange av disse svarene treningen ikke godtar ennå. Klikk på det tallet for å gå til neste slike trekk. Når markøren står på det, beholder {{label:TreeStats.KeepThisMove}} det; «Behold alle» beholder hvert slikt trekk i delen du ser på (delen som vises med {{label:Notation.Focus.ShowLinesFromHere}}, ellers hele repertoaret), i ett steg du kan angre.
- Du kan også høyreklikke et svar og velge {{label:Notation.KeepBoth}}; {{label:Notation.StopKeepingBoth}} angrer det.
- Et svar du har merket som en feil (?, ?? eller ?!) er en «hvorfor ikke dette trekket»-linje: det telles aldri her og beholdes aldri for deg.
- Treningen spør etter en stilling der den først opptrer i repertoaret. Et svar som bare står der den samme stillingen kommer tilbake etter andre trekk, telles ikke, fordi treningen aldri spør der.

Et repertoar som ett tre:
- Et repertoar kan holdes på to måter: som filer med kapitler (ett parti per kapittel), eller som ett tre i én enkelt fil som inneholder hver linje, kommentar og markering. Begge fungerer likt på brettet: trening, dekning, motstanderforberedelse og Coach leser dem likt.
- For å lage ett tre av filene dine åpner du [[page:library]], velger mappen som inneholder dem (eller velger ingenting, for filene i selve Biblioteket) og klikker {{label:Repertoire.Combine.Action}}. Kryss av filene, gi det nye repertoaret et navn og en farge, og klikk {{label:Repertoire.Combine.Submit}}.
- Sammenslåingen oppretter en ny fil. De opprinnelige filene dine blir ikke endret, flyttet eller slettet, og begge typene eksisterer side om side.
- Ingenting holder dem oppdatert mot hverandre: en endring i det sammenslåtte repertoaret når ikke filene, og en endring i en fil når ikke det sammenslåtte repertoaret. Et sammenslått repertoar kan ikke deles tilbake til filer.
- Treet starter fra utgangsstillingen. Kapitler i den andre fargen hoppes over; et kapittel som starter fra en annen stilling hektes på der den stillingen forekommer, eller rapporteres som ikke plassert.
- Kapitteltitler og filnavn blir stillingsnavn (se nedenfor). En kapitteltittel havner på trekket der kapittelet skiller lag med de andre kapitlene, én gang for alle kapitler med samme tittel. Et filnavn havner på stillingen kapitlene deler, men aldri på en stilling kapitlene fra en annen fil også passerer gjennom, slik som 1. e4; tekst som alle filnavn begynner med («Hvit_») utelates. Navnene er et første forslag: gi dem nytt navn eller fjern dem som du vil.
- En kapittelkommentar før det første trekket legges på stillingen som er navngitt etter det kapittelet, ikke i starten av hele treet.
- Treningsfremgang føres over: hver stilling beholder tidsplanen til den kopien du repeterte sist. Repetisjonshistorikken kopieres ikke. Så lenge de gamle filene også finnes, teller trening og forberedelse disse stillingene to ganger til du fjerner de gamle filene selv.
- Der to filer spiller ulike svar fra deg i samme stilling, blir begge stående, og svaret en fil trente på blir beholdt, slik at treningen godtar hvert av dem som før. Et svar som bare var en sidelinje i filen sin forblir en sidelinje, slik det var. Sammenslåing merker ingenting for gjennomgang.
- En rapport til slutt lister opp sammenslåtte kapitler, linjer, beholdte svar, stillinger med flere svar, opprettede navn, kapitler som ble hoppet over eller ikke plassert, og overført fremgang.
- Et repertoar som holdes som ett tre tar ikke imot et parti nummer to: brettet tilbyr ikke {{label:Board.Action.AddGame}}, og {{label:Databases.NewGame}} eller {{label:Board.Database.Save}} til filen blir avvist. I [[page:library]] viser kortet de navngitte stillingene; klikk én for å åpne treet der.

For å hente linjer inn i et repertoar fra et hvilket som helst analysebrett velger du {{label:Repertoire.AddLines.Action}} fra brettets {{label:Board.Action.More}}-meny. Velg repertoaret og, for et repertoar med kapitler, kapittelet. Brettets trekk, kommentarer og merker flettes inn, og et svar fra deg som skiller seg fra repertoarets merkes for gjennomgang, fordi du ennå ikke har sagt at det hører hjemme der; behold det med {{label:TreeStats.KeepThisMove}} eller {{label:Notation.KeepBoth}}. Ingenting blir skrevet mens en åpen fane av det repertoarpartiet har ulagrede endringer eller en konflikt, når brettets startstilling ikke forekommer i repertoaret, eller når det ikke er noe nytt; hvis repertoaret endres mens linjene legges til, blir ingenting skrevet og du kan prøve igjen. En åpen fane av repertoaret uten ulagrede endringer viser de nye linjene av seg selv.

Navngitte stillinger og én del av treet:
- Høyreklikk et trekk i notasjonen og velg {{label:Notation.Name.NamePosition}} for å navngi stillingen det når, for eksempel «Najdorf». {{label:Notation.Name.Rename}} og {{label:Notation.Name.Remove}} endrer eller fjerner et navn.
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} lister opp {{label:Board.Practice.Build.NamedPositions}} i trerekkefølge med linjer og forfalte kort, og trekklisten viser en kolonne {{label:Board.Practice.Build.Lines}}. Klikk en navngitt stilling for å gå dit og vise bare den delen; {{label:Board.Practice.Build.TrainPart}} i menyen dens øver bare på den delen.
- Høyreklikk et trekk og velg {{label:Notation.Focus.ShowLinesFromHere}} for å vise bare delen under det: trekkene som leder dit vises som én enkel linje med kommentarene sine, fulgt av alt nedenfor. {{label:Notation.Focus.ShowWhole}} i overskriften til notasjonen viser hele treet igjen.
- Når mer enn 400 trekk er i visningen, åpnes en navngitt stilling sammenslått som én rad med navn og antall linjer; klikk på raden for å folde den ut.
- Mens én del vises, teller og øver {{label:Board.Practice.Train}} bare kortene i den delen.

Grenser for et stort tre:
- Bibliotekssynkronisering laster opp et sammenslått repertoar som enhver annen fil. Nettstedet godtar maksimalt 20 000 trekk per parti, 40 nøstede varianter og 5 MB per fil, og viser verken stillingsnavn eller sammenfolding.
- Coach leser maksimalt rundt 8 KB av repertoaret nedenfor stillingen du spør om. Nær starten av et stort tre er det bare en del, og Coach får beskjed om dette.
- Et åpent tre lagres også i appens øktlagring. Et tre nær 100 000 trekk kan overskride denne lagringen; da varsler appen, mens selve filen forblir lagret.
